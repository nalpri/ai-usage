//! The branches of Work beside the TypeScript application: from the same store both make the same index, the same links
//! and the same tasks.
//!
//! `golden/branches.jsonl` has a case for each rule, which `typescript/branches.js` writes. The other test starts the
//! TypeScript code with `bun`, and needs its dependencies: `bun install --frozen-lockfile`, then
//! `cargo test --package ai-usage-store-writer --test branches -- --include-ignored`. `SEED` makes the stores of an
//! earlier run again, and `STORES` says how many.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

#[path = "older_stores/mod.rs"]
mod older_stores;

use std::collections::BTreeMap;
use std::io::{BufRead as _, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::work::{BranchFacts, reconcile_branches};
use older_stores::{Rows, contents_of};
use rusqlite::Connection;
use rusqlite::config::DbConfig;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;

/// The tables that a case fills or that the reconciliation writes, in the order that their rows need each other.
const TABLES: [&str; 12] = [
    "served_report_revisions",
    "served_report_current",
    "served_report_rows",
    "claude_desktop_sessions",
    "pull_request_observations",
    "work_threads",
    "work_thread_links",
    "work_thread_events",
    "work_thread_combinations",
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
    facts: Facts,
    answer: Value,
    /// The tables that hold something else afterwards.
    changed: Rows,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Facts {
    default_branches: BTreeMap<String, String>,
    host_aliases: Vec<(String, String)>,
    now: String,
    shared_branches: Vec<String>,
}

struct Store {
    _directory: TempDir,
    path: PathBuf,
    writer: StoreWriter,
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

    fn reconcile(&mut self, facts: &Facts) -> Value {
        let default_branch_of = |folder: &str| facts.default_branches.get(folder).cloned();
        let facts_of_run = BranchFacts {
            machine_id: "desk",
            host_aliases: facts.host_aliases.clone(),
            shared_branches: &facts.shared_branches,
            default_branch_of: &default_branch_of,
        };
        match reconcile_branches(&mut self.writer, &facts_of_run, facts.now.parse().unwrap()) {
            Ok(done) => json!({
                "branchLinks": done.linked,
                "created": done.created,
                "desktopTitlesSkipped": done.desktop_titles_skipped,
                "indexed": done.is_indexed,
                "suppressed": done.suppressed,
                "truncated": done.is_truncated,
            }),
            Err(error) => json!({ "failure": error.reason().as_str(), "operation": error.operation() }),
        }
    }

    /// Does each step of a case, and holds the answers and every table of the store against those of the reference.
    fn agrees_on(&mut self, case: &Case) {
        for (at, step) in case.steps.iter().enumerate() {
            let place = format!("step {at} of \"{}\"", case.name);
            self.hold(&step.before);
            let mut expected = contents_of(&self.path).rows;
            for (table, rows) in &step.changed {
                expected.insert(table.clone(), rows.clone());
            }
            expected.retain(|_, rows| !rows.is_empty());
            assert_eq!(self.reconcile(&step.facts), step.answer, "the answer in {place}");
            let mut made = contents_of(&self.path).rows;
            number_new_ids(&step.before, &mut made);
            number_new_ids(&step.before, &mut expected);
            for (table, rows) in &expected {
                assert_eq!(made.get(table), Some(rows), "{table} after {place}");
            }
            assert_eq!(made, expected, "{place}");
        }
    }
}

/// Writes a number for each id that was made since, in the order they are met, as no two runs make the same.
fn number_new_ids(before: &Rows, rows: &mut Rows) {
    let mut known: Vec<String> = before.values().flatten().flat_map(|row| ids_of(row)).collect();
    known.sort_unstable();
    let mut made: Vec<String> = Vec::new();
    for table in ["work_threads", "work_thread_links", "work_thread_events"] {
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

fn agree(cases: impl Iterator<Item = String>) -> BTreeMap<String, u64> {
    let mut store = Store::new();
    let mut met = BTreeMap::new();
    for line in cases {
        let case: Case = serde_json::from_str(&line).unwrap();
        store.agrees_on(&case);
        *met.entry("cases".to_owned()).or_default() += 1;
        for (name, value) in case.steps.iter().flat_map(|step| step.answer.as_object().unwrap()) {
            let (name, times) = if let Some(reason) = value.as_str() {
                (reason, 1)
            } else if let Some(is_so) = value.as_bool() {
                (name.as_str(), u64::from(is_so))
            } else {
                (name.as_str(), value.as_u64().unwrap())
            };
            *met.entry(name.to_owned()).or_default() += times;
        }
    }
    met
}

#[test]
fn each_rule_is_that_of_the_typescript_store() {
    let met = agree(include_str!("golden/branches.jsonl").lines().map(str::to_owned));
    assert!(met["created"] > 50 && met["branchLinks"] > 5, "{met:?}");
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn stores_hold_what_the_typescript_store_would_hold() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    let stores = std::env::var("STORES").unwrap_or_else(|_| "40".to_owned());
    eprintln!("SEED={seed} STORES={stores}");
    let home = TempDir::new().unwrap();
    let mut typescript = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/typescript/branches.js"))
        .args(["compare", &seed, &stores])
        .env("HOME", home.path())
        .env("TMPDIR", home.path())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let lines = BufReader::new(typescript.stdout.take().unwrap()).lines();
    let met = agree(lines.map(Result::unwrap));
    assert!(typescript.wait().unwrap().success());
    println!("{met:#?}");
}
