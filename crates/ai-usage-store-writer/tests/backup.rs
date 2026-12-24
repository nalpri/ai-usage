//! The manual copy of a store, and putting it back.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::fs::{self, Permissions};
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};

use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};
use ai_usage_store_writer::{StoreBackup, StoreWriter, back_up};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tempfile::TempDir;

const STEM: &str = "usage-store-20261205T100000000Z-schema5-manual";

fn fixture_clock() -> Clock {
    Clock::frozen("2026-12-05T10:00:00Z".parse().unwrap())
}

struct Fixture {
    root: TempDir,
}

impl Fixture {
    /// A store with one row of metadata of its own.
    fn new() -> Self {
        let fixture = Self {
            root: TempDir::new().unwrap(),
        };
        StoreWriter::open(&fixture.store(), &fixture_clock())
            .unwrap()
            .transaction("test", |transaction| {
                Ok(transaction.execute("INSERT INTO usage_store_metadata (key, value) VALUES ('kept', 7)", [])?)
            })
            .unwrap();
        fixture
    }

    fn store(&self) -> PathBuf {
        self.root.path().join("store/usage-store.sqlite")
    }

    fn destination(&self) -> PathBuf {
        self.root.path().join("copies")
    }

    fn back_up_into(&self, directory: &Path) -> Result<StoreBackup, StoreError> {
        back_up(&self.store(), directory, &fixture_clock())
    }

    fn private_directory(&self, name: &str, mode: u32) -> PathBuf {
        let directory = self.root.path().join(name);
        fs::create_dir(&directory).unwrap();
        fs::set_permissions(&directory, Permissions::from_mode(mode)).unwrap();
        directory
    }
}

fn mode_of(path: &Path) -> u32 {
    fs::symlink_metadata(path).unwrap().mode() & 0o7777
}

fn entries_of(directory: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

fn value_of(store: &Path, key: &str) -> Option<i64> {
    StoreSnapshot::open(store)
        .unwrap()
        .read("value", |connection| {
            Ok(connection
                .prepare("SELECT value FROM usage_store_metadata WHERE key = ?")?
                .query_map([key], |row| row.get(0))?
                .next()
                .transpose()?)
        })
        .unwrap()
}

#[test]
fn a_copy_is_private_checked_and_described() {
    let fixture = Fixture::new();
    let directory = fixture.root.path().join("made/for/copies");
    let backup = fixture.back_up_into(&directory).unwrap();

    assert_eq!(backup.file, format!("{STEM}.sqlite"));
    assert_eq!(entries_of(&directory), [format!("{STEM}.json"), backup.file.clone()]);
    let copy = directory.join(&backup.file);
    let manifest = directory.join(format!("{STEM}.json"));
    assert_eq!(
        [&directory, &copy, &manifest].map(|path| mode_of(path)),
        [0o700, 0o600, 0o600]
    );

    let bytes = fs::read(&copy).unwrap();
    let text = fs::read_to_string(manifest).unwrap();
    // The spelling of the TypeScript application, member by member.
    assert_eq!(
        text,
        format!(
            "{{\n  \"kind\": \"manual\",\n  \"createdAt\": \"2026-12-05T10:00:00.000Z\",\n  \"sourceSchemaVersion\": 5,\n  \
             \"bytes\": {},\n  \"sha256\": \"{}\"\n}}\n",
            bytes.len(),
            hex::encode(Sha256::digest(&bytes))
        )
    );
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!(backup.manifest));
}

#[test]
fn a_copy_takes_the_place_of_the_store() {
    let fixture = Fixture::new();
    let backup = fixture.back_up_into(&fixture.destination()).unwrap();
    let restored = fixture.root.path().join("restored/usage-store.sqlite");
    fs::create_dir(restored.parent().unwrap()).unwrap();
    fs::copy(fixture.destination().join(backup.file), &restored).unwrap();

    StoreWriter::open(&restored, &fixture_clock())
        .unwrap()
        .transaction("test", |transaction| {
            Ok(transaction.execute("UPDATE usage_store_metadata SET value = 8 WHERE key = 'kept'", [])?)
        })
        .unwrap();
    assert_eq!(value_of(&restored, "kept"), Some(8));
    assert_eq!(value_of(&fixture.store(), "kept"), Some(7));
}

#[test]
fn a_copy_holds_what_was_committed_when_it_was_made() {
    let fixture = Fixture::new();
    let mut writer = StoreWriter::open(&fixture.store(), &fixture_clock()).unwrap();
    let backup = writer
        .transaction("test", |transaction| {
            transaction.execute("INSERT INTO usage_store_metadata (key, value) VALUES ('later', 1)", [])?;
            Ok(fixture.back_up_into(&fixture.destination()).unwrap())
        })
        .unwrap();
    let copy = fixture.destination().join(backup.file);
    assert_eq!((value_of(&copy, "kept"), value_of(&copy, "later")), (Some(7), None));
    assert_eq!(value_of(&fixture.store(), "later"), Some(1));
}

