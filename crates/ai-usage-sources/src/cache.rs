//! What was read of each history file, kept until the file changes. It saves time and nothing else: a cache that cannot
//! be used makes a collection longer, and never another one.
//!
//! An entry is found by the path of its file. Its seal is a digest of all that it depends on: the file as it was, how it was
//! read, and the entry itself. One that is damaged, that another version of this program wrote or that was read under other
//! limits has another seal, and is none.

use std::collections::HashSet;
use std::fs::{OpenOptions, Permissions};
use std::io::{self, Read as _};
use std::marker::PhantomData;
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_config::private_files::ensure_private_directory;
use jiff::Timestamp;
use jiff::tz::TimeZone;
use rusqlite::config::DbConfig;
use rusqlite::{Connection, ErrorCode, OpenFlags, OptionalExtension as _, TransactionBehavior, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sha2::{Digest as _, Sha256};

use crate::input::{HistoryFault, OpenFile, Stamp, database_path};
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
/// Of the start of a database, up to its owner.
const HEADER_BYTES: usize = 72;

pub(crate) struct FileCache<Reading> {
    connection: Option<Connection>,
    method: Method,
    pending: Vec<Entry>,
    pending_bytes: usize,
    trouble: Option<CacheTrouble>,
    is_needed: bool,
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
    /// There is none, and none can be made.
    Unmade,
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
    #[error(transparent)]
    Unfit(#[from] HistoryFault),
    #[error("the cache is a link, or has another name")]
    Unsafe,
    #[error("the database holds something else")]
    Foreign,
}

impl CacheError {
    /// Whether SQLite says that the file itself is wrong, or finds in it what the table does not take. One that is only locked
    /// is not damaged, and neither is one that is closed. One that SQLite only reads is: its
    /// format is not the one that this program writes.
    fn is_damage(&self) -> bool {
        let Self::Database(error) = self else {
            return false;
        };
        let code = error.sqlite_error_code();
        let is_wrong = matches!(
            code,
            Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase | ErrorCode::ReadOnly)
        );
        is_wrong
            || matches!(
                error,
                rusqlite::Error::InvalidColumnType(..) | rusqlite::Error::Utf8Error(..)
            )
    }
}

impl<Reading: DeserializeOwned + Serialize> FileCache<Reading> {
    pub(crate) fn open(path: &Path, method: Method) -> Self {
        let mut cache = Self::unused(method);
        match connect(path) {
            Ok(connection) => cache.connection = Some(connection),
            Err(error) => {
                // As the TypeScript application tells them: it looks for the cache before it makes one.
                let nothing = path
                    .symlink_metadata()
                    .is_err_and(|error| error.kind() == io::ErrorKind::NotFound);
                let trouble = if nothing {
                    CacheTrouble::Unmade
                } else {
                    CacheTrouble::Unreadable
                };
                cache.give_up(path, trouble, &error);
            }
        }
        cache
    }

    /// For a collection that found no file. It makes no cache, but one that is there still has to forget the files before.
    pub(crate) fn open_to_forget(path: &Path, method: Method) -> Self {
        let cache = if path.symlink_metadata().is_ok() {
            Self::open(path, method)
        } else {
            Self::unused(method)
        };
        Self {
            is_needed: false,
            ..cache
        }
    }

    /// Every file is read, and nothing is kept.
    const fn unused(method: Method) -> Self {
        Self {
            connection: None,
            method,
            pending: Vec::new(),
            pending_bytes: 0,
            trouble: None,
            is_needed: true,
            reading: PhantomData,
        }
    }

    /// `None` also where no file was to be read again: then it costs nothing.
    pub(crate) fn trouble(&self) -> Option<CacheTrouble> {
        self.trouble.filter(|_| self.is_needed)
    }

    pub(crate) fn get(&mut self, path: &Path, stamp: Stamp) -> Option<Reading> {
        let path = path.to_str()?;
        match entry_of(self.connection.as_ref()?, path) {
            Ok(found) => {
                let [seal, reading] = found?;
                let is_whole = seal == self.method.seal(path, stamp, &reading);
                is_whole.then(|| serde_json::from_slice(&reading).ok()).flatten()
            }
            Err(error) => {
                self.fail(CacheTrouble::Unreadable, error);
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
            && let Err(error) = write(connection, &pending)
        {
            self.fail(CacheTrouble::Unwritable, error);
        }
    }

    /// Saves what is left, and forgets the files that `is_gone` says will not come back.
    pub(crate) fn finish(&mut self, is_gone: impl Fn(&Path) -> bool) {
        self.save();
        if let Some(connection) = &mut self.connection
            && let Err(error) = forget(connection, is_gone)
        {
            self.fail(CacheTrouble::Unwritable, error);
        }
    }

    fn fail(&mut self, trouble: CacheTrouble, error: rusqlite::Error) {
        // Closed before anybody else opens the file.
        let path = self.connection.take().and_then(|open| open.path().map(PathBuf::from));
        self.give_up(&path.unwrap_or_default(), trouble, &error.into());
    }

    /// The database is asked nothing more. A damaged one would stay so for ever, so it is emptied once, and holds what is read
    /// from now on.
    fn give_up(&mut self, path: &Path, trouble: CacheTrouble, error: &CacheError) {
        self.pending = Vec::new();
        self.pending_bytes = 0;
        if self.trouble.is_none() && error.is_damage() {
            self.connection = emptied(path).ok();
        }
        self.trouble.get_or_insert(trouble);
    }
}

fn connect(path: &Path) -> Result<Connection, CacheError> {
    ensure_private_directory(path.parent().ok_or(CacheError::Unsafe)?)?;
    make_unless_there(path)?;
    let mut connection = open(&database_path(path)?)?;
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

fn open(path: &Path) -> Result<Connection, rusqlite::Error> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let connection = Connection::open_with_flags(path, flags)?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    // What is forgotten leaves nothing in the file.
    connection.pragma_update(None, "secure_delete", true)?;
    Ok(connection)
}

/// Makes a damaged cache a new one. SQLite does it in the file itself, under its locks, so another process may have it open.
///
/// Whose it is cannot be asked of the database any more, so the start of the file has to say it.
fn emptied(path: &Path) -> Result<Connection, CacheError> {
    let path = database_path(path)?;
    let mut header = [0; HEADER_BYTES];
    OpenFile::open(&path, u64::MAX)?.file.read_exact(&mut header)?;
    if !is_own(&header) {
        return Err(CacheError::Foreign);
    }
    std::fs::set_permissions(&path, Permissions::from_mode(0o600))?;
    let connection = open(&path)?;
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_RESET_DATABASE, true)?;
    connection.execute_batch("VACUUM")?;
    drop(connection);
    connect(&path)
}

/// Whether a database with this start is a cache that this program or an older one made. The places of the numbers are the
/// ones of the file format of SQLite.
///
/// One with a write-ahead log may say something newer there, and a cache has none.
fn is_own(header: &[u8; HEADER_BYTES]) -> bool {
    let number = |at: usize| {
        let bytes = header.get(at..at + 4)?;
        Some(i64::from(i32::from_be_bytes(bytes.try_into().ok()?)))
    };
    let (layout, owner) = (number(60), number(68));
    let has_log = header.get(18..20) == Some(&[2, 2]);
    header.starts_with(b"SQLite format 3\0")
        && !has_log
        && owner == Some(OWNER)
        && layout.is_some_and(|layout| layout <= LAYOUT)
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
    match OpenOptions::new().write(true).create_new(true).mode(0o600).open(path) {
        // Maybe by another process that starts at the same moment.
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        made => drop(made?),
    }
    let metadata = path.symlink_metadata()?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(CacheError::Unsafe);
    }
    Ok(())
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
    use std::os::unix::fs::symlink;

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
    fn what_is_forgotten_leaves_nothing_in_the_file() {
        let kept = Kept::new();
        let holds_it = || {
            let bytes = std::fs::read(kept.place.path().join("cache.sqlite")).unwrap();
            bytes.windows(13).any(|part| part == b"what was read")
        };
        assert!(holds_it());
        kept.open(1, LIMITS, "Europe/Paris").finish(|_| true);
        assert!(!holds_it());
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
    fn a_damaged_cache_is_told_once_and_then_helps_again() {
        // Enough for several pages, of which only some are damaged.
        let paths: Vec<PathBuf> = (0..200).map(|index| PathBuf::from(format!("/{index}"))).collect();
        let long = "what was read ".repeat(100);
        type Damage = dyn Fn(&mut Vec<u8>);
        let damages: [(&str, &Damage); 5] = [
            ("all but the header", &|bytes| bytes[100..].fill(b'x')),
            ("cut", &|bytes| bytes.truncate(bytes.len() / 2)),
            ("the first page", &|bytes| bytes[100..4096].fill(0)),
            ("the later pages", &|bytes| bytes[8192..].fill(b'x')),
            // It is no database any more.
            ("the size of the pages", &|bytes| bytes[16] = 0xff),
        ];
        for (name, damage) in damages {
            let kept = Kept {
                place: TempDir::new().unwrap(),
            };
            let path = kept.place.path().join("cache.sqlite");
            let pass = || {
                let mut cache = kept.open(1, LIMITS, "Europe/Paris");
                let missing: Vec<&PathBuf> = paths.iter().filter(|path| cache.get(path, STAMP).is_none()).collect();
                missing.iter().for_each(|path| cache.keep(path, STAMP, &long));
                cache.finish(|_| false);
                (missing.len(), cache.trouble().is_some())
            };
            assert_eq!((pass(), pass()), ((200, false), (0, false)));
            let mut bytes = std::fs::read(&path).unwrap();
            damage(&mut bytes);
            std::fs::write(&path, &bytes).unwrap();
            assert!(pass().1, "{name}");
            assert!(!pass().1, "{name}");
            assert_eq!(pass(), (0, false), "{name}");
            assert_eq!(mode_of(&path), 0o600);
        }
    }

    /// The index is not asked when a file is looked for, so only the end of a pass meets such a path.
    #[test]
    fn a_path_that_is_no_text_is_damage() {
        let kept = Kept::new();
        let store = Connection::open(kept.place.path().join("cache.sqlite")).unwrap();
        store
            .execute("INSERT INTO readings VALUES (CAST(x'2fff' AS TEXT), x'', x'')", ())
            .unwrap();
        for trouble in [Some(CacheTrouble::Unwritable), None] {
            let mut cache = kept.open(1, LIMITS, "Europe/Paris");
            cache.finish(|_| false);
            assert_eq!(cache.trouble(), trouble);
        }
    }

    /// What it has is still found, so nothing is wrong until something new is kept.
    #[test]
    fn a_format_that_may_only_be_read_is_damage() {
        let kept = Kept::new();
        let path = kept.place.path().join("cache.sqlite");
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[18] = 9;
        std::fs::write(&path, &bytes).unwrap();
        for trouble in [Some(CacheTrouble::Unwritable), None] {
            assert_eq!(kept.has(1, LIMITS, "Europe/Paris"), trouble.is_some());
            let mut cache = kept.open(1, LIMITS, "Europe/Paris");
            cache.keep(Path::new("/two"), STAMP, &"again".to_owned());
            cache.save();
            assert_eq!(cache.trouble(), trouble);
        }
    }

    #[test]
    fn a_cache_is_emptied_once_in_a_pass() {
        let kept = Kept::new();
        let path = kept.place.path().join("cache.sqlite");
        // Past what says whose it is, so that nothing SQLite remembers of the file holds.
        let damage = || {
            let mut bytes = std::fs::read(&path).unwrap();
            bytes[72..].fill(b'x');
            bytes[24..28].fill(b'x');
            std::fs::write(&path, &bytes).unwrap();
            bytes
        };
        damage();
        let mut cache = kept.open(1, LIMITS, "Europe/Paris");
        assert_eq!(cache.trouble(), Some(CacheTrouble::Unreadable));
        assert!(cache.connection.is_some());
        let damaged = damage();
        cache.keep(Path::new("/one"), STAMP, &"again".to_owned());
        cache.save();
        assert!(cache.connection.is_none());
        assert_eq!(std::fs::read(&path).unwrap(), damaged);
        // What went wrong first is what is told.
        assert_eq!(cache.trouble(), Some(CacheTrouble::Unreadable));
        assert!(kept.open(1, LIMITS, "Europe/Paris").connection.is_some());
    }

    #[test]
    fn what_the_table_does_not_take_is_damage() {
        let kept = Kept::new();
        let path = kept.place.path().join("cache.sqlite");
        let loose = "CREATE TABLE loose AS SELECT path, 'text' AS seal, reading FROM readings;
                     DROP TABLE readings; ALTER TABLE loose RENAME TO readings";
        Connection::open(&path).unwrap().execute_batch(loose).unwrap();
        for trouble in [Some(CacheTrouble::Unreadable), None] {
            let mut cache = kept.open(1, LIMITS, "Europe/Paris");
            assert_eq!(cache.get(Path::new("/one"), STAMP), None);
            assert_eq!(cache.trouble(), trouble);
        }
    }

    #[test]
    fn a_damaged_database_that_may_be_of_somebody_else_is_left_as_it_is() {
        for (is_ours, pragma) in [
            (true, "PRAGMA user_version = 1".to_owned()),
            (false, "PRAGMA application_id = 7".to_owned()),
            (false, format!("PRAGMA user_version = {}", LAYOUT + 1)),
        ] {
            let kept = Kept::new();
            let path = kept.place.path().join("cache.sqlite");
            Connection::open(&path).unwrap().execute_batch(&pragma).unwrap();
            let mut bytes = std::fs::read(&path).unwrap();
            bytes[100..].fill(b'x');
            std::fs::write(&path, &bytes).unwrap();
            for _ in 0..2 {
                let mut cache = kept.open(1, LIMITS, "Europe/Paris");
                cache.keep(Path::new("/two"), STAMP, &"what was read".to_owned());
                cache.finish(|_| true);
            }
            let is_same = std::fs::read(&path).unwrap() == bytes;
            assert_eq!(is_same, !is_ours, "{pragma}");
            assert_eq!(kept.open(1, LIMITS, "Europe/Paris").trouble().is_none(), is_ours);
        }
        // What only its start says is not enough: it is no database, or something newer may be in the file beside it.
        for start in [&b"x"[..], b"SQLite format 3\0\x10\0\x02\x02"] {
            let kept = Kept::new();
            let path = kept.place.path().join("cache.sqlite");
            let mut bytes = std::fs::read(&path).unwrap();
            bytes[100..].fill(b'x');
            bytes[..start.len()].copy_from_slice(start);
            std::fs::write(&path, &bytes).unwrap();
            let cache = kept.open(1, LIMITS, "Europe/Paris");
            assert_eq!(cache.trouble(), Some(CacheTrouble::Unreadable));
            assert!(cache.connection.is_none());
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
        }
    }

    #[test]
    fn a_cache_that_cannot_be_written_to_keeps_what_it_has() {
        let kept = Kept::new();
        let store = Connection::open(kept.place.path().join("cache.sqlite")).unwrap();
        let refusal = "CREATE TRIGGER full BEFORE INSERT ON readings BEGIN SELECT RAISE(ABORT, 'full'); END";
        store.execute_batch(refusal).unwrap();
        let mut cache = kept.open(1, LIMITS, "Europe/Paris");
        cache.keep(Path::new("/two"), STAMP, &"what was read".to_owned());
        cache.save();
        assert_eq!(cache.trouble(), Some(CacheTrouble::Unwritable));
        assert!(kept.has(1, LIMITS, "Europe/Paris"));
    }

    #[test]
    fn a_cache_that_another_process_writes_to_is_not_damaged() {
        let kept = Kept::new();
        let path = kept.place.path().join("cache.sqlite");
        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let connection = Connection::open(&path).unwrap();
        connection.busy_timeout(Duration::ZERO).unwrap();
        let error = layout_of(&connection).unwrap_err();
        assert!(matches!(&error, CacheError::Database(_)));
        assert!(!error.is_damage());
    }

    #[test]
    fn one_that_cannot_be_made_is_not_one_that_cannot_be_read() {
        let method = || Method::new(1, LIMITS, &TimeZone::UTC);
        let place = TempDir::new().unwrap();
        let at = |name: &str| place.path().join(name);
        std::fs::write(at("file"), "").unwrap();
        std::fs::create_dir_all(at("directory/cache.sqlite")).unwrap();
        symlink(at("nowhere"), at("lost")).unwrap();
        symlink(at("loop"), at("loop")).unwrap();
        // Only where nothing is in the way of looking for one.
        for (directory, trouble) in [
            ("lost", CacheTrouble::Unmade),
            ("file", CacheTrouble::Unreadable),
            ("loop", CacheTrouble::Unreadable),
            ("directory", CacheTrouble::Unreadable),
        ] {
            let cache = FileCache::<String>::open(&at(directory).join("cache.sqlite"), method());
            assert_eq!(cache.trouble(), Some(trouble), "{directory}");
        }
    }

    /// What is written to it would land in the file of somebody else too, and so would its mode.
    #[test]
    fn a_cache_with_another_name_is_not_used() {
        let kept = Kept::new();
        let at = |name: &str| kept.place.path().join(name);
        std::fs::hard_link(at("cache.sqlite"), at("other")).unwrap();
        std::fs::set_permissions(at("other"), Permissions::from_mode(0o644)).unwrap();
        let before = std::fs::read(at("other")).unwrap();
        let mut cache = kept.open(1, LIMITS, "Europe/Paris");
        assert_eq!(cache.trouble(), Some(CacheTrouble::Unreadable));
        assert_eq!(cache.get(Path::new("/one"), STAMP), None);
        cache.keep(Path::new("/two"), STAMP, &"what was read".to_owned());
        cache.finish(|_| true);
        assert_eq!(std::fs::read(at("other")).unwrap(), before);
        assert_eq!(mode_of(&at("other")), 0o644);

        std::fs::remove_file(at("other")).unwrap();
        assert!(kept.has(1, LIMITS, "Europe/Paris"));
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
