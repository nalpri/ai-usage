//! Stores with tasks of Work, and what the TypeScript application makes of them: the cases of the golden files and of the
//! programs in `typescript/` that write them. Shared by the tests of this crate.
#![allow(
    clippy::indexing_slicing,
    clippy::print_stderr,
    clippy::print_stdout,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test, and say what they met"
)]
#![allow(dead_code, unreachable_pub, reason = "each test program uses a part of it")]

use std::collections::BTreeMap;
use std::fmt::{self, Display, Formatter};
use std::io::{BufRead as _, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use rusqlite::Connection;
use rusqlite::config::DbConfig;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::older_stores::{Rows, contents_of};

/// The tables that a case fills or that the reconciliation writes, in the order that their rows need each other.
const TABLES: [&str; 16] = [
    "served_report_revisions",
    "served_report_current",
    "served_report_rows",
    "claude_desktop_sessions",
    "pull_request_observations",
    "jira_issue_observations",
    "jira_sync_state",
    "work_threads",
    "work_thread_links",
    "work_thread_events",
    "work_thread_combinations",
    "work_thread_commands",
    "work_jira_intake",
    "work_session_branches",
    "work_session_branch_builds",
    "work_branch_reconciliation",
];

#[derive(Deserialize)]
struct Case {
    name: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
struct Step {
    before: Rows,
    facts: Value,
    answer: Value,
    /// The tables that hold something else afterwards.
    changed: Rows,
}

/// What a test does with a store and the facts of a step, and its answer.
pub type Act<Facts> = fn(&mut StoreWriter, &Path, &Facts) -> Value;

struct Store {
    _directory: TempDir,
    path: PathBuf,
    writer: StoreWriter,
}

/// Where a test is, which is told when an act fails.
struct Place(String);

impl Display for Place {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        if std::thread::panicking() {
            eprintln!("in {self}");
        }
    }
}

impl Store {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let path = directory.path().canonicalize().unwrap().join("usage-store.sqlite");
        let writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
        Self {
            _directory: directory,
            path,
            writer,
        }
    }

    fn hold(&self, rows: &Rows) {
        let store = Connection::open(&self.path).unwrap();
        store
            .set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, false)
            .unwrap();
        store.execute_batch("BEGIN").unwrap();
        for table in TABLES {
            store.execute_batch(&format!("DELETE FROM {table}")).unwrap();
            for values in rows.get(table).into_iter().flatten() {
                let insert = format!("INSERT INTO {table} VALUES ({values})");
                store.execute_batch(&insert).unwrap();
            }
        }
        store.execute_batch("COMMIT").unwrap();
    }

    /// Does each step of a case, and holds the answers and every table of the store against those of the reference.
    fn agrees_on<Facts: DeserializeOwned>(&mut self, case: &Case, act: Act<Facts>) {
        for (at, step) in case.steps.iter().enumerate() {
            let place = Place(format!("step {at} of \"{}\"", case.name));
            self.hold(&step.before);
            let mut expected = contents_of(&self.path).rows;
            for (table, rows) in &step.changed {
                expected.insert(table.clone(), rows.clone());
            }
            expected.retain(|_, rows| !rows.is_empty());
            let facts = serde_json::from_value(step.facts.clone()).unwrap();
            let answer = act(&mut self.writer, &self.path, &facts);
            assert_eq!(answer, step.answer, "the answer in {place}");
            let mut made = contents_of(&self.path).rows;
            let known = ids_known(step);
            number_new_ids(&known, &mut made);
            number_new_ids(&known, &mut expected);
            for (table, rows) in &expected {
                assert_eq!(made.get(table), Some(rows), "{table} after {place}");
            }
            assert_eq!(made, expected, "{place}");
        }
    }
}

/// The ids that the store had, and those that the facts name, such as the one of a command.
fn ids_known(step: &Step) -> Vec<String> {
    let facts = step.facts.to_string();
    let rows = step.before.values().flatten();
    let mut known: Vec<String> = rows.chain([&facts]).flat_map(|text| ids_of(text)).collect();
    known.sort_unstable();
    known
}

/// Writes a number for each id that was made since, in the order they are met, as no two runs make the same.
fn number_new_ids(known: &[String], rows: &mut Rows) {
    let mut made: Vec<String> = Vec::new();
    for table in [
        "work_threads",
        "work_thread_links",
        "work_thread_events",
        "work_thread_commands",
    ] {
        for row in rows.get_mut(table).into_iter().flatten() {
            for id in ids_of(row) {
                if known.binary_search(&id).is_ok() {
                    continue;
                }
                let number = made.iter().position(|other| *other == id).unwrap_or_else(|| {
                    made.push(id.clone());
                    made.len() - 1
                });
                *row = row.replace(&id, &format!("made-{number}"));
            }
        }
    }
}

/// The texts of a row that look like the id of a task, of a link or of an event.
fn ids_of(row: &str) -> Vec<String> {
    let parts = row.split(|character: char| !(character.is_ascii_hexdigit() || character == '-'));
    let ids = parts.filter(|part| part.len() == 36 && part.split('-').map(str::len).eq([8, 4, 4, 4, 12]));
    ids.map(str::to_owned).collect()
}

/// Holds an act against the cases, and gives how often each answer was met. Of a list, it is its length that counts.
pub fn agree<Facts: DeserializeOwned>(cases: impl Iterator<Item = String>, act: Act<Facts>) -> BTreeMap<String, u64> {
    let mut store = Store::new();
    let mut met = BTreeMap::new();
    for line in cases {
        let case: Case = serde_json::from_str(&line).unwrap();
        store.agrees_on(&case, act);
        *met.entry("cases".to_owned()).or_default() += 1;
        for (name, value) in case.steps.iter().flat_map(|step| step.answer.as_object().unwrap()) {
            let (name, times) = if let Some(reason) = value.as_str() {
                (reason, 1)
            } else if let Some(is_so) = value.as_bool() {
                (name.as_str(), u64::from(is_so))
            } else if let Some(entries) = value.as_array() {
                (name.as_str(), u64::try_from(entries.len()).unwrap())
            } else {
                (name.as_str(), value.as_u64().unwrap())
            };
            *met.entry(name.to_owned()).or_default() += times;
        }
    }
    met
}

/// The answer of a write that failed.
pub fn failure_of(error: &StoreError) -> Value {
    json!({ "failure": error.reason().as_str(), "operation": error.operation() })
}

/// Holds an act against what the program of this name says of the cases and of stores at random. `SEED` makes the stores
/// of an earlier run again, and `STORES` says how many.
pub fn agree_at_random<Facts: DeserializeOwned>(program: &str, act: Act<Facts>) {
    agree_at_random_on(program, Some, act);
}

/// The same on what is made of each case, if anything is.
pub fn agree_at_random_on<Facts: DeserializeOwned>(
    program: &str,
    make: impl FnMut(String) -> Option<String>,
    act: Act<Facts>,
) {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    let stores = std::env::var("STORES").unwrap_or_else(|_| "40".to_owned());
    eprintln!("SEED={seed} STORES={stores}");
    let home = TempDir::new().unwrap();
    let mut typescript = Command::new("bun")
        .arg(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../ai-usage-store-writer/tests/typescript")
                .join(program),
        )
        .args(["compare", &seed, &stores])
        .env("HOME", home.path())
        .env("TMPDIR", home.path())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let lines = BufReader::new(typescript.stdout.take().unwrap()).lines();
    let met = agree(lines.map(Result::unwrap).filter_map(make), act);
    assert!(typescript.wait().unwrap().success());
    println!("{met:#?}");
}
