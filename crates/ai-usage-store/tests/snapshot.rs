//! Opening a store to read it: what is accepted, how each refusal is told, and that nothing on the disk changes.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::fs::{self, Permissions};
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ai_usage_store::{StoreErrorReason, StoreFailure, StoreSnapshot};
use rusqlite::Connection;
use tempfile::TempDir;

/// A store as the TypeScript application creates it, at rest.
struct Store {
    directory: TempDir,
}

impl Store {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        fs::set_permissions(directory.path(), Permissions::from_mode(0o700)).unwrap();
        let store = Self { directory };
        let connection = Connection::open(store.path()).unwrap();
        connection.execute_batch("BEGIN").unwrap();
        let golden: serde_json::Value = serde_json::from_str(include_str!(
            "../../ai-usage-store-writer/tests/golden/fresh-store.json"
        ))
        .unwrap();
        for object in golden["schema"].as_array().unwrap() {
            // SQLite makes the indexes of keys itself, and keeps no statement for them.
            if let Some(sql) = object["sql"].as_str() {
                connection.execute_batch(sql).unwrap();
            }
        }
        connection.pragma_update(None, "user_version", 5).unwrap();
        connection
            .execute_batch("INSERT INTO usage_store_metadata VALUES ('generation', 0); COMMIT")
            .unwrap();
        drop(connection);
        fs::set_permissions(store.path(), Permissions::from_mode(0o600)).unwrap();
        store
    }

    fn path(&self) -> PathBuf {
        self.directory.path().join("usage-store.sqlite")
    }

    fn change(&self, sql: &str) -> &Self {
        Connection::open(self.path()).unwrap().execute_batch(sql).unwrap();
        self
    }

    fn in_wal_mode(&self) -> Connection {
        let connection = Connection::open(self.path()).unwrap();
        connection
            .query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))
            .unwrap();
        connection
    }

    /// Opens it, and requires that the attempt left every file as it was.
    fn reason(&self) -> Option<StoreErrorReason> {
        let before = files_of(self.directory.path());
        let reason = StoreSnapshot::open(&self.path()).err().map(|error| error.reason());
        assert_eq!(files_of(self.directory.path()), before);
        reason
    }
}

/// Name, mode, time of the last change and content of every file.
fn files_of(directory: &Path) -> Vec<(PathBuf, u32, i64, i64, Vec<u8>)> {
    let mut files: Vec<_> = fs::read_dir(directory)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let metadata = fs::symlink_metadata(&path).unwrap();
            let bytes = fs::read(&path).unwrap_or_default();
            (path, metadata.mode(), metadata.mtime(), metadata.mtime_nsec(), bytes)
        })
        .collect();
    files.sort();
    files
}

