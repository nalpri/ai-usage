//! Older stores: what this program makes of each, against what the TypeScript store made of the same one, and the copy
//! that is kept from before. The stores are those of `golden/released-stores.js` and `golden/migrations.js`.
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

mod older_stores;

use std::fs;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::clock::Clock;
use ai_usage_store::schema::version_of;
use ai_usage_store::{StoreError, StoreErrorReason};
use ai_usage_store_writer::StoreWriter;
use older_stores::{Contents, OlderStores, contents_of};
use rusqlite::Connection;
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use tempfile::TempDir;

const NOW: &str = "2026-12-05T10:00:00Z";
const STEM: &str = "usage-store-20261205T100000000Z-schema4-pre-migration";

fn open_at(path: &Path, now: &str) -> Result<(), StoreError> {
    StoreWriter::open(path, &Clock::frozen(now.parse().unwrap())).map(drop)
}

fn names_in(directory: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(directory)
        .into_iter()
        .flatten()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

fn mode_of(path: &Path) -> u32 {
    fs::symlink_metadata(path).unwrap().mode() & 0o7777
}

/// A store of version 4, in a directory of its own.
struct OldStore {
    root: TempDir,
    stores: OlderStores,
}

impl OldStore {
    fn new() -> Self {
        let old = Self {
            root: TempDir::new().unwrap(),
            stores: OlderStores::load(),
        };
        old.build_again();
        old
    }

    fn build_again(&self) {
        drop(fs::remove_file(self.path()));
        self.stores.build(self.stores.released("88b45743"), &self.path());
    }

    fn path(&self) -> PathBuf {
        self.root.path().join("store/usage-store.sqlite")
    }

    fn snapshots(&self) -> PathBuf {
        self.root.path().join("store/backups/pre-migration")
    }

    fn open(&self, now: &str) -> Result<(), StoreError> {
        open_at(&self.path(), now)
    }

    /// Opens the store, which must fail for this reason and leave the store as it was.
    fn refuse(&self, now: &str, message: &str) {
        let before = contents_of(&self.path());
        let error = self.open(now).unwrap_err();
        assert_eq!(error.reason(), StoreErrorReason::MigrationFailure);
        assert_eq!(
            error.to_string(),
            format!("openUsageStoreWriter {}: {message}", self.path().display())
        );
        assert_eq!(contents_of(&self.path()), before);
    }
}

#[test]
fn every_older_store_becomes_what_the_typescript_store_makes_of_it() {
    let stores = OlderStores::load();
    let root = TempDir::new().unwrap();
    for (index, case) in stores
        .cases
        .iter()
        .enumerate()
        .filter(|(_, case)| case.failure.is_none())
    {
        let path = root.path().join(index.to_string()).join("usage-store.sqlite");
        let before = stores.build(case, &path);
        let expected = stores.migrated(case, &before);
        open_at(&path, &stores.now).unwrap();
        let after = contents_of(&path);
        for (table, rows) in &expected.rows {
            assert_eq!(after.rows.get(table), Some(rows), "{}: rows of {table}", case.name);
        }
        assert_eq!(after, expected, "{}", case.name);

        let snapshots = path.with_file_name("backups").join("pre-migration");
        let names = names_in(&snapshots);
        if let Some(expected) = &case.snapshot {
            let manifest_name = expected["file"].as_str().unwrap();
            let copy_name = manifest_name.replace(".json", ".sqlite");
            assert_eq!(names, [manifest_name, &copy_name], "{}", case.name);
            let (copy, manifest) = (snapshots.join(copy_name), snapshots.join(manifest_name));
            let bytes = fs::read(&copy).unwrap();
            let mut expected_manifest = expected.clone();
            let members = expected_manifest.as_object_mut().unwrap();
            members.shift_remove("file");
            members.insert("bytes".to_owned(), bytes.len().into());
            members.insert("sha256".to_owned(), hex::encode(Sha256::digest(&bytes)).into());
            let expected_text = format!("{}\n", serde_json::to_string_pretty(&expected_manifest).unwrap());
            assert_eq!(fs::read_to_string(&manifest).unwrap(), expected_text, "{}", case.name);
            // The copy has its tables before their indexes, whatever the order they were made in.
            let by_name = |mut contents: Contents| {
                contents.schema.sort_by(|left, right| left.name.cmp(&right.name));
                contents
            };
            assert_eq!(by_name(contents_of(&copy)), by_name(before), "{}", case.name);
            assert_eq!(
                [mode_of(&copy), mode_of(&manifest), mode_of(&snapshots)],
                [0o600, 0o600, 0o700]
            );
        } else {
            assert_eq!(names, <[&str; 0]>::default(), "{}", case.name);
        }

        // The second start finds nothing to do, at any time.
        open_at(&path, "2027-01-01T00:00:00Z").unwrap();
        assert_eq!(contents_of(&path), after, "{}", case.name);
        assert_eq!(names_in(&snapshots), names, "{}", case.name);
    }
}

#[test]
fn a_store_that_lost_a_table_is_judged_as_the_typescript_store_judges_it() {
    let stores = OlderStores::load();
    let root = TempDir::new().unwrap();
    let case = stores.released("422c15c5");
    for (table, expected) in &stores.without_table {
        let path = root.path().join(table).join("usage-store.sqlite");
        stores.build(case, &path);
        let store = Connection::open(&path).unwrap();
        store
            .execute_batch(&format!("PRAGMA foreign_keys = OFF; DROP TABLE {table}"))
            .unwrap();
        drop(store);
        let outcome: Value = match open_at(&path, &stores.now) {
            Ok(()) => (!names_in(&path.with_file_name("backups")).is_empty()).into(),
            Err(error) => error.to_string().rsplit_once("usage-store.sqlite: ").unwrap().1.into(),
        };
        assert_eq!(outcome, *expected, "{table}");
    }
}

#[test]
fn a_store_that_cannot_be_migrated_is_refused_and_left_as_it_was() {
    let stores = OlderStores::load();
    let root = TempDir::new().unwrap();
    let mut refused = 0;
    for (index, case) in stores.cases.iter().enumerate() {
        let Some(failure) = &case.failure else { continue };
        let path = root.path().join(index.to_string()).join("usage-store.sqlite");
        let before = stores.build(case, &path);
        let error = open_at(&path, &stores.now).unwrap_err();
        assert_eq!(error.reason().as_str(), failure.reason, "{}", case.name);
        let expected = format!("openUsageStoreWriter {}: {}", path.display(), failure.message);
        assert_eq!(error.to_string(), expected, "{}", case.name);
        assert_eq!(contents_of(&path), before, "{}", case.name);
        let snapshots = path.with_file_name("backups").join("pre-migration");
        assert_eq!(names_in(&snapshots), <[&str; 0]>::default(), "{}", case.name);
        refused += 1;
    }
    assert_eq!(refused, 6);
}

#[test]
fn another_connection_reads_the_store_as_it_was_until_the_migration_is_whole() {
    let old = OldStore::new();
    let reader = Connection::open(old.path()).unwrap();
    reader.execute_batch("PRAGMA journal_mode = WAL; BEGIN").unwrap();
    let version = |connection: &Connection| ai_usage_store::schema::version_of(connection).unwrap();
    assert_eq!(version(&reader), 4);
    old.open(NOW).unwrap();
    assert_eq!(version(&reader), 4);
    reader.execute_batch("COMMIT").unwrap();
    assert_eq!(version(&reader), 5);
}

#[test]
fn a_store_that_another_writer_holds_is_busy_and_not_broken() {
    let old = OldStore::new();
    let writer = Connection::open(old.path()).unwrap();
    writer
        .execute_batch("PRAGMA journal_mode = WAL; BEGIN IMMEDIATE")
        .unwrap();
    let error = old.open(NOW).unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::StorageFailure);
    writer.execute_batch("ROLLBACK").unwrap();
    old.open(NOW).unwrap();
}