#[test]
fn a_store_of_an_older_version_is_copied_as_it_is() {
    let fixture = Fixture::new();
    Connection::open(fixture.store())
        .unwrap()
        .execute_batch("CREATE TABLE replication_outbox_state (singleton INTEGER); PRAGMA user_version = 4")
        .unwrap();
    let backup = fixture.back_up_into(&fixture.destination()).unwrap();
    assert_eq!(backup.file, "usage-store-20261205T100000000Z-schema4-manual.sqlite");
    assert_eq!(backup.manifest.source_schema_version, 4);
    for store in [fixture.store(), fixture.destination().join(backup.file)] {
        let connection = Connection::open(store).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 4);
        assert!(connection.table_exists(None, "replication_outbox_state").unwrap());
    }
}

#[test]
fn a_destination_may_be_below_a_link_and_not_beyond_a_missing_directory() {
    let fixture = Fixture::new();
    fixture.private_directory("disk", 0o700);
    symlink("disk", fixture.root.path().join("link")).unwrap();
    let backup = fixture.back_up_into(&fixture.root.path().join("link/copies")).unwrap();
    assert!(fixture.root.path().join("disk/copies").join(backup.file).exists());

    let open = fixture.private_directory("open", 0o755);
    let error = fixture
        .back_up_into(&fixture.root.path().join("missing/../open"))
        .unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::InvalidInput);
    assert_eq!(mode_of(&open), 0o755);
    assert!(entries_of(&open).is_empty());
    assert!(!fixture.root.path().join("missing").exists());
}

/// Neither can be put back in the place of a store.
#[test]
fn a_store_without_a_version_or_without_a_table_is_not_copied() {
    for (sql, message) in [
        ("PRAGMA user_version = -1", "SQLite returned an invalid user_version."),
        ("PRAGMA user_version = 0", "The backup copy has no table."),
    ] {
        let fixture = Fixture::new();
        fs::write(fixture.store(), "").unwrap();
        Connection::open(fixture.store()).unwrap().execute_batch(sql).unwrap();
        let error = fixture.back_up_into(&fixture.destination()).unwrap_err();
        assert_eq!(error.reason(), StoreErrorReason::StorageFailure);
        let expected = format!("backupUsageStore {}: {message}", fixture.store().display());
        assert_eq!(error.to_string(), expected);
        assert!(entries_of(&fixture.destination()).is_empty(), "{message}");
    }
}

#[test]
fn a_missing_store_makes_no_destination() {
    let root = TempDir::new().unwrap();
    let clock = Clock::frozen("2026-12-05T10:00:00Z".parse().unwrap());
    let store = root.path().join("absent.sqlite");
    let error = back_up(&store, &root.path().join("copies"), &clock).unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::StoreMissing);
    assert_eq!(
        error.to_string(),
        format!("backupUsageStore {}: Usage store does not exist", store.display())
    );
    assert!(entries_of(root.path()).is_empty());
}

#[test]
fn a_destination_that_others_can_read_or_that_is_no_directory_is_refused() {
    let fixture = Fixture::new();
    let shared = fixture.private_directory("shared", 0o755);
    let closed = fixture.private_directory("closed", 0o500);
    let target = fixture.private_directory("target", 0o700);
    let link = fixture.root.path().join("link");
    symlink(&target, &link).unwrap();
    let file = fixture.root.path().join("file");
    fs::write(&file, "text").unwrap();
    for directory in [&shared, &closed, &link, &file] {
        let error = fixture.back_up_into(directory).unwrap_err();
        assert_eq!(error.reason(), StoreErrorReason::InvalidInput, "{error}");
    }
    assert_eq!(
        [&shared, &closed, &target].map(|directory| entries_of(directory).len()),
        [0; 3]
    );
    assert_eq!(fs::read_to_string(file).unwrap(), "text");
    assert_eq!(mode_of(&shared), 0o755);
}

#[test]
fn a_file_that_is_there_stays_and_a_failed_copy_goes() {
    // The start of the digest of `usage-store.sqlite`, by which the TypeScript application knows its partial copies too.
    let partial = format!("{STEM}.93357a3bd93cd10c.partial");
    // The last one is only met when the copy is finished.
    for name in [format!("{STEM}.sqlite"), partial, format!("{STEM}.json")] {
        let fixture = Fixture::new();
        let directory = fixture.private_directory("copies", 0o700);
        fs::write(directory.join(&name), "an earlier file").unwrap();
        let error = fixture.back_up_into(&directory).unwrap_err();
        assert_eq!(error.reason(), StoreErrorReason::InvalidInput, "{error}");
        assert_eq!(fs::read_to_string(directory.join(&name)).unwrap(), "an earlier file");
        assert_eq!(entries_of(&directory), [name]);
    }
}
