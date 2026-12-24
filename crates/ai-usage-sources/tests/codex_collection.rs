//! How a collection of Codex goes: what it reads again, what it keeps for the next time, and what it says when something
//! is in its way. `codex_sessions.rs` holds what it makes of the histories.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_sources::codex_sessions::{Budget, CodexCollection, CodexPlaces, collect};
use ai_usage_sources::input::HistoryFault;
use rusqlite::Connection;
use serde_json::json;
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const NOW: Instant = Instant::from_ms(1_790_000_000_000).unwrap();

struct Home {
    directory: TempDir,
    places: CodexPlaces,
}

impl Home {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let places = CodexPlaces::below(directory.path());
        fs::create_dir_all(&places.sessions).unwrap();
        Self { directory, places }
    }

    fn path(&self, id: &str) -> PathBuf {
        self.places.sessions.join(format!("rollout-{id}.jsonl"))
    }

    /// Always with the same date, so that only the caller says when a file changed.
    fn write(&self, id: &str, model: &str) -> PathBuf {
        let path = self.path(id);
        fs::write(&path, history(id, model)).unwrap();
        set_modified(&path, 1_780_000_000);
        path
    }

    fn collect(&self) -> CodexCollection {
        self.collect_within(&Budget::default())
    }

    fn collect_within(&self, budget: &Budget) -> CodexCollection {
        collect(&self.places, budget, NOW, &CancellationToken::new()).unwrap()
    }

    fn cached(&self) -> BTreeSet<PathBuf> {
        let cache = Connection::open(&self.places.cache).unwrap();
        let mut statement = cache.prepare("SELECT path FROM readings").unwrap();
        let paths = statement.query_map((), |row| row.get::<_, String>(0)).unwrap();
        paths.map(|path| PathBuf::from(path.unwrap())).collect()
    }
}

fn set_modified(path: &Path, seconds: u64) {
    let modified: SystemTime = UNIX_EPOCH + Duration::from_secs(seconds);
    let file = File::options().write(true).open(path).unwrap();
    file.set_modified(modified).unwrap();
}

