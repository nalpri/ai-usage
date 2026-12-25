//! The directories that somebody worked in: where Claude Desktop says that its latest Sessions work, and where those of the
//! report did.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_store::projects::git_files::resolve;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::{SignedDuration, Timestamp};
use rusqlite::Connection;
use serde::Deserialize;

use crate::StoreWriter;
use crate::desktop_sessions::stored::checkouts_since;

const READ_REPORTED: &str = "queryCurrentServedLocalProjectSources";
const READ_DESKTOP: &str = "queryClaudeDesktopSessions";
/// A Session of Claude Desktop that did nothing for longer names no directory.
const LATELY: SignedDuration = SignedDuration::from_hours(14 * 24);

/// The directories of the Sessions in the report that were read on this machine, each one once. First the ones that a
/// project is named after, then the second checkouts of a repository. Of each the ones with the most Sessions come first.
/// There are none without a report.
pub fn reported_checkouts(writer: &mut StoreWriter, machine_id: &str) -> Result<Vec<String>, StoreError> {
    writer.transaction(READ_REPORTED, |store| reported(store, machine_id))
}

fn reported(store: &Connection, machine_id: &str) -> Result<Vec<String>, StoreFailure> {
    let mut projects = Unique::default();
    let mut others = Unique::default();
    for place in places_of(store, machine_id)? {
        let Some(own) = usable(&place.path) else {
            continue;
        };
        let project = place.published.as_deref().and_then(usable);
        if project.as_ref().is_some_and(|project| *project != own) {
            others.add(own.clone());
        }
        projects.add(project.unwrap_or(own));
    }
    for other in others.paths {
        projects.add(other);
    }
    Ok(projects.paths)
}

/// Where the Sessions of Claude Desktop work that did something in the last two weeks, as Desktop writes it. The one of
/// the latest Session comes first.
pub fn desktop_checkouts(
    writer: &mut StoreWriter,
    machine_id: &str,
    now: Timestamp,
) -> Result<Vec<String>, StoreError> {
    let since = now.checked_sub(LATELY).unwrap_or(Timestamp::MIN);
    writer.transaction(READ_DESKTOP, |store| {
        checkouts_since(store, machine_id, Instant::from(since))
    })
}

/// Each of these directories once, in the order they come in. One that is no absolute path is left out: it would be below
/// the directory that the engine was started in.
pub fn unique_checkouts<'a>(directories: impl IntoIterator<Item = &'a String>) -> Vec<String> {
    let mut unique = Unique::default();
    for path in directories.into_iter().filter_map(|path| usable(path)) {
        unique.add(path);
    }
    unique.paths
}

#[derive(Default)]
struct Unique {
    paths: Vec<String>,
    seen: HashSet<String>,
}

impl Unique {
    fn add(&mut self, path: String) {
        if self.seen.insert(path.clone()) {
            self.paths.push(path);
        }
    }
}

fn usable(path: &str) -> Option<String> {
    (path.starts_with('/') && !path.contains('\0')).then(|| resolve("/", path))
}

/// Where Sessions of one project ran.
struct Place {
    path: String,
    /// The directory of the project in the report.
    published: Option<String>,
    label: String,
    sessions: usize,
}

/// What is needed of the row of a Session.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionRow {
    project: String,
    project_source_id: Option<String>,
    raw_project: Option<String>,
    source: Option<RowSource>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RowSource {
    machine_id: Option<String>,
    source_path: Option<String>,
}

fn places_of(store: &Connection, machine_id: &str) -> Result<Vec<Place>, StoreFailure> {
    let order =
        TextOrder::new().map_err(|error| StoreFailure::stated(StoreErrorReason::StorageFailure, error.to_string()))?;
    let mut statement = store.prepare(
        "SELECT source_row_json FROM served_report_current
         JOIN served_report_revisions USING (revision) JOIN served_report_rows USING (revision)
         WHERE singleton = 1 AND complete = 1 AND source_authority = 'local-observed' ORDER BY ordinal",
    )?;
    let mut rows = statement.query([])?;
    let mut places: Vec<Place> = Vec::new();
    let mut known: HashMap<(String, String), usize> = HashMap::new();
    while let Some(row) = rows.next()? {
        let text: String = row.get(0)?;
        let row: SessionRow = json_input::from_str(&text)
            .map_err(|_| StoreFailure::corrupt("served_report_rows.source_row_json is invalid"))?;
        let Some(source) = row.source else {
            continue;
        };
        let path = said(source.source_path.as_deref());
        let Some(path) = path.filter(|_| said(source.machine_id.as_deref()) == Some(machine_id)) else {
            continue;
        };
        let project = said(row.raw_project.as_deref()).unwrap_or(&row.project);
        let next = places.len();
        let index = *known.entry((path.to_owned(), project.to_owned())).or_insert(next);
        if let Some(place) = places.get_mut(index) {
            place.sessions += 1;
            continue;
        }
        let published = said(row.project_source_id.as_deref())
            .and_then(|id| id.strip_prefix(machine_id)?.strip_prefix('|'))
            .map(str::to_owned);
        places.push(Place {
            path: path.to_owned(),
            published,
            label: row.project,
            sessions: 1,
        });
    }
    places.sort_by(|left, right| {
        let by_sessions = right.sessions.cmp(&left.sessions);
        let by_label = by_sessions.then_with(|| order.compare(&left.label, &right.label));
        by_label.then_with(|| order.compare(&left.path, &right.path))
    });
    Ok(places)
}

