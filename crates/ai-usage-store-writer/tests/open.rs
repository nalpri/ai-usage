//! Opening a store to change it: what a new one holds, and how a store that cannot be opened is told.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::fs::{self, Permissions};
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreErrorReason, StoreFailure, StoreSnapshot};
use ai_usage_store_writer::StoreWriter;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, ErrorCode};
use serde_json::{Value, json};
use tempfile::TempDir;

/// The clock of this process. An old store is migrated with it.
fn clock() -> Clock {
    Clock::from_environment().unwrap()
}

fn store_in(directory: &TempDir) -> PathBuf {
    directory.path().join("made/for/this/usage-store.sqlite")
}

fn mode_of(path: &Path) -> u32 {
    fs::symlink_metadata(path).unwrap().mode() & 0o7777
}

fn change(path: &Path, sql: &str) {
    Connection::open(path).unwrap().execute_batch(sql).unwrap();
}

fn reason_of(path: &Path) -> StoreErrorReason {
    StoreWriter::open(path, &clock()).unwrap_err().reason()
}

/// The objects of a store in the order they were made, its version and its metadata, as `golden/make.js` writes them.
fn contents_of(path: &Path) -> Value {
    let connection = Connection::open(path).unwrap();
    let rows = |sql: &str, columns: &[&str]| -> Vec<Value> {
        connection
            .prepare(sql)
            .unwrap()
            .query_map([], |row| {
                let mut object = serde_json::Map::new();
                for (index, column) in columns.iter().enumerate() {
                    let value = match row.get_ref(index)? {
                        ValueRef::Null => Value::Null,
                        ValueRef::Integer(integer) => integer.into(),
                        other @ (ValueRef::Real(_) | ValueRef::Text(_) | ValueRef::Blob(_)) => other.as_str()?.into(),
                    };
                    object.insert((*column).to_owned(), value);
                }
                Ok(Value::Object(object))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    let version: i64 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    json!({
        "userVersion": version,
        "schema": rows(
            "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY rowid",
            &["type", "name", "table", "sql"],
        ),
        "metadata": rows("SELECT key, value FROM usage_store_metadata ORDER BY rowid", &["key", "value"]),
    })
}

#[test]
fn a_new_store_is_the_one_the_typescript_application_makes() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    drop(StoreWriter::open(&path, &clock()).unwrap());

    let golden: Value = serde_json::from_str(include_str!("golden/fresh-store.json")).unwrap();
    let made = contents_of(&path);
    let statements = |store: &Value| store["schema"].as_array().unwrap().clone();
    for (made, expected) in statements(&made).iter().zip(&statements(&golden)) {
        assert_eq!(made, expected);
    }
    assert_eq!(made, golden);
    assert!(StoreSnapshot::open(&path).is_ok());
}

#[test]
fn a_new_store_is_private_to_its_owner() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    let writer = StoreWriter::open(&path, &clock()).unwrap();
    for made in ["made", "made/for", "made/for/this"] {
        assert_eq!(mode_of(&directory.path().join(made)), 0o700, "{made}");
    }
    for suffix in ["", "-wal", "-shm"] {
        assert_eq!(mode_of(&PathBuf::from(format!("{}{suffix}", path.display()))), 0o600);
    }
    drop(writer);
}

#[test]
fn a_writer_locks_at_once_and_syncs_its_checkpoints() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    let mut writer = StoreWriter::open(&path, &clock()).unwrap();
    let other = Connection::open(&path).unwrap();
    other.busy_timeout(Duration::ZERO).unwrap();
    let synchronous: i64 = writer
        .transaction("test", |transaction| {
            // Nothing is written yet.
            let refused = other.execute_batch("BEGIN IMMEDIATE").unwrap_err();
            assert_eq!(refused.sqlite_error_code(), Some(ErrorCode::DatabaseBusy));
            Ok(transaction.query_row("PRAGMA synchronous", [], |row| row.get(0))?)
        })
        .unwrap();
    // NORMAL. With 0, OFF, a power loss may damage the file.
    assert_eq!(synchronous, 1);
}

#[test]
fn a_store_that_lost_its_privacy_gets_it_back() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    drop(StoreWriter::open(&path, &clock()).unwrap());
    fs::set_permissions(&path, Permissions::from_mode(0o644)).unwrap();
    fs::set_permissions(path.parent().unwrap(), Permissions::from_mode(0o755)).unwrap();
    drop(StoreWriter::open(&path, &clock()).unwrap());
    assert_eq!((mode_of(&path), mode_of(path.parent().unwrap())), (0o600, 0o700));
}

#[test]
fn a_link_in_the_place_of_a_store_is_refused() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    drop(StoreWriter::open(&path, &clock()).unwrap());

    let link = path.with_file_name("link.sqlite");
    symlink(&path, &link).unwrap();
    assert_eq!(reason_of(&link), StoreErrorReason::StorageFailure);

    let second_name = path.with_file_name("second-name.sqlite");
    fs::hard_link(&path, &second_name).unwrap();
    assert_eq!(reason_of(&second_name), StoreErrorReason::StorageFailure);

    let linked_directory = directory.path().join("linked");
    symlink(path.parent().unwrap(), &linked_directory).unwrap();
    assert_eq!(
        reason_of(&linked_directory.join("usage-store.sqlite")),
        StoreErrorReason::StorageFailure
    );
}