#[test]
fn an_unsafe_directory_for_the_copy_stops_the_migration() {
    let beside = "The pre-migration snapshot failed: The backups directory beside the usage store is unsafe.";
    let inside = "The pre-migration snapshot failed: The pre-migration directory beside the usage store is unsafe.";
    let old = OldStore::new();
    let backups = old.root.path().join("store/backups");
    fs::write(&backups, "a file").unwrap();
    old.refuse(NOW, beside);
    fs::remove_file(&backups).unwrap();
    std::os::unix::fs::symlink(old.root.path(), &backups).unwrap();
    old.refuse(NOW, beside);
    fs::remove_file(&backups).unwrap();
    fs::create_dir(&backups).unwrap();
    fs::write(backups.join("pre-migration"), "a file").unwrap();
    old.refuse(NOW, inside);
    fs::remove_file(backups.join("pre-migration")).unwrap();

    // The directory of the operator keeps its mode. The one of the program is private.
    fs::create_dir(backups.join("pre-migration")).unwrap();
    for directory in [&backups, &backups.join("pre-migration")] {
        fs::set_permissions(directory, fs::Permissions::from_mode(0o755)).unwrap();
    }
    old.open(NOW).unwrap();
    assert_eq!([mode_of(&backups), mode_of(&old.snapshots())], [0o755, 0o700]);
}