fn generation(snapshot: &StoreSnapshot) -> i64 {
    snapshot
        .read("generation", |connection| {
            Ok(connection.query_row(
                "SELECT value FROM usage_store_metadata WHERE key = 'generation'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap()
}

#[test]
fn a_store_of_this_version_is_read_and_left_as_it_was() {
    let store = Store::new();
    assert_eq!(store.reason(), None);
    assert_eq!(generation(&StoreSnapshot::open(&store.path()).unwrap()), 0);
}

#[test]
fn a_missing_store_is_told_and_not_created() {
    let directory = TempDir::new().unwrap();
    let path = directory.path().join("absent/usage-store.sqlite");
    let error = StoreSnapshot::open(&path).unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::StoreMissing);
    assert_eq!(
        error.to_string(),
        format!("openUsageStoreReader {}: Usage store does not exist", path.display())
    );
    assert!(files_of(directory.path()).is_empty());
}

#[test]
fn another_version_is_refused_and_not_migrated() {
    let older = Store::new();
    older.change("PRAGMA user_version = 4");
    assert_eq!(older.reason(), Some(StoreErrorReason::SchemaTooOld));

    let newer = Store::new();
    newer.change("PRAGMA user_version = 6");
    assert_eq!(newer.reason(), Some(StoreErrorReason::SchemaTooNew));
}

#[test]
fn what_is_no_database_is_corrupt() {
    let store = Store::new();
    fs::write(store.path(), "not a SQLite database").unwrap();
    assert_eq!(store.reason(), Some(StoreErrorReason::Corrupt));
}

#[test]
fn a_schema_that_a_reader_could_misread_is_corrupt() {
    for change in [
        "DROP INDEX idx_served_report_rows_active_time",
        "DROP INDEX idx_provider_quota_range_all",
        "DROP TABLE usage_row_enrichments",
        "DROP INDEX idx_provider_quota_heads_order;
         CREATE INDEX idx_provider_quota_heads_order ON provider_quota_latest_heads(first_observed_at)",
        "ALTER TABLE provider_quota_streams RENAME COLUMN source_key TO source",
        "ALTER TABLE usage_local_machine ADD COLUMN note TEXT",
        "DROP TABLE served_report_support;
         CREATE TABLE served_report_support (
           revision TEXT PRIMARY KEY REFERENCES served_report_revisions(revision) ON DELETE CASCADE,
           support_json BLOB NOT NULL,
           support_bytes INTEGER NOT NULL CHECK (support_bytes >= 0)
         )",
    ] {
        let store = Store::new();
        store.change(change);
        assert_eq!(store.reason(), Some(StoreErrorReason::Corrupt), "{change}");
    }
}

#[test]
fn a_family_that_came_later_may_be_absent() {
    let store = Store::new();
    store.change(
        "DROP TABLE skill_observations; ALTER TABLE provider_quota_observations DROP COLUMN reset_credits_json",
    );
    assert_eq!(store.reason(), None);
}

#[test]
fn a_store_open_to_other_users_is_refused_and_not_repaired() {
    let readable = Store::new();
    fs::set_permissions(readable.path(), Permissions::from_mode(0o644)).unwrap();
    assert_eq!(readable.reason(), Some(StoreErrorReason::Corrupt));

    let listed = Store::new();
    fs::set_permissions(listed.directory.path(), Permissions::from_mode(0o755)).unwrap();
    assert_eq!(listed.reason(), Some(StoreErrorReason::Corrupt));

    let logged = Store::new();
    fs::write(logged.directory.path().join("usage-store.sqlite-wal"), "").unwrap();
    fs::set_permissions(
        logged.directory.path().join("usage-store.sqlite-wal"),
        Permissions::from_mode(0o640),
    )
    .unwrap();
    assert_eq!(logged.reason(), Some(StoreErrorReason::Corrupt));
}

#[test]
fn a_link_to_a_store_is_refused_and_a_link_to_its_directory_is_not() {
    let store = Store::new();
    let elsewhere = TempDir::new().unwrap();
    fs::set_permissions(elsewhere.path(), Permissions::from_mode(0o700)).unwrap();

    let link = elsewhere.path().join("usage-store.sqlite");
    symlink(store.path(), &link).unwrap();
    assert_eq!(
        StoreSnapshot::open(&link).unwrap_err().reason(),
        StoreErrorReason::Corrupt
    );

    let parent = elsewhere.path().join("parent");
    symlink(store.directory.path().parent().unwrap(), &parent).unwrap();
    let through = parent
        .join(store.directory.path().file_name().unwrap())
        .join("usage-store.sqlite");
    assert!(StoreSnapshot::open(&through).is_ok());
}

#[test]
fn a_locked_store_is_busy_after_a_bounded_wait() {
    let store = Store::new();
    let writer = Connection::open(store.path()).unwrap();
    writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let started = Instant::now();
    let error = StoreSnapshot::open(&store.path()).unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::Busy);
    assert!((Duration::from_millis(900)..Duration::from_secs(3)).contains(&started.elapsed()));
}

#[test]
fn every_read_of_a_snapshot_sees_the_state_it_was_opened_on() {
    let store = Store::new();
    let writer = store.in_wal_mode();
    let advance = "UPDATE usage_store_metadata SET value = value + 1";
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    writer.execute(advance, []).unwrap();
    let before = StoreSnapshot::open(&store.path()).unwrap();
    writer.execute_batch("COMMIT").unwrap();

    assert_eq!(generation(&before), 0);
    writer.execute(advance, []).unwrap();
    assert_eq!(generation(&before), 0);
    assert_eq!(generation(&StoreSnapshot::open(&store.path()).unwrap()), 2);
}

#[test]
fn a_snapshot_cannot_write_and_names_the_operation_that_failed() {
    let store = Store::new();
    let snapshot = StoreSnapshot::open(&store.path()).unwrap();
    let refused = snapshot
        .read("changeSomething", |connection| {
            connection.execute("DELETE FROM usage_store_metadata", [])?;
            Ok(())
        })
        .unwrap_err();
    assert_eq!(refused.reason(), StoreErrorReason::StorageFailure);
    assert_eq!(
        refused.to_string(),
        format!(
            "changeSomething {}: attempt to write a readonly database",
            store.path().display()
        )
    );

    let stated = snapshot
        .read("readSomething", |_| {
            Err::<(), _>(StoreFailure::corrupt("The column is unreadable"))
        })
        .unwrap_err();
    assert_eq!(stated.reason(), StoreErrorReason::Corrupt);

    let mistyped = snapshot
        .read("readSomething", |connection| {
            Ok(connection.query_row("SELECT 'text'", [], |row| row.get::<_, i64>(0))?)
        })
        .unwrap_err();
    assert_eq!(mistyped.reason(), StoreErrorReason::Corrupt);
}
