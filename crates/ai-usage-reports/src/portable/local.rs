//! What this machine exports of the Sessions that it read itself. The Rust counterpart of `createServedUsageSnapshot` of
//! `apps/cli`, and of `createUsageSnapshot` and `serializeUsageSnapshot` of `packages/report-core`.

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::{pretty, stringify};
use ai_usage_store::StoreFailure;
use ai_usage_store::report_support::whole_support;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::source_row::visit_local_rows;
use ai_usage_store::text_order::TextOrder;
use serde_json::{Map, Value};

use super::settings::{ProjectSettings, context_of, member_of};
use super::{Exported, MAX_BYTES, PROVIDER_STATUS, Row, Snapshot, are_datasets, key_of};
use crate::report::Selection;
use crate::report::document::{DERIVED, datasets_in, facets_in};
use crate::report::{generated_at, selected_warnings};
use crate::support::stored::StoredSupport;

const SCHEMA_VERSION: u8 = 3;
/// What a row ends with, and the member that has it. Older versions added signs to the label, which is the name.
const CALCULATED: [(&str, &str); 5] = [
    ("activeDate", "activeDate"),
    ("sessionLabel", "name"),
    ("tokenTotal", "tokenTotal"),
    ("freshTokens", "freshTokens"),
    ("lineDelta", "lineDelta"),
];
/// What is exported of where a Session was read, before the machine.
const OF_A_SOURCE: [&str; 9] = [
    "artifactPath",
    "delegatedSessions",
    "harnessKey",
    "launchMode",
    "sourceSessionId",
    "parentSourceSessionId",
    "rootSourceSessionId",
    "sourcePath",
    "vcs",
];
const GROUPING: &str = "projectGrouping";
/// Where the Sessions go in a file that has none.
const ROWS: &str = "\n  \"rows\": [";

/// The Sessions of this machine in one revision.
#[derive(Debug)]
pub struct LocalSnapshot {
    /// The names and groups of projects that they were published with.
    pub settings: ProjectSettings,
    pub snapshot: Snapshot,
    /// As JSON.
    machine: String,
    facets: Option<String>,
    warnings_for_others: Vec<String>,
    /// A report leaves states of providers out that nobody can read. A file is not written with them, nor without.
    has_valid_datasets: bool,
}