#[test]
fn the_same_migration_is_tried_three_times_a_day() {
    let old = OldStore::new();
    for minute in 0..3 {
        old.build_again();
        old.open(&format!("2026-12-05T10:0{minute}:00Z")).unwrap();
    }
    old.build_again();
    // Neither a copy of another migration, nor what is no manifest, counts.
    fs::write(
        old.snapshots()
            .join("usage-store-20261205T100500000Z-schema4-pre-migration.json"),
        "{",
    )
    .unwrap();
    old.refuse(
        "2026-12-06T09:59:59Z",
        "The pre-migration snapshot failed: Pre-migration snapshot limit reached: 3 snapshots of this migration in the \
         last 24 hours; inspect the store before starting again.",
    );
    assert_eq!(names_in(&old.snapshots()).len(), 7);
    // The first is a day old now.
    old.open("2026-12-06T10:00:00Z").unwrap();
}

#[test]
fn another_migration_of_the_same_store_has_its_own_count() {
    let old = OldStore::new();
    for minute in 0..3 {
        old.build_again();
        old.open(&format!("2026-12-05T10:0{minute}:00Z")).unwrap();
    }
    old.build_again();
    let store = Connection::open(old.path()).unwrap();
    store.execute_batch("CREATE TABLE another (value)").unwrap();
    drop(store);
    old.open("2026-12-05T10:03:00Z").unwrap();
}

#[test]
fn what_a_killed_start_left_is_removed_and_the_copies_of_others_stay() {
    let old = OldStore::new();
    let mut key = sha256_hex("usage-store.sqlite");
    key.truncate(16);
    fs::create_dir_all(old.snapshots()).unwrap();
    let other = "usage-store-20261205T090000000Z-schema4-pre-migration";
    let finished = "usage-store-20261205T080000000Z-schema4-pre-migration";
    for (name, content) in [
        (format!("{STEM}.sqlite"), ""),
        (format!("{STEM}.{key}.partial"), "half a copy"),
        // Killed between the copy and its manifest.
        (format!("{finished}.sqlite"), "a whole copy"),
        (format!("{finished}.{key}.partial"), ""),
        // Of another store in the same directory.
        (format!("{other}.sqlite"), ""),
        (format!("{other}.0123456789abcdef.partial"), "half a copy"),
        ("notes.partial".to_owned(), "of the operator"),
    ] {
        fs::write(old.snapshots().join(name), content).unwrap();
    }
    old.open(NOW).unwrap();
    assert_eq!(
        names_in(&old.snapshots()),
        [
            "notes.partial".to_owned(),
            format!("{finished}.sqlite"),
            format!("{other}.0123456789abcdef.partial"),
            format!("{other}.sqlite"),
            format!("{STEM}.json"),
            format!("{STEM}.sqlite"),
        ]
    );
}

#[test]
fn a_copy_takes_the_next_name_that_is_free() {
    let old = OldStore::new();
    fs::create_dir_all(old.snapshots()).unwrap();
    let at = |milliseconds: u32| format!("usage-store-20261205T10000000{milliseconds}Z-schema4-pre-migration");
    fs::write(old.snapshots().join(format!("{}.sqlite", at(0))), "taken").unwrap();
    fs::write(old.snapshots().join(format!("{}.json", at(1))), "taken").unwrap();
    old.open(NOW).unwrap();
    assert_eq!(
        names_in(&old.snapshots()),
        [
            format!("{}.sqlite", at(0)),
            format!("{}.json", at(1)),
            format!("{}.json", at(2)),
            format!("{}.sqlite", at(2)),
        ]
    );
    let manifest: Value =
        serde_json::from_slice(&fs::read(old.snapshots().join(format!("{}.json", at(2)))).unwrap()).unwrap();
    assert_eq!(manifest["createdAt"], "2026-12-05T10:00:00.002Z");
}

