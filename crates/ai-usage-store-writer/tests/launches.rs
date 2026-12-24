//! Launches: the same passes as `golden/make-launches.js` gave to the TypeScript store, with the same answers and rows.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::launch_evidence::{LaunchEvidence, LaunchKind};
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreErrorReason;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::launches::{MAX_SESSIONS, record_launches};
use jiff::Timestamp;
use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde::Deserialize;
use serde_json::Value;
use tempfile::TempDir;

#[derive(Deserialize)]
struct Pass {
    machine_id: String,
    harness_key: String,
    observed_at: Timestamp,
    evidence: Vec<LaunchEvidence>,
    /// What somebody else did to the store before the pass.
    before: Option<String>,
    rejected: usize,
    tables: BTreeMap<String, Vec<Vec<Value>>>,
}

/// What a launch belongs to, and then its own id or a column that is no part of the key.
const KEY: &str = "machine_id, harness_key, parent_source_session_id, 4";

fn new_store(directory: &TempDir) -> (StoreWriter, PathBuf) {
    let path = directory.path().join("usage-store.sqlite");
    let writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
    (writer, path)
}

/// The rows, each as a list of its columns.
fn rows_of(store: &Connection, table: &str) -> Vec<Vec<Value>> {
    let mut statement = store.prepare(&format!("SELECT * FROM {table} ORDER BY {KEY}")).unwrap();
    let columns = statement.column_count();
    let row = |row: &rusqlite::Row<'_>| {
        let value = |column| {
            Ok(match row.get_ref(column)? {
                ValueRef::Integer(number) => number.into(),
                ValueRef::Null => Value::Null,
                text @ (ValueRef::Real(_) | ValueRef::Text(_) | ValueRef::Blob(_)) => text.as_str()?.into(),
            })
        };
        (0..columns).map(value).collect()
    };
    let rows = statement.query_map([], row).unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

fn compare(passes: &str) {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let store = Connection::open(path).unwrap();
    let generation = || {
        let query = "SELECT value FROM usage_store_metadata WHERE key = 'generation'";
        store.query_row(query, [], |row| row.get::<_, i64>(0)).unwrap()
    };
    let before = generation();
    let passes: Vec<Pass> = serde_json::from_str(passes).unwrap();
    assert!(passes.iter().any(|pass| pass.rejected > 0));
    for (index, pass) in passes.iter().enumerate() {
        store.execute_batch(pass.before.as_deref().unwrap_or_default()).unwrap();
        let refused = record_launches(
            &mut writer,
            &pass.machine_id,
            &pass.harness_key,
            &pass.evidence,
            pass.observed_at,
        );
        assert_eq!(refused.unwrap(), pass.rejected, "pass {index}");
        for (table, rows) in &pass.tables {
            assert_eq!(&rows_of(&store, table), rows, "{table} after pass {index}");
        }
    }
    // No report is made again for a launch.
    assert_eq!(generation(), before);
}

#[test]
fn launches_become_the_rows_the_typescript_store_makes() {
    compare(include_str!("golden/launches.json"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_launches_become_the_rows_the_typescript_store_makes() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-launches.js");
    let home = TempDir::new().unwrap();
    let made = Command::new("bun")
        .arg(generator)
        .args([&seed, "500"])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    compare(std::str::from_utf8(&made.stdout).unwrap());
}

fn sessions(count: usize) -> Vec<LaunchEvidence> {
    let session = |index| {
        let mut session = LaunchEvidence::new(&format!("session-{index}"), true);
        session.add(
            "call",
            LaunchKind::Spawn,
            Instant::from_ms(0).unwrap(),
            Some("agent-one"),
        );
        session
    };
    (0..count).map(session).collect()
}

#[test]
fn what_is_known_already_is_not_written_again() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let store = Connection::open(path).unwrap();
    let changes = || {
        store
            .query_row("PRAGMA data_version", [], |row| row.get::<_, i64>(0))
            .unwrap()
    };
    let evidence = sessions(MAX_SESSIONS);
    let mut record = |now: &str| record_launches(&mut writer, "machine", "claude", &evidence, now.parse().unwrap());
    let empty = changes();
    record("2026-07-15T10:00:00Z").unwrap();
    let recorded = changes();
    assert_ne!(empty, recorded);
    record("2026-07-15T11:00:00Z").unwrap();
    assert_eq!(changes(), recorded);
    assert_eq!(rows_of(&store, "session_launch_edges").len(), MAX_SESSIONS);
}

#[test]
fn a_pass_that_is_no_pass_is_refused() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let now = "2026-07-15T10:00:00Z".parse().unwrap();
    for (machine_id, harness_key, count) in [
        ("", "claude", 1),
        ("a\nb", "claude", 1),
        ("machine", "", 1),
        ("machine", "claude", MAX_SESSIONS + 1),
    ] {
        let refused = record_launches(&mut writer, machine_id, harness_key, &sessions(count), now).unwrap_err();
        assert_eq!(refused.reason(), StoreErrorReason::InvalidInput);
    }
    let store = Connection::open(path).unwrap();
    assert!(rows_of(&store, "session_launch_edge_sessions").is_empty());
}
