//! What the Sessions of Codex asked: the same steps of the same passes as `golden/make-codex-work.js` gave to the
//! TypeScript store, with the same answers and rows.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_observation::{WorkFormat, WorkObservation};
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreErrorReason;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::codex_work::{CodexWorkPass, MAX_SESSIONS};
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Deserialize;
use tempfile::TempDir;

#[derive(Deserialize)]
struct Step {
    pass: String,
    machine_id: String,
    phase: Phase,
    observed_at: Option<Timestamp>,
    sessions: Vec<WorkObservation>,
    /// What somebody else did to the store before the step.
    before: Option<String>,
    rejected: usize,
    tables: BTreeMap<String, Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Start,
    Observations,
    Complete,
}

fn new_store(directory: &TempDir) -> (StoreWriter, PathBuf) {
    let path = directory.path().join("usage-store.sqlite");
    let writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
    (writer, path)
}

/// Each row as SQL writes its columns.
fn rows_of(store: &Connection, table: &str) -> Vec<String> {
    let query = "SELECT group_concat('quote(' || name || ')', ' || '', '' || ') FROM pragma_table_info(?)";
    let row: String = store.query_row(query, [table], |row| row.get(0)).unwrap();
    let query = format!("SELECT {row} FROM {table} ORDER BY machine_id, source_session_id");
    let mut statement = store.prepare(&query).unwrap();
    let rows = statement.query_map([], |row| row.get(0)).unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

fn id_of_last_pass(store: &Connection, machine_id: &str) -> String {
    let query =
        "SELECT collection_id FROM codex_work_collection_coverage WHERE machine_id = ? AND source_session_id = ''";
    store.query_row(query, [machine_id], |row| row.get(0)).unwrap()
}

fn compare(steps: &str) {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let store = Connection::open(path).unwrap();
    let generation = || {
        let query = "SELECT value FROM usage_store_metadata WHERE key = 'generation'";
        store.query_row(query, [], |row| row.get::<_, i64>(0)).unwrap()
    };
    let before = generation();
    let steps: Vec<Step> = serde_json::from_str(steps).unwrap();
    assert!(steps.iter().any(|step| step.rejected > 0));
    let mut passes = BTreeMap::new();
    // Each pass has an identity of its own making, and the golden file calls it by a name.
    let mut names: Vec<(String, String)> = Vec::new();
    for (index, step) in steps.into_iter().enumerate() {
        store.execute_batch(step.before.as_deref().unwrap_or_default()).unwrap();
        let refused = match step.phase {
            Phase::Start => {
                let pass = CodexWorkPass::begin(&mut writer, &step.machine_id).unwrap();
                names.push((id_of_last_pass(&store, &step.machine_id), step.pass.clone()));
                passes.insert(step.pass, pass);
                0
            }
            Phase::Observations => passes[&step.pass]
                .record(&mut writer, &step.sessions, step.observed_at.unwrap())
                .unwrap(),
            Phase::Complete => {
                passes.remove(&step.pass).unwrap().complete(&mut writer).unwrap();
                0
            }
        };
        assert_eq!(refused, step.rejected, "step {index}");
        for (table, expected) in &step.tables {
            let named = |row: String| names.iter().fold(row, |row, (id, name)| row.replace(id, name));
            let rows: Vec<String> = rows_of(&store, table).into_iter().map(named).collect();
            assert_eq!(&rows, expected, "{table} after step {index}");
        }
    }
    // No report is made again for a question.
    assert_eq!(generation(), before);
}

#[test]
fn questions_become_the_rows_the_typescript_store_makes() {
    compare(include_str!("golden/codex-work.json"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_questions_become_the_rows_the_typescript_store_makes() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-codex-work.js");
    let home = TempDir::new().unwrap();
    let made = Command::new("bun")
        .arg(generator)
        .args([&seed, "600"])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    compare(std::str::from_utf8(&made.stdout).unwrap());
}

fn sessions(count: usize) -> Vec<WorkObservation> {
    let session = |index| WorkObservation {
        format: WorkFormat::CodexV1,
        source_session_id: format!("session-{index}"),
        originator: None,
        source: None,
        thread_source: None,
        forked_from_id: None,
        last_event_at: Instant::from_ms(0).unwrap(),
        latest_user_message_at: None,
        requests: Vec::new(),
        omitted_requests: 0,
        rejected_records: 0,
    };
    (0..count).map(session).collect()
}

#[test]
fn a_session_that_says_nothing_new_keeps_its_row() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let store = Connection::open(path).unwrap();
    let mut passed = |now: &str| {
        let pass = CodexWorkPass::begin(&mut writer, "machine").unwrap();
        assert_eq!(pass.record(&mut writer, &sessions(2), now.parse().unwrap()).unwrap(), 0);
        pass.complete(&mut writer).unwrap();
        (
            rows_of(&store, "codex_work_observations"),
            id_of_last_pass(&store, "machine"),
        )
    };
    let (rows, first) = passed("2026-07-15T10:00:00Z");
    let (rows_again, second) = passed("2026-07-15T11:00:00Z");
    assert_eq!(rows_again, rows);
    assert_ne!(second, first);
    // All of them are known to be of the second pass.
    let covered = rows_of(&store, "codex_work_collection_coverage");
    assert_eq!(covered.len(), 3);
    assert!(covered.iter().all(|row| row.contains(&second)), "{covered:?}");
}

#[test]
fn a_pass_that_is_no_pass_is_refused() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let store = Connection::open(path).unwrap();
    for machine_id in ["", "a\nb", &"é".repeat(257)] {
        let refused = CodexWorkPass::begin(&mut writer, machine_id).unwrap_err();
        assert_eq!(refused.reason(), StoreErrorReason::InvalidInput, "{machine_id}");
    }
    assert!(rows_of(&store, "codex_work_collection_coverage").is_empty());
    let pass = CodexWorkPass::begin(&mut writer, &"é".repeat(256)).unwrap();
    let now = "2026-07-15T10:00:00Z".parse().unwrap();
    let refused = pass.record(&mut writer, &sessions(MAX_SESSIONS + 1), now).unwrap_err();
    assert_eq!(refused.reason(), StoreErrorReason::InvalidInput);
    assert!(rows_of(&store, "codex_work_observations").is_empty());
    assert_eq!(pass.record(&mut writer, &sessions(MAX_SESSIONS), now).unwrap(), 0);
    assert_eq!(rows_of(&store, "codex_work_observations").len(), MAX_SESSIONS);
}
