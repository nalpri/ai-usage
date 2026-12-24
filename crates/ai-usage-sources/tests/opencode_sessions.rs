//! What is collected from the databases of OpenCode, held to what the TypeScript application collects from the same ones.
//! `tests/golden/make-opencode-homes.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_sources::opencode_sessions::{OpencodeCollection, OpencodePlaces, collect};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

/// A call without a date has the prices of then. It is long after the databases were written, unless they are dated so.
const NOW_MS: i64 = 4_102_444_800_000;

#[derive(Deserialize)]
struct Home {
    name: String,
    passes: Vec<Pass>,
}

/// A collection, and what happened to the home since the one before.
#[derive(Deserialize)]
struct Pass {
    changes: Vec<Change>,
    retired: Vec<String>,
    rows: Vec<String>,
    /// Of each its operation, its records and the unknown types that it names.
    warnings: Vec<Value>,
}

/// `{home}` in a text, in a link or in a statement is the home itself.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    path: String,
    sql: Option<String>,
    /// The program that wrote to the database goes on, so what it wrote is still in its log.
    #[serde(default)]
    is_open: bool,
    /// The program lets nobody read from now on.
    #[serde(default)]
    is_locked: bool,
    text: Option<String>,
    link: Option<String>,
    #[serde(default)]
    is_gone: bool,
}

impl Change {
    fn apply(&self, home: &Path, open: &mut HashMap<String, Connection>) {
        let target = home.join(&self.path);
        let written = |text: &str| text.replace("{home}", home.to_str().unwrap());
        open.remove(&self.path);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        if self.is_locked {
            let database = Connection::open(&target).unwrap();
            database.execute_batch("BEGIN EXCLUSIVE").unwrap();
            open.insert(self.path.clone(), database);
            return;
        }
        if let Some(sql) = &self.sql {
            let database = Connection::open(&target).unwrap();
            database.execute_batch("PRAGMA synchronous = OFF").unwrap();
            database.execute_batch(&written(sql)).unwrap();
            if self.is_open {
                open.insert(self.path.clone(), database);
            }
            return;
        }
        for ending in ["", "-wal", "-shm"] {
            let file = home.join(format!("{}{ending}", self.path));
            if file.symlink_metadata().is_ok() {
                fs::remove_file(file).unwrap();
            }
        }
        if let Some(link) = &self.link {
            symlink(written(link), &target).unwrap();
        } else if !self.is_gone {
            fs::write(&target, self.text.as_ref().unwrap()).unwrap();
        }
    }

    /// Dates what it wrote, if it wrote something.
    fn date(&self, home: &Path, now: Instant) {
        let now = UNIX_EPOCH + Duration::from_millis(now.ms().unsigned_abs());
        for ending in ["", "-wal"].into_iter().filter(|_| self.sql.is_some()) {
            if let Ok(file) = File::options()
                .append(true)
                .open(home.join(format!("{}{ending}", self.path)))
            {
                file.set_modified(now).unwrap();
            }
        }
    }
}

impl Home {
    /// Twice after each change: from what changed, then from the cache alone, or from the databases again when they are
    /// as old as the collection.
    fn difference(&self, are_new: bool) -> Option<String> {
        let directory = TempDir::new().unwrap();
        let home = directory.path().join("home");
        fs::create_dir(&home).unwrap();
        let places = OpencodePlaces::below(&home);
        let mut open = HashMap::new();
        let now = Instant::from_ms(NOW_MS).unwrap();
        self.passes.iter().enumerate().find_map(|(index, pass)| {
            for change in &pass.changes {
                change.apply(&home, &mut open);
                if are_new {
                    change.date(&home, now);
                }
            }
            let before = files_beside(&places);
            ["changed", "unchanged"].into_iter().find_map(|files| {
                let found = collect(&places, now, &CancellationToken::new()).unwrap();
                let made = (files_beside(&places) != before).then(|| "it made a file beside a database".to_owned());
                let difference = pass.difference(found, home.to_str().unwrap()).or(made);
                difference.map(|difference| format!("pass {index} of {files} files, {difference}"))
            })
        })
    }
}

fn files_beside(places: &OpencodePlaces) -> Vec<std::path::PathBuf> {
    let directories = places.live.iter().filter_map(|path| path.parent()?.read_dir().ok());
    let mut files: Vec<_> = directories.flatten().map(|entry| entry.unwrap().path()).collect();
    files.sort();
    files
}

impl Pass {
    /// What differs, in the words of a person who has to find out why.
    fn difference(&self, found: OpencodeCollection, home: &str) -> Option<String> {
        let row_count = found.row_count();
        let warnings: Vec<String> = found
            .warnings
            .iter()
            .map(|warning| {
                let types = warning
                    .detail
                    .strip_prefix("of types that are not known: ")
                    .unwrap_or_default();
                json!([warning.operation, warning.rejected_records, types]).to_string()
            })
            .collect();
        let retired = found.retired_session_ids.clone();
        let rows: Vec<String> = found.flatten().map(|row| stored(row, home)).collect();
        let expected: Vec<String> = self.warnings.iter().map(Value::to_string).collect();
        first_difference("row", &self.rows, &rows)
            .or_else(|| first_difference("retired", &self.retired, &retired))
            .or_else(|| first_difference("warning", &expected, &warnings))
            .or_else(|| (row_count != rows.len()).then(|| format!("{row_count} rows were announced")))
    }
}

fn stored(mut row: UsageRow, home: &str) -> String {
    // Before the digests of the row are made, for every home has another name.
    if let Some(Some(folder)) = &mut row.source.source_path {
        *folder = folder.replace(home, "{home}");
    }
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
    if differing.is_empty() {
        format!("another order, expected {expected:?}, found {found:?}")
    } else {
        format!("expected and found {}", json!(differing))
    }
}

fn differences(golden: &str) -> Vec<String> {
    let homes: Vec<Home> = serde_json::from_str(golden).unwrap();
    let homes = homes.iter().enumerate();
    let differences = homes.flat_map(|(index, home)| {
        [("older", false), ("new", true)]
            .into_iter()
            .filter_map(move |(age, are_new)| {
                let difference = home.difference(are_new)?;
                Some(format!(
                    "home {index} ({}) with {age} databases, {difference}",
                    home.name
                ))
            })
    });
    differences.collect()
}

#[test]
fn the_homes_that_are_kept_are_collected_as_the_typescript_application_does() {
    let differences = differences(include_str!("golden/opencode-homes.json"));
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_homes_are_collected_as_the_typescript_application_does() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
    let homes = std::env::var("HOMES").unwrap_or_else(|_| "300".to_owned());
    let directory = TempDir::new().unwrap();
    let written = directory.path().join("homes.json");
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-opencode-homes.js"))
        .args([&seed, &homes])
        .arg(&written)
        .env("HOME", directory.path())
        .status()
        .unwrap();
    assert!(made.success());
    let differences = differences(&fs::read_to_string(&written).unwrap());
    let count = differences.len();
    let first = differences.into_iter().take(5).collect::<Vec<_>>().join("\n");
    assert!(count == 0, "SEED={seed}: {count} homes differ, first\n{first}");
}
