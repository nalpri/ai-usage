//! What is collected from the histories of Codex, held to what the TypeScript application collects from the same ones.
//! `tests/golden/make-codex-sessions.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::skill_observation::SkillObservation;
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_sources::codex_sessions::{Budget, CodexCollection, CodexPlaces, collect};
use rusqlite::{Connection, params_from_iter};
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
struct Golden {
    now: Instant,
    homes: Vec<Home>,
}

#[derive(Deserialize)]
struct Home {
    files: Vec<HistoryFile>,
    database: Option<Database>,
    budget: SmallBudget,
    retired: Vec<String>,
    rows: Vec<String>,
    warnings: Vec<Value>,
    work: Vec<Value>,
    skills: Skills,
}

#[derive(Deserialize)]
struct Skills {
    /// What was rejected and whether some were cut off, of the exposures and of the invocations.
    missed: Value,
    observations: Vec<Value>,
}

#[derive(Deserialize)]
struct HistoryFile {
    path: String,
    text: String,
    modified: u64,
    /// Its name says that it is compressed, and it is not.
    #[serde(default)]
    damaged: bool,
}

#[derive(Deserialize)]
struct Database {
    path: String,
    broken: Option<String>,
    edges: Vec<Vec<Value>>,
    threads: Vec<Vec<Value>>,
}

#[derive(Deserialize)]
struct SmallBudget {
    files: Option<usize>,
    record_bytes: Option<usize>,
}

