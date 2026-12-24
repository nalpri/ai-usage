//! A process that is killed at any moment while it stores what the collectors read.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

mod rows_steps;

use std::io::{BufRead as _, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_batch;
use ai_usage_store_writer::rows::relabel::update_machine_label;
use ai_usage_store_writer::rows::retire::retire_sessions;
use jiff::Timestamp;
use rows_steps::{clock, collected};
use rusqlite::{Connection, ErrorCode};
use serde_json::json;
use tempfile::TempDir;

/// Tells this test program to be the process that is killed.
const STORE: &str = "STORE_WRITER_TEST_ROWS_KILLED";
const SESSIONS: i64 = 120;
const KILLS: u32 = 60;
/// What the process says before each of its operations, with the pass that is stored by then.
const OPERATIONS: [&str; 3] = ["import after", "relabel after", "retire after"];

fn rows(pass: i64) -> Vec<UsageRow> {
    (0..SESSIONS)
        .map(|session| {
            collected(&json!({
                "calls": pass, "costActual": null, "costApprox": 0.5, "costKnown": true, "date": null,
                "durationMs": null, "endDate": null, "harness": "Codex", "linesAdded": null, "linesDeleted": null,
                "model": "gpt-5", "name": "Fix the parser", "project": "", "provider": "OpenAI",
                "rtkCommandCount": 1, "rtkInputTokens": 1, "rtkOutputTokens": 0, "rtkSavedTokens": pass,
                "source": { "harnessKey": "codex", "sourceSessionId": session.to_string() },
                "tokCr": 0, "tokCw": 0, "tokIn": 1, "tokOut": 0, "tools": 0, "turns": 1,
            }))
        })
        .collect()
}

fn sessions() -> Vec<String> {
    (0..SESSIONS).map(|session| session.to_string()).collect()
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
    let sessions = sessions();
    for pass in first.. {
        let now = Timestamp::now();
        let rows = rows(pass);
        println!("\n{} {}", OPERATIONS[0], pass - 1);
        import_batch(&mut writer, &machine(pass - 1), rows, now).unwrap();
        println!("\n{} {pass}", OPERATIONS[1]);
        update_machine_label(&mut writer, &machine(pass), now).unwrap();
        println!("\n{} {pass}", OPERATIONS[2]);
        retire_sessions(&mut writer, &machine(pass), "codex", &sessions, now).unwrap();
    }
}

/// How long each operation takes here.
fn times_of(store: &Path) -> [Duration; 3] {
    let mut writer = StoreWriter::open(store, &clock()).unwrap();
    let rows = rows(1);
    let begun = Instant::now();
    import_batch(&mut writer, &machine(0), rows, Timestamp::now()).unwrap();
    let imported = begun.elapsed();
    update_machine_label(&mut writer, &machine(1), Timestamp::now()).unwrap();
    let relabelled = begun.elapsed();
    retire_sessions(&mut writer, &machine(1), "codex", &sessions(), Timestamp::now()).unwrap();
    [imported, relabelled - imported, begun.elapsed() - relabelled]
}

/// Waits until the process has begun to write, and tells since when.
fn wait_for_a_write(store: &Path) -> Instant {
    let probe = Connection::open(store).unwrap();
    probe.busy_timeout(Duration::ZERO).unwrap();
    loop {
        let begun = Instant::now();
        match probe.execute_batch("BEGIN IMMEDIATE") {
            Ok(()) => probe.execute_batch("ROLLBACK").unwrap(),
            Err(error) => {
                assert_eq!(error.sqlite_error_code(), Some(ErrorCode::DatabaseBusy));
                return begun;
            }
        }
        // The process needs its turn too.
        std::thread::sleep(Duration::from_micros(200));
    }
}

#[test]
fn a_kill_leaves_a_whole_batch_or_none() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    drop(StoreWriter::open(&store, &clock()).unwrap());
    let times = times_of(&directory.path().join("timed.sqlite"));
    let mut last = 0;
    for kill in 0..KILLS {
        let mut process = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "killed_process", "--nocapture"])
            .env(STORE, &store)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        // Kept until the end: the process stops by itself when nobody reads what it says.
        let mut said = BufReader::new(process.stdout.take().unwrap()).lines();
        let operation = kill as usize % OPERATIONS.len();
        let stored: i64 = said
            .find_map(|line| line.unwrap().strip_prefix(OPERATIONS[operation])?.trim().parse().ok())
            .unwrap();
        let begun = wait_for_a_write(&store);
        // Where in the operation, from its first row to its commit.
        let written = times[operation] * (kill / 3 % 10) / 10;
        std::thread::sleep(written.saturating_sub(begun.elapsed()));
        process.kill().unwrap();
        process.wait().unwrap();
        let pass = pass_of(&store);
        assert!(pass >= stored && stored >= last, "{pass} after {stored} was stored");
        last = pass;
    }
    let check: String = Connection::open(&store)
        .unwrap()
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap();
    assert_eq!(check, "ok");
}
