//! Looks at checkouts: the same imports as `golden/make-checkout-looks.js` gave to the TypeScript store, with the same
//! rows.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::HashSet;
use std::path::Path;
use std::process::Command;

use ai_usage_domain::checkout::{Checkout, CheckoutLook, Untold};
use ai_usage_domain::instant::Instant;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::checkouts::import_looks;
use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde::Deserialize;
use serde_json::Value;
use tempfile::TempDir;

#[derive(Deserialize)]
struct Import {
    observations: Vec<Observation>,
    rows: Vec<Vec<Value>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Observation {
    ahead: Option<u64>,
    behind: Option<u64>,
    branch: Option<String>,
    checkout_path: String,
    head_sha: Option<String>,
    last_commit_at: Option<Instant>,
    machine_id: String,
    modified_count: Option<u64>,
    observed_at: Instant,
    outcome: String,
    staged_count: Option<u64>,
    untracked_count: Option<u64>,
    upstream: Option<String>,
}

impl From<Observation> for CheckoutLook {
    fn from(given: Observation) -> Self {
        Self {
            machine_id: given.machine_id,
            path: given.checkout_path,
            looked_at: given.observed_at,
            found: match &*given.outcome {
                "observed" => Ok(Checkout {
                    ahead: given.ahead,
                    behind: given.behind,
                    branch: given.branch,
                    head: given.head_sha,
                    last_commit_at: given.last_commit_at,
                    modified: given.modified_count.unwrap(),
                    staged: given.staged_count.unwrap(),
                    untracked: given.untracked_count.unwrap(),
                    upstream: given.upstream,
                }),
                "denied" => Err(Untold::Denied),
                "invalid" => Err(Untold::Invalid),
                "missing" => Err(Untold::Missing),
                "timeout" => Err(Untold::Timeout),
                outcome => unreachable!("no look is {outcome}"),
            },
        }
    }
}

fn rows_of(store: &Connection) -> Vec<Vec<Value>> {
    let mut statement = store
        .prepare("SELECT * FROM checkout_status_observations ORDER BY id")
        .unwrap();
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

fn compare(imports: &str) {
    let directory = TempDir::new().unwrap();
    let path = directory.path().join("usage-store.sqlite");
    let mut writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
    let store = Connection::open(path).unwrap();
    let generation = || {
        let query = "SELECT value FROM usage_store_metadata WHERE key = 'generation'";
        store.query_row(query, [], |row| row.get::<_, i64>(0)).unwrap()
    };
    let before = generation();
    let (mut given, mut changes, mut stored) = (0, HashSet::new(), 0);
    let imports: Vec<Import> = serde_json::from_str(imports).unwrap();
    for (index, Import { observations, rows }) in imports.into_iter().enumerate() {
        let looks: Vec<CheckoutLook> = observations.into_iter().map(Into::into).collect();
        import_looks(&mut writer, &looks).unwrap();
        assert_eq!(rows_of(&store), rows, "import {index}");
        given += looks.len();
        stored = rows.len();
        changes.extend(rows.into_iter().filter_map(|row| row[14].as_str().map(str::to_owned)));
    }
    // Some are forgotten, and counts changed now and then.
    assert!(stored < given && changes.len() > 3, "{stored} of {given}, {changes:?}");
    // No report is made again for a look.
    assert_eq!(generation(), before);
}

#[test]
fn looks_become_the_rows_the_typescript_store_makes() {
    compare(include_str!("golden/checkout-looks.json"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_looks_become_the_rows_the_typescript_store_makes() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-checkout-looks.js");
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
