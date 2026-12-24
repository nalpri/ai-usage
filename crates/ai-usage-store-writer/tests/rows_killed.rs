//! A process that is killed at any moment while it stores what the collectors read.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

mod rows_steps;

use std::io::{BufRead as _, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_batch;
use ai_usage_store_writer::rows::relabel::update_machine_label;
use ai_usage_store_writer::rows::retire::retire_sessions;
use jiff::Timestamp;
use rows_steps::{clock, collected};
use rusqlite::Connection;
use serde_json::json;
use tempfile::TempDir;

/// Tells this test program to be the process that is killed.
const STORE: &str = "STORE_WRITER_TEST_ROWS_KILLED";
const SESSIONS: i64 = 120;
const KILLS: u64 = 40;

fn rows(pass: i64) -> Vec<UsageRow> {
    (0..SESSIONS)
        .map(|session| {
            collected(&json!({
                "calls": pass, "costActual": null, "costApprox": 0.5, "costKnown": true, "date": null,
                "durationMs": null, "endDate": null, "harness": "Codex", "linesAdded": null, "linesDeleted": null,
                "model": "gpt-5", "name": "x".repeat(2000), "project": "", "provider": "OpenAI",
                "rtkCommandCount": 1, "rtkInputTokens": 1, "rtkOutputTokens": 0, "rtkSavedTokens": pass,
                "source": { "harnessKey": "codex", "sourceSessionId": session.to_string() },
                "tokCr": 0, "tokCw": 0, "tokIn": 1, "tokOut": 0, "tools": 0, "turns": 1,
            }))
        })
        .collect()
}

fn machine(pass: i64) -> RowMachine {
    RowMachine {
        id: "desk".to_owned(),
        label: format!("Desk {pass}"),
    }
}

/// Which pass the store is at, when every row and all savings are of the same one, and have one name and one status.
fn pass_of(store: &Path) -> i64 {
    let store = Connection::open(store).unwrap();
    let (rows, passes, labels, statuses, pass): (i64, i64, i64, i64, i64) = store
        .query_row(
            "SELECT count(*), count(DISTINCT json_extract(row_json, '$.calls')),
               count(DISTINCT machine_label || json_extract(row_json, '$.source.machineLabel')), count(DISTINCT status),
               COALESCE(max(json_extract(row_json, '$.calls')), 0)
             FROM usage_rows",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .unwrap();
    let (savings, saved): (i64, i64) = store
        .query_row(
            "SELECT count(*), COALESCE(min(json_extract(payload_json, '$.rtkSavedTokens')), 0) FROM usage_row_enrichments",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let is_empty = pass == 0;
    assert_eq!((rows, savings), if is_empty { (0, 0) } else { (SESSIONS, SESSIONS) });
    assert_eq!((passes, labels, statuses), if is_empty { (0, 0, 0) } else { (1, 1, 1) });
    assert_eq!(saved, pass);
    pass
}

/// Does its work only in the process that [`a_kill_leaves_a_whole_batch_or_none`] starts.
#[test]
fn killed_process() {
    let Some(store) = std::env::var_os(STORE) else {
        return;
    };
    let store = Path::new(&store);
    let first = pass_of(store) + 1;
    let mut writer = StoreWriter::open(store, &clock()).unwrap();
    let sessions: Vec<String> = (0..SESSIONS).map(|session| session.to_string()).collect();
    for pass in first.. {
        let now = Timestamp::now();
        import_batch(&mut writer, &machine(pass - 1), rows(pass), now).unwrap();
        println!("\nstored {pass}");
        update_machine_label(&mut writer, &machine(pass), now).unwrap();
        retire_sessions(&mut writer, &machine(pass), "codex", &sessions, now).unwrap();
    }
}

#[test]
fn a_kill_leaves_a_whole_batch_or_none() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    drop(StoreWriter::open(&store, &clock()).unwrap());
    let mut last = 0;
    for kill in 0..KILLS {
        let mut process = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "killed_process", "--nocapture"])
            .env(STORE, &store)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stored = BufReader::new(process.stdout.take().unwrap())
            .lines()
            .find_map(|line| line.unwrap().strip_prefix("stored ")?.parse::<i64>().ok())
            .unwrap();
        // The moments are spread over a pass and more.
        std::thread::sleep(Duration::from_micros(kill * 2_300));
        process.kill().unwrap();
        process.wait().unwrap();
        let pass = pass_of(&store);
        assert!(pass >= stored && stored > last, "{pass} after {stored} was stored");
        last = pass;
    }
    let check: String = Connection::open(&store)
        .unwrap()
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap();
    assert_eq!(check, "ok");
}