/// The Memory database and its service were given up. What is left of them belongs to the operator.
#[test]
fn what_is_left_of_the_memory_database_is_not_touched() {
    let old = OldStore::new();
    let directory = old.root.path().join("store");
    let memory = directory.join("memory.sqlite");
    let database = Connection::open(&memory).unwrap();
    database
        .execute_batch("CREATE TABLE facts (fact TEXT); INSERT INTO facts VALUES ('kept')")
        .unwrap();
    drop(database);
    let left = [
        "memory-service.json",
        "memory.sqlite",
        "memory.sqlite-shm",
        "memory.sqlite-wal",
        "memory.sqlite.engine.lock",
    ];
    for name in left.iter().filter(|name| **name != "memory.sqlite") {
        fs::write(directory.join(name), format!("bytes of {name}")).unwrap();
    }
    let state = || {
        left.map(|name| {
            let path = directory.join(name);
            let metadata = fs::symlink_metadata(&path).unwrap();
            let times = (
                metadata.mtime(),
                metadata.mtime_nsec(),
                metadata.ctime(),
                metadata.ctime_nsec(),
            );
            (fs::read(&path).unwrap(), metadata.mode(), metadata.ino(), times)
        })
    };
    let before = state();
    let items = contents_of(&old.path()).rows["collected_dataset_items"].clone();
    old.open(NOW).unwrap();
    old.open("2026-12-06T10:00:00Z").unwrap();
    assert_eq!(state(), before);
    assert_eq!(contents_of(&old.path()).rows["collected_dataset_items"], items);
}

/// Another store takes the place of one that is being opened, at any moment. Whichever store is changed has a copy of
/// what it was beside it, and no copy is of the other one.
#[test]
fn a_store_that_is_replaced_at_any_moment_is_not_changed_without_its_own_copy() {
    let stores = OlderStores::load();
    let olds = ["4088634a", "c60a6dd8"].map(|commit| stores.released(commit));
    let mut kept_as_it_was = 0;
    let mut took = Duration::ZERO;
    for round in 0..=20 {
        let root = TempDir::new().unwrap();
        let directory = |name: &str| root.path().join(name);
        let [path, other] = ["store", "other"].map(|name| directory(name).join("usage-store.sqlite"));
        let befores = [stores.build(olds[0], &path), stores.build(olds[1], &other)];
        if round == 0 {
            let started = Instant::now();
            open_at(&path, NOW).unwrap();
            took = started.elapsed();
            continue;
        }
        let opened = thread::scope(|scope| {
            let opening = scope.spawn(|| open_at(&path, NOW));
            thread::sleep(took * round / 20);
            fs::rename(directory("store"), directory("replaced")).unwrap();
            fs::rename(directory("other"), directory("store")).unwrap();
            opening.join().unwrap()
        });
        for (name, before) in ["replaced", "store"].into_iter().zip(befores) {
            let copies = directory(name).join("backups/pre-migration");
            let copies: Vec<_> = names_in(&copies)
                .into_iter()
                .filter(|copy| copy.ends_with(".sqlite") && copies.join(copy).with_extension("json").exists())
                .map(|copy| contents_of(&copies.join(copy)))
                .collect();
            let store = directory(name).join("usage-store.sqlite");
            // What a stopped start left in a journal is put back by the next one that may write.
            version_of(&Connection::open(&store).unwrap()).unwrap();
            let is_changed = contents_of(&store) != before;
            assert!(
                !is_changed || !copies.is_empty(),
                "round {round}: {name} was changed without a copy"
            );
            assert!(
                copies.iter().all(|copy| *copy == before),
                "round {round}: {name} has a copy of another store"
            );
            kept_as_it_was += u32::from(name == "replaced" && !is_changed && opened.is_err());
        }
    }
    assert!(kept_as_it_was > 0, "no store was replaced while it was opened");
}

/// As a home directory that was moved to another disk.
#[test]
fn a_store_below_a_linked_directory_is_migrated() {
    let stores = OlderStores::load();
    let old = stores.released("88b45743");
    let root = TempDir::new().unwrap();
    let real = root.path().join("disk/home/data/store/usage-store.sqlite");
    let before = stores.build(old, &real);
    symlink("disk/home", root.path().join("home")).unwrap();
    symlink("home", root.path().join("user")).unwrap();
    open_at(&root.path().join("user/data/store/usage-store.sqlite"), NOW).unwrap();
    assert_eq!(contents_of(&real), stores.migrated(old, &before));
    let copy = real
        .with_file_name("backups/pre-migration")
        .join(format!("{STEM}.sqlite"));
    assert_eq!(contents_of(&copy).rows, before.rows);
}