fn history(id: &str, model: &str) -> String {
    let at = "2026-05-01T10:00:00.000Z";
    let used = json!({ "input_tokens": 90, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": 100 });
    let info = json!({ "total_token_usage": used, "last_token_usage": used });
    let records = [
        (
            "session_meta",
            json!({ "id": id, "cwd": "/work/alpha", "source": "cli" }),
        ),
        ("event_msg", json!({ "type": "task_started", "turn_id": "t" })),
        ("turn_context", json!({ "turn_id": "t", "model": model })),
        ("event_msg", json!({ "type": "token_count", "info": info })),
        ("event_msg", json!({ "type": "task_complete", "turn_id": "t" })),
    ];
    let lines =
        records.map(|(kind, payload)| format!(r#"{{"timestamp":"{at}","type":"{kind}","payload":{payload}}}"#) + "\n");
    lines.concat()
}

fn models(collection: CodexCollection) -> Vec<String> {
    collection.flatten().map(|row| row.model).collect()
}

fn operations(collection: &CodexCollection) -> Vec<&'static str> {
    collection.warnings.iter().map(|warning| warning.operation).collect()
}

#[test]
fn a_file_is_read_again_only_when_it_changed() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    assert_eq!(models(home.collect()), ["gpt-5.5"]);
    // Nothing tells that this one changed: neither its size nor its date.
    let path = home.write("a", "gpt-5.2");
    assert_eq!(models(home.collect()), ["gpt-5.5"]);
    set_modified(&path, 1_780_000_001);
    assert_eq!(models(home.collect()), ["gpt-5.2"]);
    home.write("a", "gpt-5.6-sol");
    assert_eq!(models(home.collect()), ["gpt-5.6-sol"]);
}

#[test]
fn a_file_that_grows_is_read_whole() {
    let home = Home::new();
    let path = home.write("a", "gpt-5.5");
    let text = fs::read_to_string(&path).unwrap();
    let before_the_end = text.trim_end().rsplit_once('\n').unwrap().0;
    // The last record is written in part only.
    fs::write(&path, format!("{before_the_end}\n{{\"timestamp\":\"2026-05-01T10:00")).unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!((rows[0].tok_in, rows[0].partial), (90, Some(true)));
    fs::write(&path, &text).unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!((rows[0].tok_in, rows[0].partial), (90, Some(false)));
}

#[test]
fn a_session_keeps_its_row_when_codex_compresses_and_archives_its_file() {
    let home = Home::new();
    let plain = home.write("a", "gpt-5.5");
    let expected: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!(expected.len(), 1);
    let compressed = zstd::encode_all(fs::read(&plain).unwrap().as_slice(), 3).unwrap();

    // Both are there for a moment, and the archive is not whole yet.
    let archive = home.places.sessions.join("rollout-a.jsonl.zst");
    fs::write(&archive, &compressed[..20]).unwrap();
    let both = home.collect();
    assert_eq!(operations(&both), Vec::<&str>::new());
    assert_eq!(both.flatten().collect::<Vec<_>>(), expected);

    fs::remove_file(&plain).unwrap();
    fs::write(&archive, &compressed).unwrap();
    assert_eq!(home.collect().flatten().collect::<Vec<_>>(), expected);

    fs::create_dir(&home.places.archived_sessions).unwrap();
    let archived = home.places.archived_sessions.join("rollout-a.jsonl.zst");
    fs::rename(&archive, &archived).unwrap();
    assert_eq!(home.collect().flatten().collect::<Vec<_>>(), expected);
    assert_eq!(home.cached(), BTreeSet::from([archived]));
}

#[test]
fn a_file_that_may_come_back_stays_in_the_cache() {
    let home = Home::new();
    let first = home.write("a", "gpt-5.5");
    let second = home.write("b", "gpt-5.5");
    set_modified(&second, 1_780_000_005);
    fs::create_dir(&home.places.archived_sessions).unwrap();
    let archived = home.places.archived_sessions.join("rollout-c.jsonl");
    fs::write(&archived, history("c", "gpt-5.5")).unwrap();
    assert_eq!(home.collect().flatten().count(), 3);
    let all = BTreeSet::from([first.clone(), second.clone(), archived.clone()]);
    assert_eq!(home.cached(), all);

    // The archived ones cannot be listed, so this one may still be there.
    let aside = home.directory.path().join("aside");
    fs::rename(&home.places.archived_sessions, &aside).unwrap();
    symlink(&aside, &home.places.archived_sessions).unwrap();
    let collection = home.collect();
    assert_eq!(operations(&collection), ["unlistedHistoryDirectory"]);
    assert_eq!(collection.flatten().count(), 2);
    assert_eq!(home.cached(), all);
    fs::remove_file(&home.places.archived_sessions).unwrap();

    // Too many files: the ones that are left out are still there.
    let one = Budget {
        files: 1,
        ..Budget::default()
    };
    let collection = home.collect_within(&one);
    assert_eq!(operations(&collection), ["historyFileBudget"]);
    assert_eq!(collection.flatten().count(), 1);
    assert_eq!(home.cached(), all);

    fs::remove_file(&first).unwrap();
    assert_eq!(home.collect().flatten().count(), 1);
    assert_eq!(home.cached(), BTreeSet::from([second]));
}

#[test]
fn a_cache_that_cannot_be_used_costs_time_and_nothing_else() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let expected: Vec<UsageRow> = home.collect().flatten().collect();
    let cache = &home.places.cache;
    let mode = fs::metadata(cache).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);

    let connection = Connection::open(cache).unwrap();
    let refusal = "CREATE TRIGGER full BEFORE INSERT ON readings BEGIN SELECT RAISE(ABORT, 'full'); END; \
                   UPDATE readings SET reading = '{}'";
    connection.execute_batch(refusal).unwrap();
    drop(connection);
    let collection = home.collect();
    assert_eq!(operations(&collection), ["collectionCache.unwritable"]);
    assert_eq!(collection.flatten().collect::<Vec<_>>(), expected);

    fs::write(cache, "no database").unwrap();
    let collection = home.collect();
    assert_eq!(operations(&collection), ["collectionCache.unreadable"]);
    assert_eq!(collection.flatten().collect::<Vec<_>>(), expected);
    assert_eq!(fs::read(cache).unwrap(), b"no database");

    // Whatever it leads to is not written to.
    let elsewhere = home.directory.path().join("elsewhere");
    fs::rename(cache, &elsewhere).unwrap();
    symlink(&elsewhere, cache).unwrap();
    assert_eq!(operations(&home.collect()), ["collectionCache.unreadable"]);
    assert_eq!(fs::read(&elsewhere).unwrap(), b"no database");
}

