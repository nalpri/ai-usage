//! Where the Sessions of a report ran that this machine read itself, and which project that is. The Rust counterpart of
//! `queryCurrentServedLocalProjectSources` in `packages/usage-store/src/served-report-store.ts`.

use std::collections::HashMap;

use ai_usage_domain::json_input;
use ai_usage_domain::text::trimmed;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::served::{ServedRevision, text};
use crate::source_row::is_source_row;
use crate::text_order::TextOrder;
use crate::{StoreErrorReason, StoreFailure};

/// The most Sessions that are read. No report has more.
const MAX_ROWS: usize = 50_000;
/// The most that the projects of a report may take as JSON.
const MAX_BYTES: usize = 512 * 1024;

/// The Sessions of one project in one directory.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProject {
    /// How the report shows the project, which may be with the name of the machine at its end.
    pub label: String,
    pub machine_id: String,
    /// Empty when the machine has none.
    pub machine_label: String,
    pub project: String,
    pub project_source_id: Option<String>,
    pub sessions: u64,
    /// The directory, as the Session tells it.
    pub source_path: String,
}

/// The one with the most Sessions first. A Session that tells no directory counts for none. A row that breaks a rule of a
/// report fails the whole read, unless there was too much before it.
pub fn local_projects(revision: &ServedRevision<'_>, order: &TextOrder) -> Result<Vec<LocalProject>, StoreFailure> {
    let name = &revision.manifest().revision;
    let mut statement = revision.prepare(&format!(
        "SELECT source_row_json FROM session_rows WHERE source_authority = 'local-observed' ORDER BY ordinal LIMIT {}",
        MAX_ROWS + 1
    ))?;
    let mut rows = statement.query([name])?;
    let mut projects: Vec<LocalProject> = Vec::new();
    let mut places = HashMap::new();
    let mut count = 0;
    let mut bytes = length_of(&json!({ "revision": name, "sources": [] }));
    while let Some(row) = rows.next()? {
        revision.count_rows(1)?;
        count += 1;
        if count > MAX_ROWS {
            return Err(exceeding(MAX_ROWS, "input rows"));
        }
        let session: Option<Value> = json_input::from_str(&text(row, 0)?).ok();
        let session = session.as_ref().and_then(Value::as_object);
        let Some(session) = session.filter(|session| is_source_row(session, order)) else {
            return Err(StoreFailure::corrupt("Served local project source row is invalid"));
        };
        let Some(found) = project_of(session) else {
            continue;
        };
        let key = (
            found.machine_id.clone(),
            found.source_path.clone(),
            found.project.clone(),
        );
        let place = *places.entry(key).or_insert(projects.len());
        if let Some(project) = projects.get_mut(place) {
            let before = length_of(&project.sessions);
            project.sessions += 1;
            bytes += length_of(&project.sessions) - before;
        } else {
            // A comma goes before each but the first.
            bytes += length_of(&found) + usize::from(!projects.is_empty());
            projects.push(found);
        }
        if bytes > MAX_BYTES {
            return Err(exceeding(MAX_BYTES, "bytes"));
        }
    }
    projects.sort_by(|one, other| {
        let by_sessions = other.sessions.cmp(&one.sessions);
        let by_label = || order.compare(&one.label, &other.label);
        by_sessions
            .then_with(by_label)
            .then_with(|| order.compare(&one.source_path, &other.source_path))
    });
    Ok(projects)
}

fn exceeding(most: usize, unit: &str) -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::InvalidInput,
        format!("Served local project sources exceed {most} {unit}"),
    )
}

/// How many bytes it has as JSON.
fn length_of(value: &impl Serialize) -> usize {
    // Nothing here has a value that JSON does not know.
    serde_json::to_string(value).map_or(MAX_BYTES, |json| json.len())
}

fn project_of(session: &Map<String, Value>) -> Option<LocalProject> {
    let said = |text: Option<&Value>| {
        let text = trimmed(text?.as_str()?);
        (!text.is_empty()).then(|| text.to_owned())
    };
    let source = session.get("source");
    let source = |name: &str| said(source?.get(name));
    let label = session.get("project")?.as_str()?;
    Some(LocalProject {
        machine_id: source("machineId")?,
        source_path: source("sourcePath")?,
        machine_label: source("machineLabel").unwrap_or_default(),
        project: said(session.get("rawProject")).unwrap_or_else(|| label.to_owned()),
        project_source_id: said(session.get("projectSourceId")),
        label: label.to_owned(),
        sessions: 1,
    })
}
