//! The file that another machine gave, read as `parseUsageMergeBundle` of the TypeScript application reads it: all of it,
//! or nothing when one part breaks a rule. [`merge_bundle`](crate::merge_bundle) writes such a file.

use std::collections::HashMap;

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::{TextDigest, in_reading_order, stringify};
use ai_usage_domain::json_parts::{items, members};
use ai_usage_domain::text::{cut, is_blank};
use serde::de::IgnoredAny;
use serde_json::Value;

use crate::local_machine::LocalMachine;
use crate::merge_bundle::MAX_ROWS;
use crate::quota_observation::instant_ms;
use crate::report_warning::is_warning;
use crate::text_order::TextOrder;
use crate::usage_row::{RowColumns, RtkSavings, UsageRow};

const MEMBERS: [&str; 5] = ["generatedAt", "machine", "rows", "version", "warnings"];
/// What a preview shows of a warning, and how many of them.
const MAX_WARNING_UNITS: usize = 512;
const MAX_WARNINGS: usize = 20;

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum InvalidBundle {
    #[error("the file holds no valid JSON")]
    NoJson,
    #[error("the file breaks a rule of its format")]
    Refused,
}

/// What one machine read, as another one takes it. The rows are ready to be stored, so that the whole file is never there
/// as values.
#[derive(Debug)]
pub struct PeerBundle {
    pub machine: LocalMachine,
    /// The identity of the machine was not cut inside a character. SQLite has another text for one that was, so the store
    /// never holds the same.
    pub is_id_exact: bool,
    /// The same of its name.
    pub is_label_exact: bool,
    pub generated_at: String,
    pub rows: Vec<PeerRow>,
    pub warning_count: usize,
    /// The first warnings.
    pub warnings: Vec<String>,
    /// Over all that is taken from the file. The proof of a preview holds it.
    pub digest: String,
}

/// One row of the file, with the texts and digests that the store gets.
#[derive(Debug)]
pub struct PeerRow {
    pub columns: RowColumns,
    /// Tells the rows of the file apart: two keys that were cut inside a character can be one key to SQLite.
    pub key: String,
    /// The store can hold a row with this very key.
    pub is_key_exact: bool,
    /// The row says that it has no counters.
    pub is_unmeasured: bool,
    pub savings: PeerSavings,
}

/// What a row of a file says of the RTK tool.
#[derive(Debug)]
pub enum PeerSavings {
    None,
    Known(RtkSavings),
    /// Only a part of the counts, or none that a report could show. The file is a valid one, and nothing of it is stored.
    Unusable,
}

impl PeerBundle {
    pub fn read(text: &str, order: &TextOrder) -> Result<Self, InvalidBundle> {
        let Some(parts) = members(text) else {
            let is_json = serde_json::from_str::<IgnoredAny>(text).is_ok();
            return Err(if is_json {
                InvalidBundle::Refused
            } else {
                InvalidBundle::NoJson
            });
        };
        // A member that is repeated has its last value.
        read(&parts.into_iter().collect(), order).ok_or(InvalidBundle::Refused)
    }
}

fn read(parts: &HashMap<String, &str>, order: &TextOrder) -> Option<PeerBundle> {
    if !parts.keys().all(|name| MEMBERS.contains(&name.as_str())) {
        return None;
    }
    let part = |name: &str| ExactJson::read(parts.get(name)?).ok();
    let version = part("version")?.value().as_f64()?;
    let version = [1_u8, 2, 3].into_iter().find(|known| f64::from(*known) == version)?;
    let (machine, generated_at, warnings) = (part("machine")?, part("generatedAt")?, part("warnings")?);
    let generated_at = generated_at
        .value()
        .as_str()
        .filter(|text| instant_ms(text).is_some())?;
    let said = warnings.value().as_array()?;
    if !(is_machine(machine.value()) && said.iter().all(is_warning)) {
        return None;
    }
    let [id, label] = ["id", "label"].map(|name| machine.value().get(name).and_then(Value::as_str).unwrap_or_default());
    let origin = Origin {
        order,
        version,
        machine: [id, label].map(|text| spelled(&machine, &text.into())),
    };
    let ordered = |json: &ExactJson| {
        json.spelled(&in_reading_order(json.value(), order.of_domain()))
            .into_owned()
    };
    let mut digest = TextDigest::default();
    digest.add(&format!(
        r#"{{"generatedAt":{},"machine":{},"rows":["#,
        stringify(&generated_at.into()),
        ordered(&machine)
    ));
    let texts_of_rows = items(parts.get("rows")?, MAX_ROWS)?;
    let mut rows = Vec::with_capacity(texts_of_rows.len());
    for (index, text) in texts_of_rows.into_iter().enumerate() {
        let (row, text) = origin.row(text)?;
        if index > 0 {
            digest.add(",");
        }
        digest.add(&text);
        rows.push(row);
    }
    digest.add(&format!(r#"],"version":3,"warnings":{}}}"#, ordered(&warnings)));
    Some(PeerBundle {
        machine: LocalMachine {
            id: machine.stored(id).into_owned(),
            label: machine.stored(label).into_owned(),
        },
        is_id_exact: !machine.is_cut(id),
        is_label_exact: !machine.is_cut(label),
        generated_at: generated_at.to_owned(),
        rows,
        warning_count: said.len(),
        warnings: said
            .iter()
            .take(MAX_WARNINGS)
            .map(|warning| {
                shown(
                    &warnings,
                    warning.get("message").and_then(Value::as_str).unwrap_or_default(),
                )
            })
            .collect(),
        digest: digest.finish(),
    })
}

/// What every row of a file is held against.
struct Origin<'a> {
    order: &'a TextOrder,
    version: u8,
    machine: [String; 2],
}

impl Origin<'_> {
    /// The row, and what the digest of the file says of it.
    fn row(&self, text: &str) -> Option<(PeerRow, String)> {
        let row = if self.version == 3 {
            UsageRow::parse(text, self.order)?
        } else {
            let before = UsageRow::parse_before_vcs(text, self.order)?;
            // The oldest version had no counters of single models.
            if self.version == 1 && before.found.has_segments() {
                return None;
            }
            UsageRow::parse(&before.migrated.json, self.order)?
        };
        if row.machine_texts() != self.machine {
            return None;
        }
        let savings = match row.rtk_savings() {
            Some(savings) => PeerSavings::Known(savings),
            None if row.speaks_of_savings() => PeerSavings::Unusable,
            None => PeerSavings::None,
        };
        let kept = row.without_savings();
        let text = row.text_of_proof(&kept, self.order);
        let row = PeerRow {
            columns: kept.columns()?,
            key: kept.exact_key(),
            is_key_exact: kept.is_key_exact(),
            is_unmeasured: kept.is_unmeasured(),
            savings,
        };
        Some((row, text))
    }
}

fn is_machine(value: &Value) -> bool {
    value.as_object().is_some_and(|machine| {
        machine.len() == 2
            && machine
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty())
            && machine.get("label").is_some_and(Value::is_string)
    })
}

/// A text as JSON spells it, so that two that were cut inside a character are only the same when they are.
fn spelled(json: &ExactJson, value: &Value) -> String {
    json.spelled(&stringify(value)).into_owned()
}

/// A warning on one line, and not all of a long one.
fn shown(json: &ExactJson, message: &str) -> String {
    let mut line = String::new();
    let mut is_after_blank = false;
    for character in json.stored(message).chars() {
        if !is_blank(character) {
            line.push(character);
        } else if !is_after_blank {
            line.push(' ');
        }
        is_after_blank = is_blank(character);
    }
    cut(&line, MAX_WARNING_UNITS).into_owned()
}
