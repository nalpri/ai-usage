//! Observations of the installed clients: the same passes as `golden/make-executors.js` gave to the TypeScript store, with
//! the same rows.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;

use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::instant::Instant;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::executors::record_observations;
use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde::Deserialize;
use serde_json::Value;
use tempfile::TempDir;

#[derive(Deserialize)]
struct Pass {
    observations: Vec<Observation>,
    inserted: u64,
    tables: BTreeMap<String, Vec<Vec<Value>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Observation {
    account_fingerprint: Option<String>,
    auth_evidence: String,
    auth_method: Option<String>,
    auth_state: String,
    binary_path: Option<String>,
    harness: String,
    machine_id: String,
    observed_at: Instant,
    outcome: String,
    version: Option<String>,
}

impl From<&Observation> for ExecutorObservation {
    fn from(given: &Observation) -> Self {
        Self {
            account_fingerprint: given.account_fingerprint.clone(),
            auth_evidence: given.auth_evidence.clone(),
            auth_method: given.auth_method.clone(),
            auth_state: AuthState::parse(&given.auth_state).unwrap(),
            binary_path: given.binary_path.clone(),
            harness: ExecutorHarness::parse(&given.harness).unwrap(),
            machine_id: given.machine_id.clone(),
            observed_at: given.observed_at,
            outcome: ObservationOutcome::parse(&given.outcome).unwrap(),
            version: given.version.clone(),
        }
    }
}

/// The rows, each as a list of its columns. The first one is the number of an observation, or the machine of an account.
fn rows_of(store: &Connection, table: &str) -> Vec<Vec<Value>> {
    let mut statement = store.prepare(&format!("SELECT * FROM {table} ORDER BY 1, 2")).unwrap();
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
    let path = directory.path().join("usage-store.sqlite");
    let mut writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
    let store = Connection::open(path).unwrap();
    let generation = || {
        let query = "SELECT value FROM usage_store_metadata WHERE key = 'generation'";
        store.query_row(query, [], |row| row.get::<_, i64>(0)).unwrap()
    };
    let before = generation();
    let passes: Vec<Pass> = serde_json::from_str(passes).unwrap();
    // Some are refused, some push older ones out, and an account changes.
    let given = |pass: &Pass| u64::try_from(pass.observations.len()).unwrap();
    assert!(passes.iter().any(|pass| pass.inserted < given(pass)));
    let last = &passes.last().unwrap().tables;
    let inserted: u64 = passes.iter().map(|pass| pass.inserted).sum();
    assert!(u64::try_from(last["executor_observations"].len()).unwrap() < inserted);
    assert!(last["executor_account_changes"].iter().any(|row| !row[4].is_null()));
    for (index, pass) in passes.iter().enumerate() {
        let observations: Vec<ExecutorObservation> = pass.observations.iter().map(Into::into).collect();
        let stored = record_observations(&mut writer, &observations).unwrap();
        assert_eq!(stored, pass.inserted, "pass {index}");
        for (table, rows) in &pass.tables {
            assert_eq!(&rows_of(&store, table), rows, "{table} after pass {index}");
        }
    }
    // No report is made again for an observation.
    assert_eq!(generation(), before);
}

#[test]
fn observations_become_the_rows_the_typescript_store_makes() {
    compare(include_str!("golden/executors.json"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_observations_become_the_rows_the_typescript_store_makes() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-executors.js");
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
