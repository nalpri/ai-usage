//! A process that is killed at any moment while it stores what the collectors read.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

mod rows_steps;

use std::io::{BufRead as _, BufReader, Read as _};
use std::ops::ControlFlow;
use std::os::unix::process::ExitStatusExt as _;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_collection;
use ai_usage_store_writer::rows::relabel::update_machine_label;
use ai_usage_store_writer::rows::retire::retire_sessions;
use rows_steps::{clock, collected};
use rusqlite::{Connection, ErrorCode};
use serde_json::json;
use tempfile::TempDir;

/// Tells this test program to be the process that is killed.
const STORE: &str = "STORE_WRITER_TEST_ROWS_KILLED";
/// Makes that process stop in the middle of its first collection.
const HOLDS: &str = "STORE_WRITER_TEST_ROWS_HOLDS";
const SESSIONS: i64 = 120;
const ROWS_IN_A_BATCH: usize = 20;
const KILLS: u32 = 60;
const SIGKILL: i32 = 9;
/// How long one process may take to reach the operation that it is killed in.
const PATIENCE: Duration = Duration::from_secs(60);
/// What the process says before each of its operations, with the pass that is stored by then.
const OPERATIONS: [&str; 3] = ["import after", "relabel after", "retire after"];
const HOLDING: &str = "holding after";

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

