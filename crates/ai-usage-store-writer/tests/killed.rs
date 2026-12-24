//! A process that is killed between its writes and its commit.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::io::{BufRead as _, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreSnapshot;
use ai_usage_store_writer::StoreWriter;
use rusqlite::Connection;
use tempfile::TempDir;

/// Tells this test program to be the process that is killed.
const STORE: &str = "STORE_WRITER_TEST_KILLED";
const WRITTEN: &str = "written, and not committed";
const ROWS: usize = 2000;

/// The clock of this process. An old store is migrated with it.
fn clock() -> Clock {
    Clock::from_environment().unwrap()
}

fn insert(connection: &Connection, rows: usize) -> Result<(), rusqlite::Error> {
    let mut insert = connection.prepare(
        "INSERT INTO provider_quota_source_state (
           provider_key, machine_id, source_key, cursor_key, cursor_json, updated_at
         ) VALUES ('codex', 'machine-one', 'codex-rollout', ?, ?, '2026-07-15T10:00:00.000Z')",
    )?;
    let cursor = format!("\"{}\"", "x".repeat(4000));
    for row in 0..rows {
        insert.execute((row.to_string(), &cursor))?;
    }
    Ok(())
}

fn rows_in(store: &Path) -> usize {
    StoreSnapshot::open(store)
        .unwrap()
        .read("count", |connection| {
            Ok(connection
                .prepare("SELECT cursor_key FROM provider_quota_source_state")?
                .query_map([], |_| Ok(()))?
                .count())
        })
        .unwrap()
}

/// Does its work only in the process that [`a_transaction_that_was_killed_left_nothing`] starts.
#[test]
fn killed_process() {
    let Some(store) = std::env::var_os(STORE) else {
        return;
    };
    let mut writer = StoreWriter::open(Path::new(&store), &clock()).unwrap();
    writer
        .transaction("killed", |transaction| {
            // So little memory that most of the pages reach the log before the commit.
            transaction.pragma_update(None, "cache_size", 10)?;
            insert(transaction, ROWS)?;
            println!("\n{WRITTEN}");
            loop {
                std::thread::park();
            }
            #[expect(unreachable_code, reason = "the process is killed while it waits")]
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_transaction_that_was_killed_left_nothing() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    let mut killed = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "killed_process", "--nocapture"])
        .env(STORE, &store)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let is_written = BufReader::new(killed.stdout.take().unwrap())
        .lines()
        .any(|line| line.unwrap() == WRITTEN);
    assert!(is_written);
    let log = PathBuf::from(format!("{}-wal", store.display()));
    assert!(
        log.metadata().unwrap().len() > 1_000_000,
        "the log holds pages that were not committed"
    );
    killed.kill().unwrap();
    killed.wait().unwrap();

    // Both to a reader, which repairs nothing, and to the next writer.
    assert_eq!(rows_in(&store), 0);
    let mut writer = StoreWriter::open(&store, &clock()).unwrap();
    assert_eq!(rows_in(&store), 0);
    writer
        .transaction("again", |transaction| Ok(insert(transaction, 3)?))
        .unwrap();
    assert_eq!(rows_in(&store), 3);
    let check: String = Connection::open(&store)
        .unwrap()
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap();
    assert_eq!(check, "ok");
}