impl Home {
    fn write(&self, home: &Path) {
        let codex = home.join(".codex");
        fs::create_dir_all(codex.join("sessions")).unwrap();
        for file in &self.files {
            let path = codex.join(&file.path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            if file.path.ends_with(".zst") && !file.damaged {
                fs::write(&path, zstd::encode_all(file.text.as_bytes(), 3).unwrap()).unwrap();
            } else {
                fs::write(&path, &file.text).unwrap();
            }
            let modified = UNIX_EPOCH + Duration::from_secs(file.modified);
            File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(modified)
                .unwrap();
        }
        if let Some(database) = &self.database {
            database.write(&codex);
        }
    }

    fn budget(&self) -> Budget {
        let whole = Budget::default();
        Budget {
            files: self.budget.files.unwrap_or(whole.files),
            record_bytes: self.budget.record_bytes.unwrap_or(whole.record_bytes),
            ..whole
        }
    }

    /// What differs, in the words of a person who has to find out why.
    fn difference(&self, found: CodexCollection) -> Option<String> {
        let warnings: Vec<Value> = found
            .warnings
            .iter()
            .map(|warning| {
                json!([
                    warning.operation,
                    warning.rejected_records,
                    warning.withheld_sessions,
                    warning.affected_sessions,
                    warning.last_observed_at,
                ])
            })
            .collect();
        let work: Vec<String> = found
            .work_observations
            .iter()
            .map(|work| stringify(&json!(work)))
            .collect();
        let retired = found.retired_session_ids.clone();
        let skills: Vec<String> = found.skill_evidence.observations.iter().map(told).collect();
        let expected_skills: Vec<String> = self.skills.observations.iter().map(Value::to_string).collect();
        let missed = [found.skill_evidence.exposures, found.skill_evidence.invocations];
        let missed = json!(missed.map(|missed| json!([missed.rejected, missed.is_cut])));
        let rows: Vec<String> = found.flatten().map(stored).collect();
        let expected_work: Vec<String> = self.work.iter().map(stringify).collect();
        first_difference("row", &self.rows, &rows)
            .or_else(|| first_difference("work", &expected_work, &work))
            .or_else(|| (self.retired != retired).then(|| format!("retired {:?}, not {retired:?}", self.retired)))
            .or_else(|| {
                let expected: Vec<String> = self.warnings.iter().map(Value::to_string).collect();
                let warnings: Vec<String> = warnings.iter().map(Value::to_string).collect();
                first_difference("warning", &expected, &warnings)
            })
            .or_else(|| first_difference("skill", &expected_skills, &skills))
            .or_else(|| (self.skills.missed != missed).then(|| format!("missed {}, not {missed}", self.skills.missed)))
    }
}

fn told(skill: &SkillObservation) -> String {
    assert_eq!((skill.has_arguments, skill.has_succeeded), (None, None));
    let told = json!([
        skill.session_id,
        skill.tier,
        skill.key,
        skill.skill,
        skill.at,
        skill.project_path,
        skill.resolved_path
    ]);
    told.to_string()
}

fn stored(row: ai_usage_domain::usage_row::UsageRow) -> String {
    let machine = RowMachine {
        id: "machine-1".to_owned(),
        label: "Machine one".to_owned(),
    };
    let row = StoredRow::new(row, &machine, RowStatus::Active).unwrap();
    row.to_json().unwrap()
}

fn first_difference(what: &str, expected: &[String], found: &[String]) -> Option<String> {
    let count = expected.len().max(found.len());
    (0..count).find_map(|index| {
        let (expected, found) = (expected.get(index), found.get(index));
        (expected != found).then(|| format!("{what} {index}: {}", members(expected, found)))
    })
}

/// Only what differs of two objects.
fn members(expected: Option<&String>, found: Option<&String>) -> String {
    let read = |text: Option<&String>| text.and_then(|text| serde_json::from_str::<serde_json::Map<_, _>>(text).ok());
    let (Some(expected_members), Some(found_members)) = (read(expected), read(found)) else {
        return format!("expected {expected:?}, found {found:?}");
    };
    let names = expected_members.keys().chain(found_members.keys());
    let differing: BTreeMap<&String, [Option<&Value>; 2]> = names
        .map(|name| (name, [expected_members.get(name), found_members.get(name)]))
        .filter(|(_, [expected, found])| expected != found)
        .collect();
    match differing.is_empty() {
        true => format!("another order, expected {expected:?}, found {found:?}"),
        false => format!("expected and found {}", json!(differing)),
    }
}

impl Database {
    fn write(&self, codex: &Path) {
        let path = codex.join(&self.path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        if self.broken.as_deref() == Some("no database") {
            fs::write(
                &path,
                "no database at all, but long enough to be read as one".repeat(20),
            )
            .unwrap();
            return;
        }
        let database = Connection::open(&path).unwrap();
        database.pragma_update(None, "synchronous", "OFF").unwrap();
        let columns = "id TEXT, cwd TEXT, first_user_message TEXT, source TEXT, thread_source TEXT, model TEXT, \
                       created_at INTEGER, updated_at INTEGER";
        database
            .execute_batch(&format!("CREATE TABLE threads ({columns})"))
            .unwrap();
        insert(
            &database,
            "INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            &self.threads,
        );
        if self.broken.is_none() {
            database
                .execute_batch("CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT)")
                .unwrap();
            insert(&database, "INSERT INTO thread_spawn_edges VALUES (?, ?)", &self.edges);
        }
    }
}

fn insert(database: &Connection, statement: &str, rows: &[Vec<Value>]) {
    let mut statement = database.prepare(statement).unwrap();
    for row in rows {
        let values = row.iter().map(|value| match value {
            Value::String(text) => rusqlite::types::Value::Text(text.clone()),
            Value::Number(number) => match number.as_i64() {
                Some(number) => rusqlite::types::Value::Integer(number),
                None => rusqlite::types::Value::Real(number.as_f64().unwrap()),
            },
            Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => rusqlite::types::Value::Null,
        });
        statement.execute(params_from_iter(values)).unwrap();
    }
}

/// JavaScript cuts a text inside a character, and writes the half that is left as U+FFFD into a file. So it is read here.
fn golden_in(text: &str) -> Golden {
    json_input::from_str(text).unwrap()
}

/// Twice: from the files, then from the cache.
fn compare(golden: &Golden) -> Vec<String> {
    let mut differences = Vec::new();
    for (index, home) in golden.homes.iter().enumerate() {
        let directory = TempDir::new().unwrap();
        home.write(directory.path());
        let places = CodexPlaces::below(directory.path());
        for pass in ["first", "second"] {
            let found = collect(&places, &home.budget(), golden.now, &CancellationToken::new()).unwrap();
            if let Some(difference) = home.difference(found) {
                differences.push(format!("home {index}, {pass} pass, {difference}"));
                break;
            }
        }
    }
    differences
}

#[test]
fn the_histories_that_are_kept_are_collected_as_the_typescript_application_does() {
    let golden = golden_in(include_str!("golden/codex-sessions.json"));
    let differences = compare(&golden);
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_histories_are_collected_as_the_typescript_application_does() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
    let homes = std::env::var("HOMES").unwrap_or_else(|_| "300".to_owned());
    let directory = TempDir::new().unwrap();
    let written = directory.path().join("sessions.json");
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-codex-sessions.js"))
        .args([&seed, &homes])
        .arg(&written)
        .env("HOME", directory.path())
        .status()
        .unwrap();
    assert!(made.success());
    let golden = golden_in(&fs::read_to_string(&written).unwrap());
    let differences = compare(&golden);
    let count = differences.len();
    let first = differences.into_iter().take(5).collect::<Vec<_>>().join("\n");
    assert!(count == 0, "SEED={seed}: {count} homes differ, first\n{first}");
}