#[test]
fn a_cache_of_another_version_is_made_again() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    home.collect();
    let connection = Connection::open(&home.places.cache).unwrap();
    connection.pragma_update(None, "user_version", 0).unwrap();
    drop(connection);
    home.write("a", "gpt-5.2");
    let collection = home.collect();
    assert_eq!(operations(&collection), Vec::<&str>::new());
    assert_eq!(models(collection), ["gpt-5.2"]);
}

#[test]
fn a_collection_that_was_cancelled_goes_on_where_it_stopped() {
    const SESSIONS: usize = 1500;
    let home = Home::new();
    let write_all = |model| {
        for index in 0..SESSIONS {
            home.write(&format!("{index:04}"), model);
        }
    };
    write_all("gpt-5.5");
    // It has to be cancelled between the first file and the last one, and nobody knows how long that takes here.
    let mut wait = Duration::from_millis(1);
    let read = loop {
        let cancellation = CancellationToken::new();
        let stopped = std::thread::scope(|scope| {
            let collection = scope.spawn(|| collect(&home.places, &Budget::default(), NOW, &cancellation));
            std::thread::sleep(wait);
            cancellation.cancel();
            collection.join().unwrap()
        });
        match stopped {
            Ok(_) => {
                fs::remove_file(&home.places.cache).unwrap();
                wait /= 2;
            }
            Err(failure) => {
                assert!(matches!(failure.fault, HistoryFault::Cancelled));
                match home.cached().len() {
                    0 => wait += wait / 2,
                    count => break count,
                }
            }
        }
    };
    assert!(read < SESSIONS);
    // The files that were read are the ones for which this is not seen.
    write_all("gpt-5.2");
    let models = models(home.collect());
    assert_eq!(models.len(), SESSIONS);
    assert_eq!(models.iter().filter(|model| *model == "gpt-5.5").count(), read);
}

#[test]
fn nothing_is_written_where_codex_was_never_used() {
    let directory = TempDir::new().unwrap();
    let places = CodexPlaces::below(directory.path());
    assert!(!places.exists());
    let collection = collect(&places, &Budget::default(), NOW, &CancellationToken::new()).unwrap();
    assert!(collection.warnings.is_empty());
    assert_eq!(collection.count(), 0);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
}

#[test]
fn a_directory_that_cannot_be_listed_is_no_empty_one() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let aside = home.directory.path().join("aside");
    fs::rename(&home.places.sessions, &aside).unwrap();
    symlink(&aside, &home.places.sessions).unwrap();
    let failure = collect(&home.places, &Budget::default(), NOW, &CancellationToken::new())
        .err()
        .unwrap();
    assert_eq!(failure.path, home.places.sessions);
    assert!(matches!(failure.fault, HistoryFault::NotADirectory));
}

#[test]
fn the_rows_come_in_batches() {
    let home = Home::new();
    for index in 0..1001 {
        home.write(&format!("{index:04}"), "gpt-5.5");
    }
    let sizes: Vec<usize> = home.collect().map(|rows| rows.len()).collect();
    assert_eq!(sizes, [500, 500, 1]);
}

#[test]
fn the_database_of_codex_is_read_while_codex_writes_to_it() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let codex = Connection::open(&home.places.databases[0]).unwrap();
    let schema = "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
        CREATE TABLE threads (id, cwd, first_user_message, source, thread_source, model, created_at, updated_at);
        CREATE TABLE thread_spawn_edges (parent_thread_id, child_thread_id);
        INSERT INTO threads (id, first_user_message) VALUES ('a', 'The first request');";
    codex.execute_batch(schema).unwrap();
    // One that is not over is not seen, and nobody waits for it.
    codex
        .execute_batch("BEGIN IMMEDIATE; UPDATE threads SET first_user_message = 'Another'")
        .unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!(rows[0].name, "The first request");
    codex.execute_batch("COMMIT").unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!(rows[0].name, "Another");
}

#[test]
fn a_database_that_is_a_link_is_not_read() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let elsewhere = home.directory.path().join("elsewhere");
    Connection::open(&elsewhere).unwrap();
    symlink(&elsewhere, &home.places.databases[0]).unwrap();
    let collection = home.collect();
    assert_eq!(operations(&collection), ["codex.threadMetadata"]);
    assert_eq!(collection.flatten().count(), 1);
}