/// Why no file is written.
#[derive(Debug, thiserror::Error)]
pub enum ExportError {
    #[error("Snapshot contains invalid datasets")]
    Datasets,
    #[error("Snapshot contains {0} bytes; maximum is {MAX_BYTES}")]
    TooLarge(usize),
    #[error("The snapshot could not be made: {0}")]
    Json(#[from] serde_json::Error),
}

impl LocalSnapshot {
    /// `warnings` come after the ones that were published.
    pub fn read(
        revision: &ServedRevision<'_>,
        selection: Selection,
        warnings: Vec<Value>,
    ) -> Result<Self, StoreFailure> {
        let support = whole_support(revision)?;
        StoredSupport::of_report(&support)?;
        let context = context_of(revision)?;
        let machine = context.document.value().get("machine").unwrap_or(&Value::Null);
        let [id, label] = ["id", "label"].map(|name| {
            let text = machine.get(name).unwrap_or(&Value::Null);
            context.document.spelled(&stringify(text)).into_owned()
        });
        let names = format!(r#""machineId":{id},"machineLabel":{label}"#);
        let mut rows = Vec::new();
        visit_local_rows(revision, &context.machine_id, &TextOrder::new()?, |row| {
            let harness = row.value().pointer("/source/harnessKey").and_then(Value::as_str);
            if selection.has_harness(harness.unwrap_or_default()) {
                rows.push(exported(row, &names).map_err(|error| StoreFailure::corrupt(error.to_string()))?);
            }
            Ok(())
        })?;
        let warnings = selected_warnings(&support, warnings, selection);
        let mut datasets = datasets_in(support.value());
        let has_valid_datasets = datasets.as_ref().is_none_or(are_datasets);
        if !has_valid_datasets && let Some(datasets) = datasets.as_mut().and_then(Value::as_object_mut) {
            datasets.shift_remove(PROVIDER_STATUS);
        }
        let json = |value: Value| support.spelled(&stringify(&value)).into_owned();
        let datasets = datasets.map(|datasets| ExactJson::read(&json(datasets))).transpose();
        Ok(Self {
            settings: ProjectSettings::of(&context),
            snapshot: Snapshot {
                generated_at: generated_at(&support)?,
                is_local: true,
                rows,
                warnings: warnings.iter().map(|warning| Exported::of(&support, warning)).collect(),
                datasets: datasets.map_err(|error| StoreFailure::corrupt(error.to_string()))?,
            },
            machine: member_of(&context, "machine"),
            facets: facets_in(support.value()).map(json),
            warnings_for_others: warnings.iter().map(|warning| for_others(&support, warning)).collect(),
            has_valid_datasets,
        })
    }

    /// The text of the file that others read. `snapshot_id` names it among all files.
    pub fn export(&self, hostname: &str, snapshot_id: &str) -> Result<String, ExportError> {
        let frame = self.without_rows(hostname, snapshot_id);
        let rows = &self.snapshot.rows;
        let bytes = rows.iter().map(|row| row.json.len()).sum::<usize>() + rows.len().saturating_sub(1);
        within_limit(frame.len() + bytes)?;
        if !self.has_valid_datasets {
            return Err(ExportError::Datasets);
        }
        let frame = lines(&frame)?;
        let (before, after) = frame.split_once(ROWS).unwrap_or((&frame, ""));
        let mut file = format!("{before}{ROWS}");
        let mut separator = "\n    ";
        for row in rows {
            file.push_str(separator);
            // No text holds an end of line in JSON.
            file.push_str(&lines(&row.json)?.replace('\n', "\n    "));
            separator = ",\n    ";
        }
        if !rows.is_empty() {
            file.push_str("\n  ");
        }
        file.push_str(after);
        file.push('\n');
        within_limit(file.len())?;
        Ok(file)
    }

    /// Everything beside the Sessions, as JSON.
    fn without_rows(&self, hostname: &str, snapshot_id: &str) -> String {
        let text = |text: &str| stringify(&text.into());
        let mut frame = format!(
            r#"{{"schemaVersion":{SCHEMA_VERSION},"snapshotId":{},"generatedAt":{},"machine":{},"source":{{"appVersion":null,"platform":"{}","hostname":{}}},"rows":[]"#,
            text(snapshot_id),
            text(&self.snapshot.generated_at.to_string()),
            self.machine,
            platform(),
            text(hostname),
        );
        let warnings = &self.warnings_for_others;
        let warnings = (!warnings.is_empty()).then(|| format!("[{}]", warnings.join(",")));
        let datasets = self.snapshot.datasets.as_ref();
        let datasets = datasets.map(|json| json.spelled(&stringify(json.value())).into_owned());
        for (name, value) in [
            ("warnings", warnings),
            ("datasets", datasets),
            ("facets", self.facets.clone()),
        ] {
            if let Some(value) = value {
                frame.push_str(&format!(r#","{name}":{value}"#));
            }
        }
        frame.push('}');
        frame
    }
}

const fn platform() -> &'static str {
    if cfg!(target_os = "macos") { "macos" } else { "linux" }
}

fn within_limit(bytes: usize) -> Result<(), ExportError> {
    if u64::try_from(bytes).is_ok_and(|bytes| bytes <= MAX_BYTES) {
        return Ok(());
    }
    Err(ExportError::TooLarge(bytes))
}

/// The same object with each member on a line of its own.
fn lines(object: &str) -> Result<String, serde_json::Error> {
    let json = ExactJson::read(object)?;
    let members: Map<String, Value> = json.value().as_object().cloned().unwrap_or_default();
    Ok(json.spelled(&pretty(&members)).into_owned())
}

/// The row as this machine read it, without what the names and groups of its projects made of it. `machine` has the last
/// members of its source.
fn exported(row: &ExactJson, machine: &str) -> Result<Row, serde_json::Error> {
    let json = |value: &Value| row.spelled(&stringify(value)).into_owned();
    let member = |name: &str| row.value().get(name);
    let source = source_of(row, machine);
    let mut members: Vec<String> = Vec::new();
    let mut push = |name: &str, value: &str| members.push(format!(r#""{name}":{value}"#));
    let own = row.value().as_object().into_iter().flatten();
    for (name, value) in own.filter(|(name, _)| !DERIVED.contains(&name.as_str())) {
        match name.as_str() {
            "project" => push(name, &json(member("rawProject").unwrap_or(value))),
            "source" => push(name, &source),
            _ => push(name, &json(value)),
        }
    }
    for (name, holder) in CALCULATED {
        push(name, &json(member(holder).unwrap_or(&Value::Null)));
    }
    if member("source").is_none() {
        push("source", &source);
    }
    let text = format!("{{{}}}", members.join(","));
    let read = ExactJson::read(&text)?;
    let empty = Map::new();
    let row = read.value().as_object().unwrap_or(&empty);
    let source = row.get("source").and_then(Value::as_object).unwrap_or(&empty);
    Ok(Row {
        key: key_of(&read, row, source),
        json: text,
    })
}

fn source_of(row: &ExactJson, machine: &str) -> String {
    let source = row.value().get("source");
    let mut members = String::from("{");
    for name in OF_A_SOURCE {
        let value = source.and_then(|source| source.get(name)).cloned();
        let value = value.or_else(|| match name {
            "harnessKey" => {
                let harness = row.value().get("harness").and_then(Value::as_str);
                Some(harness.unwrap_or_default().to_lowercase().into())
            }
            "sourceSessionId" => Some(Value::Null),
            _ => None,
        });
        if let Some(value) = value {
            members.push_str(&format!(r#""{name}":{},"#, row.spelled(&stringify(&value))));
        }
    }
    format!("{members}{machine}}}")
}

/// A warning about the groups of projects can hold what tells their Sessions apart, which stays on this machine.
fn for_others(support: &ExactJson, warning: &Value) -> String {
    let text = |name: &str| warning.get(name).and_then(Value::as_str);
    if text("operation") != Some(GROUPING) {
        return support.spelled(&stringify(warning)).into_owned();
    }
    let (reason, message) = match text("reason") {
        Some(reason) => (format!(r#""reason":{},"#, stringify(&reason.into())), told_of(reason)),
        None => (
            String::new(),
            "Project grouping needs attention on the exporting machine.",
        ),
    };
    format!(r#"{{"operation":"{GROUPING}",{reason}"message":"{message}"}}"#)
}

/// The reasons were judged when the support was read.
fn told_of(reason: &str) -> &'static str {
    match reason {
        "broad-selector" => "A project group selector matched several sources on the exporting machine.",
        "legacy-alias" => "The exporting machine applied a legacy project alias.",
        "partial-group" => "Only some selectors in a project group matched sources on the exporting machine.",
        _ => "A project group matched no sources on the exporting machine.",
    }
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::instant::Instant;

    use super::*;

    const MAX: usize = 64 * 1024 * 1024;

    /// An export with one Session, whose name has this many letters.
    fn with_name_of(letters: usize) -> LocalSnapshot {
        let row = Row {
            key: String::new(),
            json: format!(r#"{{"name":"{}"}}"#, "x".repeat(letters)),
        };
        LocalSnapshot {
            settings: ProjectSettings::default(),
            snapshot: Snapshot {
                generated_at: Instant::from_ms(0).unwrap(),
                is_local: true,
                rows: vec![row],
                warnings: Vec::new(),
                datasets: None,
            },
            machine: r#"{"id":"machine-1","label":"Desk"}"#.to_owned(),
            facets: None,
            warnings_for_others: Vec::new(),
            has_valid_datasets: true,
        }
    }

    fn size(snapshot: &LocalSnapshot) -> Result<usize, String> {
        let written = snapshot.export("desk", "snapshot-1");
        written.map(|file| file.len()).map_err(|error| error.to_string())
    }

    /// `merge` of another machine refuses a larger file. It is measured before and after it gets its lines, as the
    /// reference does it, so the number says which of the two was too large.
    #[test]
    fn a_file_that_nobody_could_read_is_not_written() {
        let refusal = |bytes: usize| Err(format!("Snapshot contains {bytes} bytes; maximum is 67108864"));
        let frame = size(&with_name_of(0)).unwrap();
        assert_eq!(size(&with_name_of(MAX - frame)), Ok(MAX));
        assert_eq!(size(&with_name_of(MAX - frame + 1)), refusal(MAX + 1));

        let compact = with_name_of(0);
        let compact = compact.without_rows("desk", "snapshot-1").len() + compact.snapshot.rows[0].json.len();
        assert_eq!(size(&with_name_of(MAX - compact + 1)), refusal(MAX + 1));
    }

    #[test]
    fn a_state_of_a_provider_that_nobody_can_read_is_told_after_the_size() {
        let invalid = |letters| LocalSnapshot {
            has_valid_datasets: false,
            ..with_name_of(letters)
        };
        assert_eq!(size(&invalid(0)), Err("Snapshot contains invalid datasets".to_owned()));
        assert!(size(&invalid(MAX)).unwrap_err().ends_with("maximum is 67108864"));
    }
}
