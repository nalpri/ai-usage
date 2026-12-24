//! What was read of each history file, kept until the file changes. It saves time and nothing else: a cache that cannot
//! be used makes a collection longer, and never another one.
//!
//! An entry is found by the path of its file. Its seal is a digest of all that it depends on: the file as it was, how it was
//! read, and the entry itself. One that is damaged, that another version of this program wrote or that was read under other
//! limits has another seal, and is none.

use std::collections::HashSet;
use std::fs::{OpenOptions, Permissions};
use std::io;
use std::marker::PhantomData;
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_config::private_files::ensure_private_directory;
use jiff::Timestamp;
use jiff::tz::TimeZone;
use rusqlite::{Connection, OpenFlags, OptionalExtension as _, TransactionBehavior, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sha2::{Digest as _, Sha256};

use crate::input::{Stamp, database_path};
use crate::jsonl::ReadLimits;

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
/// What is read is saved while the collection goes on, so one that is stopped goes on from there.
const BATCH_BYTES: usize = 4 * 1024 * 1024;
/// The start of 2100. From 2038 on a zone changes each year by the same rule.
const LAST_CHANGE_OF_A_ZONE: i64 = 4_102_444_800;

/// Says that a database is such a cache: `aiuc`. Its path is a setting, and may be the one of the store or of a database
/// of another program.
const OWNER: i64 = 0x6169_7563;
/// Of the table. What an entry holds has a version of its own, in its [`Method`].
const LAYOUT: i64 = 2;
/// What a database says that nobody wrote to yet, as its owner and as its layout.
const NOTHING: i64 = 0;

pub(crate) struct FileCache<Reading> {
    connection: Option<Connection>,
    method: Method,
    pending: Vec<Entry>,
    pending_bytes: usize,
    trouble: Option<CacheTrouble>,
    reading: PhantomData<fn() -> Reading>,
}

struct Entry {
    path: String,
    seal: Seal,
    /// JSON. The database takes it for bytes, so a damaged one can be read, and refused.
    reading: Vec<u8>,
}

type Seal = [u8; 32];

/// How files are read, as far as it changes what is read of them.
#[derive(Clone)]
pub(crate) struct Method(Sha256);

impl Method {
    /// `version` is the one of what a reading holds and of how it is made. `zone` is the one of dates without an offset.
    pub(crate) fn new(version: u32, limits: ReadLimits, zone: &TimeZone) -> Self {
        let mut digest = Sha256::new();
        let ReadLimits {
            file_bytes,
            archive_content_bytes,
            record_bytes,
        } = limits;
        digest.update(format!("{version} {file_bytes} {archive_content_bytes} {record_bytes}"));
        // By what it does: it may have no name, and its rules may change.
        let start = Timestamp::MIN;
        digest.update(format!(" {}", zone.to_offset(start).seconds()));
        for change in zone.following(start) {
            let at = change.timestamp().as_second();
            if at > LAST_CHANGE_OF_A_ZONE {
                break;
            }
            digest.update(format!(" {at} {}", change.offset().seconds()));
        }
        Self(digest)
    }

    fn seal(&self, path: &str, stamp: Stamp, reading: &[u8]) -> Seal {
        let Stamp {
            size,
            modified,
            changed,
            inode,
        } = stamp;
        let mut digest = self.0.clone();
        // No path holds the character that ends it.
        digest.update(format!("\n{size} {modified} {changed} {inode} {path}\0"));
        digest.update(reading);
        digest.finalize().into()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CacheTrouble {
    Unreadable,
    Unwritable,
}

#[derive(Debug, thiserror::Error)]
enum CacheError {
    #[error(transparent)]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    Directory(#[from] ai_usage_config::error::ConfigFault),
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("the cache is a link, or has another name")]
    Unsafe,
    #[error("the database holds something else")]
    Foreign,
}

impl<Reading: DeserializeOwned + Serialize> FileCache<Reading> {
    pub(crate) fn open(path: &Path, method: Method) -> Self {
        let connection = connect(path);
        Self {
            trouble: connection.is_err().then_some(CacheTrouble::Unreadable),
            connection: connection.ok(),
            method,
            pending: Vec::new(),
            pending_bytes: 0,
            reading: PhantomData,
        }
    }

    /// Every file is read, and nothing is kept.
    pub(crate) const fn unused(method: Method) -> Self {
        Self {
            connection: None,
            method,
            pending: Vec::new(),
            pending_bytes: 0,
            trouble: None,
            reading: PhantomData,
        }
    }

    pub(crate) const fn trouble(&self) -> Option<CacheTrouble> {
        self.trouble
    }

    pub(crate) fn get(&mut self, path: &Path, stamp: Stamp) -> Option<Reading> {
        let path = path.to_str()?;
        match entry_of(self.connection.as_ref()?, path) {
            Ok(found) => {
                let [seal, reading] = found?;
                let is_whole = seal == self.method.seal(path, stamp, &reading);
                is_whole.then(|| serde_json::from_slice(&reading).ok()).flatten()
            }
            Err(_) => {
                self.give_up(CacheTrouble::Unreadable);
                None
            }
        }
    }

    pub(crate) fn keep(&mut self, path: &Path, stamp: Stamp, reading: &Reading) {
        let (Some(path), Ok(reading), true) = (path.to_str(), serde_json::to_vec(reading), self.connection.is_some())
        else {
            return;
        };
        self.pending_bytes += reading.len();
        self.pending.push(Entry {
            path: path.to_owned(),
            seal: self.method.seal(path, stamp, &reading),
            reading,
        });
        if self.pending_bytes >= BATCH_BYTES {
            self.save();
        }
    }

    pub(crate) fn save(&mut self) {
        self.pending_bytes = 0;
        let pending = std::mem::take(&mut self.pending);
        if let Some(connection) = &mut self.connection
            && write(connection, &pending).is_err()
        {
            self.give_up(CacheTrouble::Unwritable);
        }
    }

    /// Saves what is left, and forgets the files that `is_gone` says will not come back.
    pub(crate) fn finish(&mut self, is_gone: impl Fn(&Path) -> bool) {
        self.save();
        if let Some(connection) = &mut self.connection
            && forget(connection, is_gone).is_err()
        {
            self.give_up(CacheTrouble::Unwritable);
        }
    }

    fn give_up(&mut self, trouble: CacheTrouble) {
        self.connection = None;
        self.pending = Vec::new();
        self.trouble = Some(trouble);
    }
}

fn connect(path: &Path) -> Result<Connection, CacheError> {
    ensure_private_directory(path.parent().ok_or(CacheError::Unsafe)?)?;
    make_unless_there(path)?;
    let mut connection = Connection::open_with_flags(
        database_path(path)?,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    let layout = layout_of(&connection)?;
    // SQLite gives its journal the mode of the database, so the database has to have it before it is written to.
    std::fs::set_permissions(path, Permissions::from_mode(0o600))?;
    if layout != LAYOUT {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Somebody else may have come first.
        if layout_of(&transaction)? != LAYOUT {
            transaction.execute_batch(&format!(
                "DROP TABLE IF EXISTS readings;
                 CREATE TABLE readings (
                     path TEXT PRIMARY KEY NOT NULL,
                     seal BLOB NOT NULL,
                     reading BLOB NOT NULL
                 ) STRICT;
                 PRAGMA application_id = {OWNER};
                 PRAGMA user_version = {LAYOUT};"
            ))?;
        }
        transaction.commit()?;
    }
    Ok(connection)
}

/// The layout of a cache, or [`NOTHING`] when the database is empty. Any other database is refused.
fn layout_of(connection: &Connection) -> Result<i64, CacheError> {
    // One statement, so that nobody writes between two answers.
    let query = "SELECT application_id, user_version, EXISTS (SELECT 1 FROM sqlite_schema)
                 FROM pragma_application_id, pragma_user_version";
    match connection.query_row(query, (), |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))? {
        (OWNER, layout, _) => Ok(layout),
        (NOTHING, NOTHING, false) => Ok(NOTHING),
        _ => Err(CacheError::Foreign),
    }
}

fn make_unless_there(path: &Path) -> Result<(), CacheError> {
    match path.symlink_metadata() {
        Ok(metadata) if !metadata.is_file() || metadata.nlink() != 1 => Err(CacheError::Unsafe),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
            Ok(())
        }
        Err(error) => Err(error.into()),
    }
}

fn entry_of(connection: &Connection, path: &str) -> Result<Option<[Vec<u8>; 2]>, rusqlite::Error> {
    connection
        .prepare_cached("SELECT seal, reading FROM readings WHERE path = ?")?
        .query_row([path], |row| Ok([row.get(0)?, row.get(1)?]))
        .optional()
}

fn write(connection: &mut Connection, entries: &[Entry]) -> Result<(), rusqlite::Error> {
    if entries.is_empty() {
        return Ok(());
    }
    let transaction = connection.transaction()?;
    for Entry { path, seal, reading } in entries {
        transaction
            .prepare_cached("INSERT OR REPLACE INTO readings (path, seal, reading) VALUES (?, ?, ?)")?
            .execute(params![path, seal, reading])?;
    }
    transaction.commit()
}

fn forget(connection: &mut Connection, is_gone: impl Fn(&Path) -> bool) -> Result<(), rusqlite::Error> {
    let paths = connection
        .prepare_cached("SELECT path FROM readings")?
        .query_map((), |row| row.get(0))?
        .collect::<Result<Vec<String>, _>>()?;
    let gone: HashSet<PathBuf> = paths
        .into_iter()
        .map(PathBuf::from)
        .filter(|path| is_gone(path))
        .collect();
    if gone.is_empty() {
        return Ok(());
    }
    let transaction = connection.transaction()?;
    for path in gone {
        transaction
            .prepare_cached("DELETE FROM readings WHERE path = ?")?
            .execute([path.to_str()])?;
    }
    transaction.commit()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use tempfile::TempDir;

    use super::*;

    const LIMITS: ReadLimits = ReadLimits {
        file_bytes: 1,
        archive_content_bytes: 2,
        record_bytes: 3,
    };
    const STAMP: Stamp = Stamp {
        size: 1,
        modified: 2,
        changed: 3,
        inode: 4,
    };

    struct Kept {
        place: TempDir,
    }

    impl Kept {
        fn new() -> Self {
            let place = TempDir::new().unwrap();
            let kept = Self { place };
            let mut cache = kept.open(1, LIMITS, "Europe/Paris");
            cache.keep(Path::new("/one"), STAMP, &"what was read".to_owned());
            cache.save();
            assert_eq!(cache.trouble(), None);
            kept
        }

        fn open(&self, version: u32, limits: ReadLimits, zone: &str) -> FileCache<String> {
            let method = Method::new(version, limits, &TimeZone::get(zone).unwrap());
            FileCache::open(&self.place.path().join("cache.sqlite"), method)
        }

        fn has(&self, version: u32, limits: ReadLimits, zone: &str) -> bool {
            self.open(version, limits, zone).get(Path::new("/one"), STAMP).is_some()
        }
    }

    #[test]
    fn an_entry_holds_for_the_file_that_was_read() {
        let kept = Kept::new();
        let mut cache = kept.open(1, LIMITS, "Europe/Paris");
        let path = Path::new("/one");
        assert_eq!(cache.get(path, STAMP), Some("what was read".to_owned()));
        for other in [
            Stamp { size: 9, ..STAMP },
            Stamp { modified: 9, ..STAMP },
            Stamp { changed: 9, ..STAMP },
            Stamp { inode: 9, ..STAMP },
        ] {
            assert_eq!(cache.get(path, other), None, "{other:?}");
        }
        assert_eq!(cache.get(Path::new("/two"), STAMP), None);
    }

    #[test]
    fn an_entry_holds_for_the_way_that_its_file_was_read() {
        let kept = Kept::new();
        assert!(kept.has(1, LIMITS, "Europe/Paris"));
        assert!(!kept.has(2, LIMITS, "Europe/Paris"));
        for limits in [
            ReadLimits {
                file_bytes: 9,
                ..LIMITS
            },
            ReadLimits {
                archive_content_bytes: 9,
                ..LIMITS
            },
            ReadLimits {
                record_bytes: 9,
                ..LIMITS
            },
        ] {
            assert!(!kept.has(1, limits, "Europe/Paris"), "{limits:?}");
        }
        // The same hours, but not always.
        assert!(!kept.has(1, LIMITS, "Europe/Berlin"));
        assert!(!kept.has(1, LIMITS, "UTC"));
        // The same since 1968.
        let phoenix = Method::new(1, LIMITS, &TimeZone::get("America/Phoenix").unwrap());
        let seven = Method::new(1, LIMITS, &TimeZone::get("Etc/GMT+7").unwrap());
        assert_ne!(phoenix.seal("/one", STAMP, b""), seven.seal("/one", STAMP, b""));
    }

    #[test]
    fn a_damaged_entry_is_none() {
        let kept = Kept::new();
        let store = Connection::open(kept.place.path().join("cache.sqlite")).unwrap();
        store
            .execute(
                "UPDATE readings SET reading = CAST(replace(reading, 'was', 'is') AS BLOB)",
                (),
            )
            .unwrap();
        assert!(!kept.has(1, LIMITS, "Europe/Paris"));
        // Not even a text any more, and still it costs only itself.
        store.execute("UPDATE readings SET reading = x'ff'", ()).unwrap();
        let mut cache = kept.open(1, LIMITS, "Europe/Paris");
        assert_eq!(cache.get(Path::new("/one"), STAMP), None);
        assert_eq!(cache.trouble(), None);
    }

    #[test]
    fn an_older_program_that_still_writes_harms_nobody() {
        let kept = Kept::new();
        // Both have the cache open, and the older one saves what it read last.
        let mut newer = kept.open(2, LIMITS, "Europe/Paris");
        let mut older = kept.open(1, LIMITS, "Europe/Paris");
        let path = Path::new("/one");
        newer.keep(path, STAMP, &"read better".to_owned());
        newer.save();
        assert_eq!(newer.get(path, STAMP), Some("read better".to_owned()));
        older.keep(path, STAMP, &"read worse".to_owned());
        older.save();
        assert_eq!(newer.get(path, STAMP), None);
        assert_eq!((newer.trouble(), older.trouble()), (None, None));
    }

    #[test]
    fn a_database_of_somebody_else_is_left_as_it_is() {
        let table =
            "CREATE TABLE readings (path TEXT PRIMARY KEY, seal, reading); INSERT INTO readings VALUES ('/a', 1, 2);";
        for theirs in [
            "CREATE TABLE usage_rows (row_key TEXT)".to_owned(),
            // The same names, and what this program would take for its own, or for an older one.
            format!("{table} PRAGMA user_version = {LAYOUT}"),
            format!("{table} PRAGMA user_version = 5"),
            table.to_owned(),
            format!("{table} PRAGMA application_id = 7; PRAGMA user_version = {LAYOUT}"),
            // It has no table yet.
            "PRAGMA application_id = 7".to_owned(),
            "PRAGMA user_version = 5".to_owned(),
            format!("PRAGMA journal_mode = WAL; {table}"),
        ] {
            let kept = Kept {
                place: TempDir::new().unwrap(),
            };
            let path = kept.place.path().join("cache.sqlite");
            Connection::open(&path).unwrap().execute_batch(&theirs).unwrap();
            std::fs::set_permissions(&path, Permissions::from_mode(0o640)).unwrap();
            let before = std::fs::read(&path).unwrap();
            let mut cache = kept.open(1, LIMITS, "Europe/Paris");
            assert_eq!(cache.trouble(), Some(CacheTrouble::Unreadable), "{theirs}");
            cache.keep(Path::new("/two"), STAMP, &"what was read".to_owned());
            cache.finish(|_| true);
            assert_eq!(std::fs::read(&path).unwrap(), before, "{theirs}");
            assert_eq!(mode_of(&path), 0o640, "{theirs}");
            assert_eq!(std::fs::read_dir(kept.place.path()).unwrap().count(), 1, "{theirs}");
        }
    }

    #[test]
    fn an_empty_database_and_an_own_one_are_made_private() {
        let kept = Kept::new();
        let path = kept.place.path().join("cache.sqlite");
        for is_emptied in [false, true] {
            if is_emptied {
                std::fs::write(&path, "").unwrap();
            }
            std::fs::set_permissions(&path, Permissions::from_mode(0o644)).unwrap();
            let mut cache = kept.open(1, LIMITS, "Europe/Paris");
            assert_eq!(cache.get(Path::new("/one"), STAMP).is_none(), is_emptied);
            cache.keep(Path::new("/one"), STAMP, &"again".to_owned());
            cache.save();
            assert_eq!(cache.trouble(), None);
            assert_eq!(mode_of(&path), 0o600);
        }
    }

    fn mode_of(path: &Path) -> u32 {
        path.metadata().unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn a_table_of_another_layout_is_made_again() {
        for layout in [LAYOUT - 1, LAYOUT + 1] {
            let kept = Kept::new();
            let store = Connection::open(kept.place.path().join("cache.sqlite")).unwrap();
            let other =
                format!("DROP TABLE readings; CREATE TABLE readings (path, other); PRAGMA user_version = {layout}");
            store.execute_batch(&other).unwrap();
            let mut cache = kept.open(1, LIMITS, "Europe/Paris");
            cache.keep(Path::new("/one"), STAMP, &"again".to_owned());
            cache.save();
            assert_eq!(cache.get(Path::new("/one"), STAMP), Some("again".to_owned()));
            assert_eq!(cache.trouble(), None);
        }
    }
}
