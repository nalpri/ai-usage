//! One request, one connection, one state of the database.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::error::{StoreError, StoreErrorReason, StoreFailure};
use crate::private_files::{self, PrivateFileError};
use crate::schema;

const BUSY_TIMEOUT: Duration = Duration::from_secs(1);
const OPEN: &str = "openUsageStoreReader";

/// How many steps of its programs SQLite takes between two looks at whether its work is still wanted.
const STEPS_BETWEEN_LOOKS: i32 = 10_000;

/// Reports sort tens of megabytes. With this cache and temporary tables in memory, no sort spills to the disk.
const PAGE_CACHE_KIB: i64 = 65_536;

/// What a connection that only reads keeps of the store. Several of them read at once, and the system keeps the file in
/// memory too: with more, a server takes hundreds of megabytes and is not faster.
const READ_CACHE_KIB: i64 = 8192;

/// A read-only connection to a store, inside one transaction: every read of the snapshot sees the same state, whatever
/// a writer commits meanwhile. Dropping it ends the transaction and closes the connection.
///
/// It never changes the database: it creates, migrates, repairs and checkpoints none. SQLite itself may make two files
/// beside a store that is in WAL mode and lacks them, an empty `-wal` and the `-shm` of its locks, private as the store
/// is. The reader of the TypeScript application does the same.
///
/// It calls SQLite directly, so an async caller opens and uses it on a blocking thread. It holds back the writer's
/// checkpoints, so keep it for one bounded request.
#[derive(Debug)]
pub struct StoreSnapshot {
    connection: Connection,
    path: PathBuf,
}

impl StoreSnapshot {
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        Self::open_validated(path)
            .map(|connection| Self {
                connection,
                path: path.to_path_buf(),
            })
            .map_err(|failure| StoreError::reading(OPEN, path, failure))
    }

    /// Runs one read. A failure of SQLite inside it, or one the read states itself, comes out with the operation and
    /// the store named and its reason told.
    pub fn read<T>(
        &self,
        operation: &'static str,
        read: impl FnOnce(&Connection) -> Result<T, StoreFailure>,
    ) -> Result<T, StoreError> {
        read(&self.connection).map_err(|failure| StoreError::reading(operation, &self.path, failure))
    }

    /// Makes a read fail soon after `is_unwanted` begins to say so, and each one after it.
    pub fn interrupt_when(&mut self, is_unwanted: impl FnMut() -> bool + Send + 'static) -> Result<(), StoreError> {
        self.connection
            .progress_handler(STEPS_BETWEEN_LOOKS, Some(is_unwanted))
            .map_err(|error| StoreError::reading(OPEN, &self.path, StoreFailure::Sqlite(error)))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn open_validated(path: &Path) -> Result<Connection, StoreFailure> {
        let connection = connect_read_only(path)?;
        connection.pragma_update(None, "query_only", true)?;
        connection.execute_batch("BEGIN")?;
        schema::require_readable(&connection)?;
        Ok(connection)
    }
}

/// Fails with `store-missing` when there is no store.
pub fn require_present(path: &Path) -> Result<(), StoreFailure> {
    if private_files::metadata_of(path)?.is_some() {
        return Ok(());
    }
    Err(StoreFailure::stated(
        StoreErrorReason::StoreMissing,
        "Usage store does not exist",
    ))
}

/// Opens a store that may have any version, for a backup. Everything else reads through a [`StoreSnapshot`].
pub fn connect_read_only(path: &Path) -> Result<Connection, StoreFailure> {
    require_present(path)?;
    let path = &private_files::absolute(path)?;
    let identity = private_files::inspect(path)?;
    let connection = Connection::open_with_flags(
        canonical_path(path)?,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    use_memory_for_sorts(&connection)?;
    connection.pragma_update(None, "cache_size", -READ_CACHE_KIB)?;
    connection.pragma_update(None, "foreign_keys", true)?;
    private_files::require_unchanged(path, identity)?;
    Ok(connection)
}

pub fn use_memory_for_sorts(connection: &Connection) -> Result<(), rusqlite::Error> {
    connection.pragma_update(None, "cache_size", -PAGE_CACHE_KIB)?;
    connection.pragma_update(None, "temp_store", "MEMORY")
}

/// SQLite refuses a link anywhere in the path it is given. The directory may be reached through one, the file not.
fn canonical_path(path: &Path) -> Result<PathBuf, PrivateFileError> {
    let (Some(directory), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(PrivateFileError::DatabaseUnavailable);
    };
    let directory = directory
        .canonicalize()
        .map_err(|error| PrivateFileError::io(directory, error))?;
    Ok(directory.join(name))
}