/// A text without the blanks around it, unless there is nothing else.
fn said(text: Option<&str>) -> Option<&str> {
    text.map(trimmed).filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use rusqlite::params;
    use serde_json::{Value, json};

    use super::*;

    /// A report of these Sessions. An older one is stored too.
    fn report(rows: &[Value]) -> Connection {
        let store = Connection::open_in_memory().unwrap();
        store
            .execute_batch(
                "CREATE TABLE served_report_current (singleton INTEGER, revision TEXT);
                 CREATE TABLE served_report_revisions (revision TEXT, complete INTEGER);
                 CREATE TABLE served_report_rows
                   (revision TEXT, ordinal INTEGER, source_authority TEXT, source_row_json TEXT);
                 INSERT INTO served_report_current VALUES (1, 'new');
                 INSERT INTO served_report_revisions VALUES ('old', 1), ('new', 1);",
            )
            .unwrap();
        let insert = |revision: &str, ordinal: usize, authority: &str, row: &Value| {
            let row = params![revision, ordinal, authority, row.to_string()];
            store
                .execute("INSERT INTO served_report_rows VALUES (?, ?, ?, ?)", row)
                .unwrap();
        };
        for (ordinal, row) in rows.iter().enumerate() {
            insert("new", ordinal, "local-observed", row);
        }
        insert("old", 0, "local-observed", &session("old", "/work/old"));
        insert(
            "new",
            rows.len(),
            "portable-opaque",
            &session("imported", "/work/imported"),
        );
        store
    }

    fn session(project: &str, path: &str) -> Value {
        json!({ "project": project, "source": { "machineId": "desk", "sourcePath": path } })
    }

    fn in_project(mut session: Value, members: &[(&str, &str)]) -> Value {
        for (name, text) in members {
            session[*name] = json!(text);
        }
        session
    }

    #[test]
    fn the_projects_with_the_most_sessions_come_first_and_then_the_second_checkouts() {
        let beds = || {
            in_project(
                session("gardens", "/work/beds"),
                &[("projectSourceId", "desk|/work/gardens")],
            )
        };
        let rows = [
            beds(),
            beds(),
            beds(),
            session("zucchini", "/work/zucchini/"),
            session("zucchini", "/work/zucchini/"),
            // One Session each: by the name as people sort it, and then by the path.
            session("Beans", "/work/a/beans"),
            session("apples", "/work/z/apples"),
            session("apples", " /work/y/apples "),
            // The same directory is counted for each project of its own.
            in_project(session("zucchini", "/work/zucchini/"), &[("rawProject", "other")]),
            in_project(session("zucchini", "/work/zucchini/"), &[("rawProject", "other")]),
            session("gardens", "/work/gardens"),
        ];
        let expected = [
            "/work/gardens",
            "/work/zucchini",
            "/work/y/apples",
            "/work/z/apples",
            "/work/a/beans",
            "/work/beds",
        ];
        assert_eq!(reported(&report(&rows), "desk").unwrap(), expected);
    }

    #[test]
    fn a_session_without_a_directory_of_this_machine_names_none() {
        let nowhere = |source: Value| json!({ "project": "p", "source": source });
        let rows = [
            json!({ "project": "p" }),
            nowhere(json!({})),
            nowhere(json!({ "machineId": "desk", "sourcePath": " " })),
            nowhere(json!({ "machineId": "laptop", "sourcePath": "/work/there" })),
            session("p", "work/relative"),
            session("p", "/work/\u{0}"),
            // The project was seen on another machine, or somewhere that is no path.
            in_project(session("p", "/work/one"), &[("projectSourceId", "laptop|/work/other")]),
            in_project(session("p", "/work/two"), &[("projectSourceId", "desk|relative")]),
            in_project(session("p", "/work/three"), &[("projectSourceId", " ")]),
        ];
        let expected = ["/work/one", "/work/three", "/work/two"];
        assert_eq!(reported(&report(&rows), "desk").unwrap(), expected);
        assert_eq!(reported(&report(&[]), "desk").unwrap(), [""; 0]);
    }

    #[test]
    fn a_report_that_cannot_be_read_names_nothing() {
        let store = report(&[json!({ "project": 1 })]);
        assert!(reported(&store, "desk").is_err());
        store.execute("DELETE FROM served_report_current", []).unwrap();
        assert_eq!(reported(&store, "desk").unwrap(), [""; 0]);
    }

    #[test]
    fn two_spellings_of_a_directory_are_one() {
        let directories = [
            "/work/a/../b/",
            "/work//b",
            "relative",
            "/work/\0",
            "/work/./c",
            "/",
            "/..",
        ];
        let directories = directories.map(str::to_owned);
        assert_eq!(unique_checkouts(&directories), ["/work/b", "/work/c", "/"]);
    }
}
