//! The registry of Claude Desktop beside the TypeScript application: from the same files both warn of the same things, and
//! the store holds the same afterwards, look after look.
//!
//! `golden/desktop-registries.jsonl` has a case for each rule, which `golden/make-desktop-registries.js` writes. The other
//! test starts the TypeScript code with `bun`, and needs its dependencies: `bun install --frozen-lockfile`, then
//! `cargo test --package ai-usage-engine --test desktop_registries -- --include-ignored`. `SEED` makes the registries of
//! an earlier run again, and `REGISTRIES` says how many.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::BTreeMap;
use std::fs::{self, File, Permissions};
use std::io::{BufRead as _, BufReader};
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, UNIX_EPOCH};

use ai_usage_platform::clock::Clock;
use ai_usage_sources::desktop_sessions::{DesktopPlaces, collect};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::desktop_sessions::{begin_sweep, import_sweep};
use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const DESK: &str = "desk";

/// The tables of Desktop, and the order that their rows are compared in.
const TABLES: [(&str, &str); 3] = [
    ("claude_desktop_collection_state", "machine_id"),
    ("claude_desktop_sessions", "id"),
    (
        "claude_desktop_turn_declarations",
        "machine_id, desktop_session_id, declaration_key",
    ),
];

type Tables = BTreeMap<String, Vec<Value>>;

#[derive(Deserialize)]
struct Case {
    name: String,
    looks: Vec<Look>,
}

/// A look at the registry, and what happened to it and to the store since the one before.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Look {
    changes: Vec<Change>,
    sql: Vec<String>,
    now: String,
    /// `None` when the look failed.
    found: Option<Found>,
    has_other_titles: bool,
    /// The tables that hold something else than after the look before.
    held: Tables,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
struct Found {
    /// Sessions that the store did not take.
    refused: u64,
    sessions: usize,
    warnings: Vec<(String, Option<u64>)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    path: String,
    /// So many files, with a number in the place of `#`.
    copies: Option<usize>,
    text: Option<String>,
    padded_to: Option<usize>,
    hex: Option<String>,
    link: Option<String>,
    modified_ms: Option<f64>,
    mode: Option<u32>,
    #[serde(default)]
    is_directory: bool,
    #[serde(default)]
    is_gone: bool,
}

impl Change {
    fn apply(&self, home: &Path) {
        let Some(copies) = self.copies else {
            return self.apply_to(&home.join(&self.path));
        };
        for at in 0..copies {
            self.apply_to(&home.join(self.path.replace('#', &format!("{at:04}"))));
        }
    }

    fn apply_to(&self, target: &Path) {
        let directory = if self.is_directory {
            Some(target)
        } else {
            target.parent()
        };
        fs::create_dir_all(directory.unwrap()).unwrap();
        if self.is_gone && target.exists() {
            fs::remove_file(target).unwrap();
        }
        if let Some(link) = &self.link {
            symlink(link, target).unwrap();
        }
        if let Some(hex) = &self.hex {
            let bytes = (0..hex.len()).step_by(2);
            let bytes = bytes.map(|at| u8::from_str_radix(hex.get(at..at + 2).unwrap(), 16).unwrap());
            fs::write(target, bytes.collect::<Vec<_>>()).unwrap();
        }
        if let Some(text) = &self.text {
            let padding = self.padded_to.map_or(0, |size| size - text.len());
            fs::write(target, format!("{text}{}", " ".repeat(padding))).unwrap();
        }
        if let Some(ms) = self.modified_ms {
            let since = Duration::from_secs_f64(ms.abs() / 1000.0);
            let modified = if ms < 0.0 {
                UNIX_EPOCH - since
            } else {
                UNIX_EPOCH + since
            };
            File::options()
                .write(true)
                .open(target)
                .unwrap()
                .set_modified(modified)
                .unwrap();
        }
        if let Some(mode) = self.mode {
            fs::set_permissions(target, Permissions::from_mode(mode)).unwrap();
        }
    }

    /// Lets the home be removed.
    fn open_again(&self, home: &Path) {
        if self.mode == Some(0) {
            fs::set_permissions(home.join(&self.path), Permissions::from_mode(0o700)).unwrap();
        }
    }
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

