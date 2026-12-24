//! Usage that a machine exports to a file, for others to read beside theirs. The Rust counterpart of `parseUsageSnapshot`
//! and `mergeUsageSnapshotsWithProvenance` of `packages/report-core/src/snapshot.ts`.
//!
//! Such a file comes from anywhere, so nothing of it is used when one part breaks a rule.

mod datasets;
mod local;
mod parts;
mod projects;
mod report;
mod settings;

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use ai_usage_store::source_row::is_source_row;
use ai_usage_store::text_order::TextOrder;
use indexmap::IndexMap;
use indexmap::map::Entry;
use serde_json::{Map, Value};

use crate::report::Warning;
use crate::support::stored::{
    has_exactly, has_some, is_filled, is_finite, is_list, is_one_of, is_provider_status, is_warning,
};
use datasets::{Datasets, PROVIDER_STATUS};
pub use local::{ExportError, LocalSnapshot};
pub use projects::ProjectSource;
pub use settings::ProjectSettings;

/// The largest file that is read.
pub const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ROWS: usize = 50_000;

const MEMBERS: [&str; 9] = [
    "datasets",
    "facets",
    "generatedAt",
    "machine",
    "rows",
    "schemaVersion",
    "snapshotId",
    "source",
    "warnings",
];

/// What one machine exported at one moment.
#[derive(Debug)]
pub struct Snapshot {
    generated_at: Instant,
    /// Whether this machine read the Sessions itself. Only then can their directories be looked at.
    is_local: bool,
    rows: Vec<Row>,
    warnings: Vec<Exported>,
    datasets: Option<ExactJson>,
}

#[derive(Debug)]
struct Row {
    /// Names the Session in whatever file it is.
    key: String,
    /// The row as `JSON.stringify` writes it.
    json: String,
}

#[derive(Debug, Eq, PartialEq, thiserror::Error)]
#[error("The text is no usage snapshot.")]
pub struct InvalidSnapshot;

impl Snapshot {
    pub fn parse(text: &str, order: &TextOrder) -> Result<Self, InvalidSnapshot> {
        read(text, order).ok_or(InvalidSnapshot)
    }

    pub fn warnings(&self) -> Vec<Warning> {
        self.warnings.iter().map(|exported| exported.said.clone()).collect()
    }
}

/// The Sessions of several snapshots, each once.
#[derive(Debug, Default)]
pub struct Merged {
    /// By their keys.
    rows: IndexMap<String, Kept>,
    warnings: Vec<MergeWarning>,
    datasets: Datasets,
}

/// The one row that is kept of a Session.
#[derive(Debug)]
struct Kept {
    /// When its snapshot was made.
    generated_at: Instant,
    is_local: bool,
    json: String,
}

/// A warning that a snapshot came with.
#[derive(Debug)]
struct Exported {
    said: Warning,
    /// As `JSON.stringify` writes it.
    json: String,
}

#[derive(Debug)]
enum MergeWarning {
    Exported(Exported),
    /// Two snapshots say something else of the Session with this key.
    Differs(String),
}

const DIFFERS: &str = "Duplicate source row differs; kept newest snapshot row";

impl Merged {
    /// A Session that was there already keeps its place, and has the row of the newest snapshot. Of two that are equally
    /// new, that is the last one.
    pub fn add(&mut self, snapshot: Snapshot) {
        self.warnings
            .extend(snapshot.warnings.into_iter().map(MergeWarning::Exported));
        if let Some(datasets) = &snapshot.datasets {
            self.datasets.add(datasets, snapshot.generated_at);
        }
        for Row { key, json } in snapshot.rows {
            let row = Kept {
                generated_at: snapshot.generated_at,
                is_local: snapshot.is_local,
                json,
            };
            match self.rows.entry(key) {
                Entry::Vacant(place) => {
                    place.insert(row);
                }
                Entry::Occupied(mut place) => {
                    if place.get().json != row.json {
                        self.warnings.push(MergeWarning::Differs(place.key().clone()));
                    }
                    if row.generated_at >= place.get().generated_at {
                        place.insert(row);
                    }
                }
            }
        }
    }

    pub fn warnings(&self) -> Vec<Warning> {
        self.warnings.iter().map(MergeWarning::warning).collect()
    }
}

impl Exported {
    fn of(json: &ExactJson, warning: &Value) -> Self {
        Self {
            said: Warning::of(json, warning),
            json: json.spelled(&stringify(warning)).into_owned(),
        }
    }
}

impl MergeWarning {
    /// What a list of projects says. It does not name the Session.
    fn warning(&self) -> Warning {
        match self {
            Self::Exported(exported) => exported.said.clone(),
            Self::Differs(_) => Warning {
                harness: String::new(),
                message: DIFFERS.to_owned(),
            },
        }
    }

    /// What a report says.
    fn json(&self) -> String {
        match self {
            Self::Exported(exported) => exported.json.clone(),
            // The parts of a key are spelled as in JSON already.
            Self::Differs(key) => format!(r#"{{"operation":"mergeUsageSnapshots","message":"{DIFFERS}: {key}"}}"#),
        }
    }
}

/// What every row of a snapshot is held against.
struct Origin<'a> {
    order: &'a TextOrder,
    machine: [String; 2],
    /// The oldest version has no counters of single models, and only the newest has facts of version control.
    has_model_segments: bool,
    has_vcs: bool,
}

