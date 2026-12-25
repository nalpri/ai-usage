//! The homes of the golden files: databases that other programs write, what happens to them between two collections, and
//! what the TypeScript application collects from them each time.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;

/// What is under test, for the homes of one harness.
pub(crate) struct Harness {
    pub(crate) collect: fn(home: &Path, now: Instant, asked: &Value) -> Collected,
    /// The directories with the databases of the harness, in which nothing may be made.
    pub(crate) beside: fn(home: &Path) -> Vec<PathBuf>,
}

pub(crate) struct Collected {
    /// How many rows were announced.
    pub(crate) row_count: usize,
    pub(crate) rows: Vec<UsageRow>,
    /// `None` for a harness of which nothing is ever retired.
    pub(crate) retired: Option<Vec<String>>,
    /// Of each its operation, its records and the unknown types that it names.
    pub(crate) warnings: Vec<Value>,
    /// What only this harness tells.
    pub(crate) told: Value,
}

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
    /// The settings of the harness.
    #[serde(default)]
    asked: Value,
    changes: Vec<Change>,
    retired: Option<Vec<String>>,
    rows: Vec<String>,
    #[serde(default)]
    told: Value,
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
    /// Bytes that may be no text.
    hex: Option<String>,
    /// When the text was written, in milliseconds.
    modified: Option<u64>,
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
            let bytes = self.hex.as_ref().map(|hex| hex::decode(hex).unwrap());
            let content = bytes.unwrap_or_else(|| self.text.clone().unwrap().into_bytes());
            fs::write(&target, content).unwrap();
            if let Some(modified) = self.modified {
                let file = File::options().append(true).open(&target).unwrap();
                file.set_modified(UNIX_EPOCH + Duration::from_millis(modified)).unwrap();
            }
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
    fn difference(&self, harness: &Harness, are_new: bool) -> Option<String> {
        let directory = TempDir::new().unwrap();
        let home = directory.path().join("home");
        fs::create_dir(&home).unwrap();
        let mut open = HashMap::new();
        let now = Instant::from_ms(NOW_MS).unwrap();
        self.passes.iter().enumerate().find_map(|(index, pass)| {
            for change in &pass.changes {
                change.apply(&home, &mut open);
                if are_new {
                    change.date(&home, now);
                }
            }
            let before = files_in(&(harness.beside)(&home));
            ["changed", "unchanged"].into_iter().find_map(|files| {
                let found = (harness.collect)(&home, now, &pass.asked);
                let made = (files_in(&(harness.beside)(&home)) != before)
                    .then(|| "it made a file beside a database".to_owned());
                let difference = pass.difference(found, home.to_str().unwrap()).or(made);
                difference.map(|difference| format!("pass {index} of {files} files, {difference}"))
            })
        })
    }
}

fn files_in(directories: &[PathBuf]) -> Vec<PathBuf> {
    let entries = directories.iter().filter_map(|directory| directory.read_dir().ok());
    let mut files: Vec<_> = entries.flatten().map(|entry| entry.unwrap().path()).collect();
    files.sort();
    files
}

impl Pass {
    /// What differs, in the words of a person who has to find out why.
    fn difference(&self, found: Collected, home: &str) -> Option<String> {
        let Collected {
            row_count,
            rows,
            retired,
            warnings,
            told,
        } = found;
        let rows = rows.into_iter().map(|row| stored(row, home).to_json().unwrap());
        let rows: Vec<String> = rows.collect();
        let warnings: Vec<String> = warnings.iter().map(Value::to_string).collect();
        let expected: Vec<String> = self.warnings.iter().map(Value::to_string).collect();
        first_difference("row", &self.rows, &rows)
            .or_else(|| (self.retired != retired).then(|| format!("retired {retired:?}, not {:?}", self.retired)))
            .or_else(|| first_difference("warning", &expected, &warnings))
            .or_else(|| (told != self.told).then(|| format!("told: expected {}, found {told}", self.told)))
            .or_else(|| (row_count != rows.len()).then(|| format!("{row_count} rows were announced")))
    }
}

/// As the engine imports it.
pub(crate) fn stored(mut row: UsageRow, home: &str) -> StoredRow {
    // Before the digests of the row are made, for every home has another name.
    for path in [&mut row.source.source_path, &mut row.source.artifact_path]
        .into_iter()
        .flatten()
        .flatten()
    {
        *path = path.replace(home, "{home}");
    }
    let machine = RowMachine {
        id: "machine-1".to_owned(),
        label: "Machine one".to_owned(),
    };
    StoredRow::new(row, &machine, RowStatus::Active).unwrap()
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

/// Every home that is collected otherwise than the TypeScript application does.
pub(crate) fn differences(harness: &Harness, golden: &str) -> Vec<String> {
    let homes: Vec<Home> = serde_json::from_str(golden).unwrap();
    let homes = homes.iter().enumerate();
    let differences = homes.flat_map(|(index, home)| {
        [("older", false), ("new", true)]
            .into_iter()
            .filter_map(move |(age, are_new)| {
                let difference = home.difference(harness, are_new)?;
                Some(format!(
                    "home {index} ({}) with {age} databases, {difference}",
                    home.name
                ))
            })
    });
    differences.collect()
}

/// The same for other homes: `HOMES` of them, from `SEED`, which this program of the golden files makes.
pub(crate) fn assert_others_agree(harness: &Harness, maker: &str) {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
    let homes = std::env::var("HOMES").unwrap_or_else(|_| "300".to_owned());
    let directory = TempDir::new().unwrap();
    let written = directory.path().join("homes.json");
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(maker))
        .args([&seed, &homes])
        .arg(&written)
        .env("HOME", directory.path())
        .status()
        .unwrap();
    assert!(made.success());
    let differences = differences(harness, &fs::read_to_string(&written).unwrap());
    let count = differences.len();
    let first = differences.into_iter().take(5).collect::<Vec<_>>().join("\n");
    assert!(count == 0, "SEED={seed}: {count} homes differ, first\n{first}");
}
