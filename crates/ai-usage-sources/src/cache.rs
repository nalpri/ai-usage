//! What was read of each history file, kept until the file changes. It saves time and nothing else: a cache that cannot
//! be used makes a collection longer, and never another one.
//!
//! An entry is found by the path of its file, and holds only while the file has the size and the date it had when it was
//! read. A program that writes to a file and gives it back both is not noticed; none of the harnesses does.

use std::collections::HashSet;
use std::fs::{OpenOptions, Permissions};
use std::io;
use std::marker::PhantomData;
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_config::private_files::ensure_private_directory;
use rusqlite::{Connection, OpenFlags, OptionalExtension as _, params};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::input::Stamp;

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
/// What is read is saved while the collection goes on, so one that is stopped goes on from there.
const BATCH_BYTES: usize = 4 * 1024 * 1024;

pub(crate) struct FileCache<Reading> {
    connection: Option<Connection>,
    pending: Vec<Entry>,
    pending_bytes: usize,
    trouble: Option<CacheTrouble>,
    reading: PhantomData<fn() -> Reading>,
}

struct Entry {
    path: String,
    stamp: Stamp,
    reading: String,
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
}

impl<Reading: DeserializeOwned + Serialize> FileCache<Reading> {
    /// `version` is the one of what a reading holds. The entries of another one are dropped.
    pub(crate) fn open(path: &Path, version: u32) -> Self {
        let connection = connect(path, version);
        Self {
            trouble: connection.is_err().then_some(CacheTrouble::Unreadable),
            connection: connection.ok(),
            pending: Vec::new(),
            pending_bytes: 0,
            reading: PhantomData,
        }
    }

    /// Every file is read, and nothing is kept.
    pub(crate) const fn unused() -> Self {
        Self {
            connection: None,
            pending: Vec::new(),
            pending_bytes: 0,
            trouble: None,
            reading: PhantomData,
        }
    }

    pub(crate) const fn trouble(&self) -> Option<CacheTrouble> {
        self.trouble
    }

    /// An entry that is damaged is none.
    pub(crate) fn get(&mut self, path: &Path, stamp: Stamp) -> Option<Reading> {
        let found = entry_of(self.connection.as_ref()?, path.to_str()?, stamp);
        match found {
            Ok(reading) => serde_json::from_str(&reading?).ok(),
            Err(_) => {
                self.give_up(CacheTrouble::Unreadable);
                None
            }
        }
    }

    pub(crate) fn keep(&mut self, path: &Path, stamp: Stamp, reading: &Reading) {
        let (Some(path), Ok(reading), true) =
            (path.to_str(), serde_json::to_string(reading), self.connection.is_some())
        else {
            return;
        };
        self.pending_bytes += reading.len();
        self.pending.push(Entry {
            path: path.to_owned(),
            stamp,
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

fn connect(path: &Path, version: u32) -> Result<Connection, CacheError> {
    let directory = path.parent().ok_or(CacheError::Unsafe)?;
    ensure_private_directory(directory)?;
    make_private(path)?;
    // SQLite refuses a link anywhere in the path. The directory may be reached through one, the file not.
    let path = directory
        .canonicalize()?
        .join(path.file_name().ok_or(CacheError::Unsafe)?);
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    let found: u32 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if found != version {
        connection.execute_batch(&format!(
            "BEGIN IMMEDIATE;
             DROP TABLE IF EXISTS readings;
             CREATE TABLE readings (
                 path TEXT PRIMARY KEY NOT NULL,
                 size INTEGER NOT NULL,
                 modified INTEGER NOT NULL,
                 reading TEXT NOT NULL
             ) STRICT;
             PRAGMA user_version = {version};
             COMMIT;"
        ))?;
    }
    Ok(connection)
}

/// SQLite gives its journal the mode of the database, so the database has to have it before.
fn make_private(path: &Path) -> Result<(), CacheError> {
    match path.symlink_metadata() {
        Ok(metadata) if !metadata.is_file() || metadata.nlink() != 1 => Err(CacheError::Unsafe),
        Ok(_) => Ok(std::fs::set_permissions(path, Permissions::from_mode(0o600))?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
            Ok(())
        }
        Err(error) => Err(error.into()),
    }
}

fn entry_of(connection: &Connection, path: &str, stamp: Stamp) -> Result<Option<String>, rusqlite::Error> {
    let Ok(size) = i64::try_from(stamp.size) else {
        return Ok(None);
    };
    connection
        .prepare_cached("SELECT reading FROM readings WHERE path = ? AND size = ? AND modified = ?")?
        .query_row(params![path, size, stamp.modified], |row| row.get(0))
        .optional()
}

fn write(connection: &mut Connection, entries: &[Entry]) -> Result<(), rusqlite::Error> {
    if entries.is_empty() {
        return Ok(());
    }
    let transaction = connection.transaction()?;
    for Entry { path, stamp, reading } in entries {
        let size = i64::try_from(stamp.size).unwrap_or(i64::MAX);
        transaction
            .prepare_cached("INSERT OR REPLACE INTO readings (path, size, modified, reading) VALUES (?, ?, ?, ?)")?
            .execute(params![path, size, stamp.modified, reading])?;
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