fn read(text: &str, order: &TextOrder) -> Option<Snapshot> {
    // A member that is repeated has its last value.
    let members: HashMap<String, &str> = parts::members(text)?.into_iter().collect();
    if !members.keys().all(|name| MEMBERS.contains(&name.as_str())) {
        return None;
    }
    let part = |name: &str| ExactJson::read(members.get(name)?).ok();
    let version = part("schemaVersion")?.value().as_f64()?;
    let version = [1_u8, 2, 3].into_iter().find(|known| f64::from(*known) == version)?;
    let generated_at = Instant::parse(part("generatedAt")?.value().as_str()?)?;
    let machine = part("machine")?;
    if !(is_filled(part("snapshotId")?.value()) && is_machine(machine.value()) && is_source(part("source")?.value())) {
        return None;
    }
    let origin = Origin {
        order,
        machine: ["id", "label"].map(|name| spelled(&machine, machine.value().get(name))),
        has_model_segments: version > 1,
        has_vcs: version > 2,
    };
    let rows = parts::items(members.get("rows")?, MAX_ROWS)?;
    let rows = rows.into_iter().map(|json| origin.row(json));
    let rows: Vec<Row> = rows.collect::<Option<_>>()?;
    // Nothing when there is no such member, and no snapshot when there is a wrong one.
    let optional = |name: &str, is_valid: fn(&Value) -> bool| {
        if !members.contains_key(name) {
            return Some(None);
        }
        part(name).filter(|json| is_valid(json.value())).map(Some)
    };
    let datasets = optional("datasets", are_datasets)?;
    optional("facets", is_json_object)?;
    let warnings = optional("warnings", |value| is_list(value, is_warning))?;
    let warnings = warnings.map(|json| {
        let warnings = json.value().as_array().into_iter().flatten();
        warnings.map(|warning| Exported::of(&json, warning)).collect()
    });
    Some(Snapshot {
        generated_at,
        is_local: false,
        rows,
        warnings: warnings.unwrap_or_default(),
        datasets,
    })
}

impl Origin<'_> {
    fn row(&self, json: &str) -> Option<Row> {
        let json = ExactJson::read(json).ok()?;
        let row = json.value().as_object()?;
        let source = row.get("source")?.as_object()?;
        let machine = ["machineId", "machineLabel"].map(|name| spelled(&json, source.get(name)));
        let is_valid = is_source_row(row, self.order)
            && (self.has_model_segments || !row.contains_key("modelSegments"))
            && (self.has_vcs || !source.contains_key("vcs"))
            && machine == self.machine;
        is_valid.then(|| Row {
            key: key_of(&json, row, source),
            json: json.spelled(&stringify(json.value())).into_owned(),
        })
    }
}

/// A Session has the id that its harness gave it. One without an id is told by what it says of itself.
fn key_of(json: &ExactJson, row: &Map<String, Value>, source: &Map<String, Value>) -> String {
    let text = |value: Option<&Value>| spelled(json, value);
    let machine = text(source.get("machineId"));
    let id = text(source.get("sourceSessionId"));
    if !id.is_empty() {
        return [machine, text(source.get("harnessKey")), id].join("|");
    }
    let is_there = |name: &&str| row.get(*name).is_some_and(|value| !value.is_null());
    let moment = ["activeDate", "date"].iter().find(|name| is_there(name));
    let models = row.get("models").and_then(Value::as_array).into_iter().flatten();
    let models: Vec<String> = models.map(|model| text(Some(model))).collect();
    [
        machine,
        text(row.get("harness")),
        text(moment.and_then(|name| row.get(*name))),
        text(row.get("model")),
        models.join("+"),
        text(row.get("project")),
        text(row.get("name")),
        text(row.get("tokenTotal")),
    ]
    .join("|")
}

/// A text as JSON spells it between its quotes, so that two that were cut in the middle of a character are only the same
/// when they are. Nothing is empty, and a number has no quotes.
fn spelled(json: &ExactJson, value: Option<&Value>) -> String {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return String::new();
    };
    let text = stringify(value);
    let text = json.spelled(&text);
    let inner = text.strip_prefix('"').and_then(|text| text.strip_suffix('"'));
    inner.unwrap_or(&text).to_owned()
}

fn is_machine(value: &Value) -> bool {
    has_exactly(value, &["id", "label"], |name, value| match name {
        "id" => is_filled(value),
        _ => value.is_string(),
    })
}

fn is_source(value: &Value) -> bool {
    has_some(value, &["appVersion", "platform"], |name, value| match name {
        "appVersion" => value.is_null() || is_filled(value),
        "hostname" => value.is_string(),
        "platform" => is_one_of(value, &["macos", "linux", "windows"]),
        _ => false,
    })
}

fn is_json_object(value: &Value) -> bool {
    value.is_object() && is_finite(value)
}

fn are_datasets(value: &Value) -> bool {
    is_json_object(value) && value.get(PROVIDER_STATUS).is_none_or(is_provider_status)
}
