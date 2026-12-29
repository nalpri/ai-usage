//! Where the Sessions of a report ran that this machine read itself, and which project that is. The Rust counterpart of
//! `queryCurrentServedLocalProjectSources` in `packages/usage-store/src/served-report-store.ts`.

use std::collections::HashMap;

use ai_usage_domain::json_input;
use ai_usage_domain::text::trimmed;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::served::{ServedRevision, text};
use crate::source_row::is_source_row;
use crate::text_order::TextOrder;
use crate::{StoreErrorReason, StoreFailure};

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

#[derive(Serialize)]
struct LocalProjects<'a> {
    revision: &'a str,
    sources: &'a [LocalProject],
}

/// The one with the most Sessions first. A Session that tells no directory counts for none. A row that breaks a rule of a
/// report fails the whole read.
pub fn local_projects(revision: &ServedRevision<'_>, order: &TextOrder) -> Result<Vec<LocalProject>, StoreFailure> {
    let name = &revision.manifest().revision;
    let mut statement = revision.prepare(
        "SELECT source_row_json FROM session_rows WHERE source_authority = 'local-observed' ORDER BY ordinal",
    )?;
    let mut rows = statement.query([name])?;
    let mut projects: Vec<LocalProject> = Vec::new();
    let mut places = HashMap::new();
    while let Some(row) = rows.next()? {
        revision.count_rows(1)?;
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
        match projects.get_mut(place) {
            Some(project) => project.sessions += 1,
            None => projects.push(found),
        }
    }
    projects.sort_by(|one, other| {
        let by_sessions = other.sessions.cmp(&one.sessions);
        let by_label = || order.compare(&one.label, &other.label);
        by_sessions
            .then_with(by_label)
            .then_with(|| order.compare(&one.source_path, &other.source_path))
    });
    let written = serde_json::to_string(&LocalProjects {
        revision: name,
        sources: &projects,
    });
    if written.is_ok_and(|json| json.len() <= MAX_BYTES) {
        return Ok(projects);
    }
    Err(StoreFailure::stated(
        StoreErrorReason::InvalidInput,
        format!("Served local project sources exceed {MAX_BYTES} bytes"),
    ))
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