/// Stores a pass in batches. `before` is told how many of them were written.
fn import(writer: &mut StoreWriter, pass: i64, label: i64, before: impl Fn(usize)) {
    let rows = rows(pass);
    let batches = rows.chunks(ROWS_IN_A_BATCH).enumerate().map(|(written, batch)| {
        before(written);
        ControlFlow::<(), _>::Continue(batch.to_vec())
    });
    let stored = import_collection(writer, &machine(label), batches, clock().now()).unwrap();
    assert!(stored.is_continue());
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
    let (savings, saved, least, most): (i64, i64, i64, i64) = store
        .query_row(
            "SELECT count(*), count(json_extract(payload_json, '$.rtkSavedTokens')),
               COALESCE(min(json_extract(payload_json, '$.rtkSavedTokens')), 0),
               COALESCE(max(json_extract(payload_json, '$.rtkSavedTokens')), 0)
             FROM usage_row_enrichments",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    let is_empty = pass == 0;
    let sessions = if is_empty { 0 } else { SESSIONS };
    assert_eq!((rows, savings, saved), (sessions, sessions, sessions));
    assert_eq!((passes, labels, statuses), if is_empty { (0, 0, 0) } else { (1, 1, 1) });
    assert_eq!((least, most), (pass, pass));
    pass
}

/// Does its work only in the process that [`Storing`] starts.
#[test]
fn killed_process() {
    let Some(store) = std::env::var_os(STORE) else {
        return;
    };
    let store = Path::new(&store);
    let mut pass = pass_of(store);
    let mut writer = StoreWriter::open(store, &clock()).unwrap();
    let sessions = sessions();
    let holds = std::env::var_os(HOLDS).is_some();
    loop {
        pass += 1;
        let now = clock().now();
        println!("\n{} {}", OPERATIONS[0], pass - 1);
        import(&mut writer, pass, pass - 1, |written| {
            if holds && written == 3 {
                println!("\n{HOLDING} {}", pass - 1);
                std::thread::sleep(PATIENCE);
            }
        });
        println!("\n{} {pass}", OPERATIONS[1]);
        update_machine_label(&mut writer, &machine(pass), now).unwrap();
        println!("\n{} {pass}", OPERATIONS[2]);
        retire_sessions(&mut writer, &machine(pass), "codex", &sessions, now).unwrap();
    }
}

/// How long each operation takes here.
fn times_of(store: &Path) -> [Duration; 3] {
    let mut writer = StoreWriter::open(store, &clock()).unwrap();
    // The process changes rows that are there already.
    import(&mut writer, 1, 0, |_| {});
    let begun = Instant::now();
    import(&mut writer, 2, 0, |_| {});
    let imported = begun.elapsed();
    update_machine_label(&mut writer, &machine(1), clock().now()).unwrap();
    let relabelled = begun.elapsed();
    retire_sessions(&mut writer, &machine(1), "codex", &sessions(), clock().now()).unwrap();
    [imported, relabelled - imported, begun.elapsed() - relabelled]
}

/// The process that stores, until it is killed.
struct Storing {
    process: Child,
    /// What it says. It is read until the end, since the process stops by itself when nobody does.
    said: Receiver<String>,
    until: Instant,
}

impl Drop for Storing {
    fn drop(&mut self) {
        // For a test that failed. Otherwise the process was killed before.
        let _is_killed = self.process.kill();
        let _status = self.process.wait();
    }
}

impl Storing {
    fn start(store: &Path) -> Self {
        Self::run(Command::new(std::env::current_exe().unwrap()).env(STORE, store))
    }

    fn start_and_hold(store: &Path) -> Self {
        let mut process = Command::new(std::env::current_exe().unwrap());
        Self::run(process.env(STORE, store).env(HOLDS, "1"))
    }

    fn run(command: &mut Command) -> Self {
        let mut process = command
            .args(["--exact", "killed_process", "--nocapture"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let (say, said) = channel();
        let lines = BufReader::new(process.stdout.take().unwrap()).lines();
        std::thread::spawn(move || lines.map_while(Result::ok).try_for_each(|line| say.send(line)));
        Self {
            process,
            said,
            until: Instant::now() + PATIENCE,
        }
    }

    /// The kill has to be what ends the process: one that failed before stored nothing at that moment.
    fn kill(mut self) {
        self.process.kill().unwrap();
        if self.process.wait().unwrap().signal() != Some(SIGKILL) {
            self.fail("ended before it was killed");
        }
    }

    /// Fails with what the process said of its own failure.
    fn fail(&mut self, what: &str) -> ! {
        self.process.kill().unwrap();
        let status = self.process.wait().unwrap();
        let mut message = String::new();
        self.process
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut message)
            .unwrap();
        panic!("the process {what} ({status}): {message}");
    }

    /// Waits until the process comes to an operation, and tells which pass is stored by then.
    fn comes_to(&mut self, operation: &str) -> i64 {
        loop {
            let Ok(line) = self.said.recv_timeout(self.until - Instant::now()) else {
                self.fail(&format!("never came to \"{operation}\""));
            };
            if let Some(stored) = line.strip_prefix(operation) {
                return stored.trim().parse().unwrap();
            }
        }
    }

    /// Waits until the process has begun to write, and tells since when.
    fn begins_to_write(&mut self, store: &Path) -> Instant {
        let probe = Connection::open(store).unwrap();
        probe.busy_timeout(Duration::ZERO).unwrap();
        while Instant::now() < self.until && self.process.try_wait().unwrap().is_none() {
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
        self.fail("never wrote")
    }
}

#[test]
fn a_kill_between_two_batches_leaves_nothing_of_the_collection() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    let mut writer = StoreWriter::open(&store, &clock()).unwrap();
    import(&mut writer, 1, 1, |_| {});
    drop(writer);
    let mut storing = Storing::start_and_hold(&store);
    assert_eq!(storing.comes_to(HOLDING), 1);
    storing.kill();
    assert_eq!(pass_of(&store), 1);
}

#[test]
fn a_kill_leaves_a_whole_collection_or_none() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    drop(StoreWriter::open(&store, &clock()).unwrap());
    let times = times_of(&directory.path().join("timed.sqlite"));
    let mut last = 0;
    for kill in 0..KILLS {
        let mut storing = Storing::start(&store);
        let operation = kill as usize % OPERATIONS.len();
        let stored = storing.comes_to(OPERATIONS[operation]);
        let begun = storing.begins_to_write(&store);
        // Each at another moment, from its first row until after its commit: it had begun before it wrote.
        let written = times[operation] * (kill / 3) / (KILLS / 3);
        std::thread::sleep(written.saturating_sub(begun.elapsed()));
        storing.kill();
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
