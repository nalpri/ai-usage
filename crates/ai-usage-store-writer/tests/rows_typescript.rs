//! The import of rows beside that of the TypeScript application, on stores that it filled.
//!
//! These tests start the TypeScript code with `bun`, and need its dependencies: `bun install --frozen-lockfile`, then
//! `cargo test --package ai-usage-store-writer --test rows_typescript -- --include-ignored`. `SEED` makes
//! the stores of an earlier run again, and `STORES` says how many.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

#[path = "older_stores/mod.rs"]
mod older_stores;
mod rows_steps;

use std::collections::BTreeMap;
use std::io::{BufRead as _, BufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store::usage_row::UsageRow as StoredUsageRow;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_batch;
use ai_usage_store_writer::rows::local::{list_local_rows, read_local_rows};
use ai_usage_store_writer::rows::relabel::update_machine_label;
use older_stores::contents_of;
use rows_steps::{Step, clock, collected};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;

/// What the TypeScript side says, a line at a time.
#[derive(Deserialize)]
#[serde(untagged)]
enum Line {
    /// It filled a store, and copied it.
    Filled {
        sequence: usize,
        store: PathBuf,
        copy: PathBuf,
    },
    Done {
        step: Box<Step>,
        answer: Value,
        local: Vec<Value>,
    },
    Finished {
        outcome: String,
    },
}

/// A script of `typescript`, with a home of its own.
fn bun(home: &Path, script: &str) -> Command {
    let mut bun = Command::new("bun");
    bun.arg(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/typescript")
            .join(script),
    )
    .env("HOME", home);
    bun
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn stores_hold_what_the_typescript_store_would_hold() {
    let asked = Asked::by_the_environment();
    eprintln!("{asked:?}");
    println!("{:#?}", asked.compare("rows.js"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn turns_that_move_between_rows_count_once_as_in_the_typescript_store() {
    let asked = Asked::by_the_environment();
    eprintln!("{asked:?}");
    println!("{:#?}", asked.compare("passes.js"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_file_of_another_machine_is_taken_in_as_the_typescript_application_takes_it() {
    let asked = Asked::by_the_environment();
    eprintln!("{asked:?}");
    println!("{:#?}", asked.compare("merges.js"));
}

/// Which stores are made, and how many.
#[derive(Debug)]
struct Asked {
    seed: String,
    stores: String,
}

impl Asked {
    fn by_the_environment() -> Self {
        Self {
            seed: std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string()),
            stores: std::env::var("STORES").unwrap_or_else(|_| "20".to_owned()),
        }
    }

    /// Every row of every table is the same in both stores, and so is every answer, after each operation of the script.
    /// Gives how often the operations did what.
    fn compare(&self, script: &str) -> BTreeMap<String, u64> {
        let directory = TempDir::new().unwrap();
        let home = directory.path().canonicalize().unwrap();
        let mut typescript = bun(&home, script)
            .arg("compare")
            .arg(home.join("stores"))
            .args([&self.seed, &self.stores])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut go_on = typescript.stdin.take().unwrap();
        let mut stores = None;
        let mut filled = 0;
        let mut met = BTreeMap::new();
        let mut is_finished = false;
        for line in BufReader::new(typescript.stdout.take().unwrap()).lines() {
            let line = line.unwrap();
            match serde_json::from_str(&line).unwrap() {
                Line::Filled { sequence, store, copy } => {
                    stores = Some((sequence, store, StoreWriter::open(&copy, &clock()).unwrap()));
                    filled += 1;
                }
                Line::Done { step, answer, local } => {
                    let (sequence, store, copy) = stores.as_mut().unwrap();
                    assert_eq!(step.run(copy), answer, "the answer in sequence {sequence} to {line}");
                    let (rust, typescript) = (contents_of(copy.path()), contents_of(store));
                    for (table, rows) in &typescript.rows {
                        assert_eq!(
                            rust.rows.get(table),
                            Some(rows),
                            "{table} in sequence {sequence} after {line}"
                        );
                    }
                    assert_eq!(rust, typescript, "sequence {sequence} after {line}");
                    assert_eq!(
                        local_rows_of(copy),
                        local,
                        "the rows of sequence {sequence} after {line}"
                    );
                    count(&mut met, &answer);
                }
                Line::Finished { outcome } => {
                    assert_eq!(outcome, "finished");
                    is_finished = true;
                    break;
                }
            }
            go_on.write_all(b"\n").unwrap();
        }
        drop(go_on);
        assert!(typescript.wait().unwrap().success());
        assert!(is_finished);
        met.insert("stores".to_owned(), filled);
        met
    }
}

/// Every row that this machine observed itself, read as one that changed.
fn local_rows_of(store: &mut StoreWriter) -> Vec<Value> {
    let versions = list_local_rows(store, "machine-a").unwrap();
    let row_keys: Vec<String> = versions.iter().map(|version| version.row_key.clone()).collect();
    let said = |row: &StoredUsageRow| json!([row.date(), row.end_date(), row.source_path()]);
    let read = read_local_rows(store, "machine-a", &row_keys, said).unwrap();
    assert!(read.iter().map(|(version, _)| version).eq(&versions));
    let rows = read.into_iter();
    rows.map(|(version, said)| json!([version.row_key, version.content_hash, said]))
        .collect()
}

/// Counts what the operations did, to see that every rule was met.
fn count(met: &mut BTreeMap<String, u64>, answer: &Value) {
    const TEXTS: [&str; 4] = ["confirmationToken", "documentDigest", "generatedAt", "machine"];
    if let Some(result) = answer.get("result") {
        return count(met, result);
    }
    for (name, value) in answer.as_object().into_iter().flatten() {
        let (name, times) = if TEXTS.contains(&name.as_str()) || value.is_array() {
            continue;
        } else if let Some(message) = value.as_str() {
            (message, 1)
        } else if let Some(is_so) = value.as_bool() {
            (name.as_str(), u64::from(is_so))
        } else {
            (name.as_str(), value.as_u64().unwrap())
        };
        *met.entry(name.to_owned()).or_default() += times;
    }
}

/// A pass that comes in many batches advances `generation` and `machine_fleet_generation` more often than one that comes
/// whole. Nothing that is published says so, besides the two columns that hold the counters.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_report_is_the_same_however_many_batches_a_pass_had() {
    const AT: &str = "2026-06-01T10:00:00.000Z";
    let directory = TempDir::new().unwrap();
    let home = directory.path().canonicalize().unwrap();
    let machine = RowMachine {
        id: "desk".to_owned(),
        label: "Desk".to_owned(),
    };
    let now = AT.parse().unwrap();
    let rows: Vec<UsageRow> = (0..40)
        .map(|session| {
            collected(&json!({
                "calls": session, "costActual": null, "costApprox": 0.5, "costKnown": true,
                "date": "2026-06-01T09:00:00.000Z", "durationMs": 60_000, "endDate": "2026-06-01T09:01:00.000Z",
                "harness": "Codex", "linesAdded": null, "linesDeleted": null, "model": "gpt-5", "name": "Fix",
                "project": "ai-usage", "provider": "OpenAI",
                "source": { "harnessKey": "codex", "sourceSessionId": session.to_string() },
                "tokCr": 0, "tokCw": 0, "tokIn": 100, "tokOut": 10, "tools": 0, "turns": 1,
            }))
        })
        .collect();
    let stores = [("whole", rows.len()), ("parts", 3)].map(|(name, size)| {
        let path = home.join(name).join("usage-store.sqlite");
        let mut writer = StoreWriter::open(&path, &clock()).unwrap();
        update_machine_label(&mut writer, &machine, now).unwrap();
        for batch in rows.chunks(size) {
            import_batch(&mut writer, &machine, batch.to_vec(), now).unwrap();
        }
        path
    });
    let published = bun(&home, "rows.js")
        .args(["publish".as_ref(), home.as_os_str()])
        .arg(AT)
        .args(&stores)
        .status();
    assert!(published.unwrap().success());

    let [whole, parts] = stores.map(|path| {
        let store = Connection::open(&path).unwrap();
        let generations: (i64, i64) = store
            .query_row(
                "SELECT usage_store_generation, machine_fleet_generation FROM served_report_revisions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        store
            .execute_batch(
                "UPDATE served_report_revisions SET usage_store_generation = 0, machine_fleet_generation = 0;
                 UPDATE usage_store_metadata SET value = 0 WHERE key IN ('generation', 'machine_fleet_generation');
                 DELETE FROM usage_store_metadata WHERE key LIKE 'migration.%'",
            )
            .unwrap();
        (generations, contents_of(&path))
    });
    assert_eq!((whole.0, parts.0), ((2, 2), (15, 15)));
    assert!(whole.1.rows["served_report_rows"].len() == rows.len());
    assert_eq!(whole.1, parts.1);
}