#[test]
fn a_store_of_this_version_opens_while_another_writer_writes() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    let mut first = StoreWriter::open(&path, &clock()).unwrap();
    first
        .transaction("write", |_| {
            let started = Instant::now();
            assert!(StoreWriter::open(&path, &clock()).is_ok());
            assert!(started.elapsed() < Duration::from_secs(2));
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_newer_store_is_refused_and_an_older_one_migrated() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    drop(StoreWriter::open(&path, &clock()).unwrap());
    change(&path, "PRAGMA user_version = 6");
    assert_eq!(reason_of(&path), StoreErrorReason::SchemaTooNew);

    for older in [
        "PRAGMA user_version = 4",
        "DROP TABLE session_launch_edges",
        "DROP INDEX idx_provider_quota_range_all",
        "ALTER TABLE provider_quota_observations DROP COLUMN reset_credits_json",
        "UPDATE usage_store_metadata SET value = 0 WHERE key = 'migration.machine-fleet-order-v1'",
        "DELETE FROM usage_store_metadata WHERE key = 'machine_fleet_generation'",
        "CREATE UNIQUE INDEX idx_review_attempts_live_identity ON review_attempts(idempotency_key)",
        "DROP TABLE work_fact_run_state; CREATE TABLE work_fact_run_state (
           source_id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, ran_at TEXT NOT NULL, observed INTEGER NOT NULL,
           failed INTEGER NOT NULL, disabled INTEGER NOT NULL, message TEXT, outcome_code TEXT
         ) WITHOUT ROWID",
    ] {
        let directory = TempDir::new().unwrap();
        let path = store_in(&directory);
        drop(StoreWriter::open(&path, &clock()).unwrap());
        change(&path, older);
        drop(StoreWriter::open(&path, &clock()).unwrap());
        // The version, every object and every marker are there again, so another start has nothing to change.
        let migrated = contents_of(&path);
        drop(StoreWriter::open(&path, &clock()).unwrap());
        assert_eq!(contents_of(&path), migrated, "{older}");
    }
}

/// The version is read before anything else: what a later one keeps in a table is for that one to know.
#[test]
fn a_store_whose_metadata_has_another_shape_is_refused_as_it_is() {
    for (version, reason) in [
        (6, StoreErrorReason::SchemaTooNew),
        (5, StoreErrorReason::MigrationFailure),
    ] {
        let directory = TempDir::new().unwrap();
        let path = store_in(&directory);
        StoreWriter::open(&path, &clock()).unwrap().quiesce().unwrap();
        change(
            &path,
            &format!(
                "DROP TABLE usage_store_metadata; CREATE TABLE usage_store_metadata (name TEXT PRIMARY KEY);
                 INSERT INTO usage_store_metadata VALUES ('kept'); PRAGMA user_version = {version}"
            ),
        );
        let shape = |path: &Path| -> (i64, i64, String) {
            let query =
                "SELECT user_version, (SELECT count(*) FROM sqlite_schema), (SELECT name FROM usage_store_metadata)
                 FROM pragma_user_version";
            let read = |row: &rusqlite::Row<'_>| Ok((row.get(0)?, row.get(1)?, row.get(2)?));
            Connection::open(path).unwrap().query_row(query, [], read).unwrap()
        };
        let before = shape(&path);
        assert_eq!(reason_of(&path), reason);
        assert_eq!(shape(&path), before, "{version}");
    }
}

#[test]
fn what_is_no_database_is_told() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, "not a SQLite database").unwrap();
    assert_eq!(reason_of(&path), StoreErrorReason::StorageFailure);
}

#[test]
fn a_failed_transaction_leaves_nothing_and_the_writer_usable() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    let mut writer = StoreWriter::open(&path, &clock()).unwrap();
    let advance = "UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'";
    let error = writer
        .transaction("advance", |transaction| {
            transaction.execute(advance, [])?;
            Err::<(), _>(StoreFailure::stated(StoreErrorReason::InvalidInput, "refused"))
        })
        .unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::InvalidInput);
    assert_eq!(error.to_string(), format!("advance {}: refused", path.display()));

    writer
        .transaction("advance", |transaction| Ok(transaction.execute(advance, [])?))
        .unwrap();
    assert_eq!(
        contents_of(&path)["metadata"][0],
        json!({ "key": "generation", "value": 1 })
    );
}

/// SQLite can undo a transaction by itself, as when the disk is full. What failed is told then, and not that there is no
/// transaction to undo any more.
#[test]
fn a_transaction_that_sqlite_undid_tells_why_and_leaves_the_writer_usable() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    let mut writer = StoreWriter::open(&path, &clock()).unwrap();
    change(
        &path,
        "CREATE TRIGGER refused BEFORE INSERT ON usage_store_metadata WHEN NEW.key = 'second'
         BEGIN SELECT RAISE(ROLLBACK, 'the store refused the second one'); END",
    );
    let insert = "INSERT INTO usage_store_metadata VALUES (?, 1)";
    let mut write = |names: &[&str]| {
        writer.transaction("write", |transaction| {
            for name in names {
                transaction.execute(insert, [name])?;
            }
            Ok(())
        })
    };
    let error = write(&["first", "second"]).unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::StorageFailure);
    assert!(
        error.to_string().contains("the store refused the second one"),
        "{error}"
    );
    write(&["third"]).unwrap();
    let names = contents_of(&path)["metadata"].as_array().unwrap().clone();
    let names = names.iter().map(|row| row["key"].as_str().unwrap());
    let written: Vec<_> = names
        .filter(|name| ["first", "second", "third"].contains(name))
        .collect();
    assert_eq!(written, ["third"]);
}

#[test]
fn a_quiesced_store_is_one_file() {
    let directory = TempDir::new().unwrap();
    let path = store_in(&directory);
    StoreWriter::open(&path, &clock()).unwrap().quiesce().unwrap();
    let files: Vec<_> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(files, ["usage-store.sqlite"]);
    let mode: String = Connection::open(&path)
        .unwrap()
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    assert_eq!(mode, "delete");
}