    fn agrees_on(&mut self, case: &Case) {
        let home = TempDir::new().unwrap();
        let store = Connection::open(&self.path).unwrap();
        store.pragma_update(None, "ignore_check_constraints", true).unwrap();
        for (table, _) in TABLES {
            store.execute_batch(&format!("DELETE FROM {table}")).unwrap();
        }
        let mut expected: Tables = TABLES.map(|(table, _)| (table.to_owned(), Vec::new())).into();
        for (at, look) in case.looks.iter().enumerate() {
            let place = format!("look {at} at \"{}\"", case.name);
            for change in &look.changes {
                change.apply(home.path());
            }
            for statement in &look.sql {
                store.execute_batch(statement).unwrap();
            }
            let generation = generation_of(&store);
            let (found, has_other_titles) = self.look(home.path(), &look.now);
            assert_eq!(found, look.found, "{place}");
            assert_eq!(has_other_titles, look.has_other_titles, "the titles after {place}");
            let has_other_generation = generation_of(&store) != generation;
            assert_eq!(
                has_other_generation, look.has_other_titles,
                "the generation after {place}"
            );
            expected.extend(look.held.clone());
            let held = held_by(&store);
            for (table, rows) in &expected {
                let made = held.get(table).unwrap();
                for (made, row) in made.iter().zip(rows) {
                    assert_eq!(made, row, "{table} after {place}");
                }
                assert_eq!(made.len(), rows.len(), "the rows of {table} after {place}");
            }
        }
        for change in case.looks.iter().flat_map(|look| &look.changes) {
            change.open_again(home.path());
        }
    }

    /// As the source of the engine does it.
    fn look(&mut self, home: &Path, now: &str) -> (Option<Found>, bool) {
        let now = now.parse::<jiff::Timestamp>().unwrap().into();
        begin_sweep(&mut self.writer, DESK, now).unwrap();
        let Ok(sweep) = collect(&DesktopPlaces::below(home), DESK, now, &CancellationToken::new()) else {
            return (None, false);
        };
        let imported = import_sweep(&mut self.writer, DESK, (&sweep.sessions, &sweep.coverage), now).unwrap();
        let warnings = sweep.warnings.into_iter();
        let found = Found {
            refused: 0,
            sessions: sweep.sessions.len(),
            warnings: warnings
                .map(|warning| (warning.operation.to_owned(), warning.rejected_records))
                .collect(),
        };
        (Some(found), imported.has_other_titles)
    }
}

fn generation_of(store: &Connection) -> i64 {
    let query = "SELECT value FROM usage_store_metadata WHERE key = 'generation'";
    store.query_row(query, [], |row| row.get(0)).unwrap()
}

fn held_by(store: &Connection) -> Tables {
    let rows_of = |(table, order): (&str, &str)| {
        let mut statement = store
            .prepare(&format!("SELECT * FROM {table} ORDER BY {order}"))
            .unwrap();
        let columns = statement.column_count();
        let rows = statement.query_map([], |row| {
            (0..columns).map(|at| Ok(value_of(row.get_ref(at)?))).collect()
        });
        (table.to_owned(), rows.unwrap().map(Result::unwrap).collect())
    };
    TABLES.map(rows_of).into()
}

fn value_of(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) => json!(number),
        ValueRef::Real(number) => json!(number),
        ValueRef::Text(text) => json!(str::from_utf8(text).unwrap()),
        ValueRef::Blob(bytes) => json!([bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>()]),
    }
}

/// Holds each case against the reference, and counts what they met.
fn agree(cases: impl Iterator<Item = String>) -> BTreeMap<String, u64> {
    let mut store = Store::new();
    let mut met = BTreeMap::new();
    for line in cases {
        let case: Case = serde_json::from_str(&line).unwrap();
        store.agrees_on(&case);
        let mut meet = |what: &str, times: usize| {
            *met.entry(what.to_owned()).or_default() += u64::try_from(times).unwrap();
        };
        meet("registries", 1);
        for look in case.looks {
            meet("looks", 1);
            meet("other titles", usize::from(look.has_other_titles));
            for (table, rows) in &look.held {
                meet(table, rows.len());
            }
            for (operation, _) in look.found.into_iter().flat_map(|found| found.warnings) {
                meet(&operation, 1);
            }
        }
    }
    met
}

#[test]
fn each_rule_is_that_of_the_typescript_application() {
    let met = agree(
        include_str!("golden/desktop-registries.jsonl")
            .lines()
            .map(str::to_owned),
    );
    assert!(met["registries"] > 60 && met["other titles"] > 30, "{met:?}");
}

/// The TypeScript code, which ends with the test also when that fails.
struct TypeScript(Child);

impl Drop for TypeScript {
    fn drop(&mut self) {
        drop(self.0.kill());
        drop(self.0.wait());
    }
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn random_registries_are_kept_as_the_typescript_application_keeps_them() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    let registries = std::env::var("REGISTRIES").unwrap_or_else(|_| "40".to_owned());
    eprintln!("SEED={seed} REGISTRIES={registries}");
    let home = TempDir::new().unwrap();
    let typescript = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-desktop-registries.js"))
        .args(["compare", &seed, &registries])
        .env("HOME", home.path())
        .env("TMPDIR", home.path())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut typescript = TypeScript(typescript);
    let lines = BufReader::new(typescript.0.stdout.take().unwrap()).lines();
    let met = agree(lines.map(Result::unwrap));
    assert!(typescript.0.wait().unwrap().success());
    println!("{met:#?}");
}
