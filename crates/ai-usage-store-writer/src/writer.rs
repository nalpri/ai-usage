//! The connection that changes a store.

use std::convert::Infallible;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_platform::clock::Clock;
use ai_usage_store::private_files::{self, StoreIdentity};
use ai_usage_store::schema::version_of;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, use_memory_for_sorts};
use rusqlite::{Connection, ErrorCode, Transaction, TransactionBehavior};

use crate::{backup, migration, private_store};

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
/// A report is written row by row, so its pages can leave the memory before the end. With half of this, some are written
/// twice.
const PAGE_CACHE_KIB: i64 = 16_384;
const OPEN: &str = "openUsageStoreWriter";
const QUIESCE: &str = "quiesceUsageStoreForShutdown";

/// An open store that may be changed. The process that opens one holds the [`WriterLease`](crate::WriterLease) of the
/// store: SQLite keeps two writers from mixing their transactions, not from undoing each other's work.
///
/// It calls SQLite directly, so an async caller uses it on a blocking thread.
#[derive(Debug)]
pub struct StoreWriter {
    connection: Connection,
    path: PathBuf,
    held: StoreIdentity,
}

/// The files that a [`StoreWriter`] has open.
#[derive(Clone, Debug)]
pub(crate) struct HeldFiles {
    path: PathBuf,
    held: StoreIdentity,
}

impl HeldFiles {
    /// Whether they are still what the path of the store names. Another program could not open them otherwise.
    pub(crate) fn are_held(&self) -> bool {
        private_files::absolute(&self.path).is_ok_and(|path| private_files::require_held(&path, self.held).is_ok())
    }
}

impl StoreWriter {
    /// Opens the store, and makes it when there is none: the directory with mode 0700, the files with mode 0600, and the
    /// schema of this version. A newer store is refused.
    ///
    /// An older store is brought to this version, all of it or nothing, and there is no way back. A copy of the store as
    /// it was is made first, in `backups/pre-migration` beside it: without one, the store is left as it is and refused.
    pub fn open(path: &Path, clock: &Clock) -> Result<Self, StoreError> {
        let storage = |failure: StoreFailure| StoreError::writing(OPEN, path, failure);
        let database = private_files::absolute(path).map_err(|error| storage(error.into()))?;
        let (mut connection, held) = hold(&database).map_err(storage)?;
        let now = clock.now();
        let is_changed = migration::migrate(&mut connection, now, |changed_by| {
            backup::snapshot_before_migration(&database, held, changed_by, now)
        })
        .map_err(|failure| {
            let reason = reason_of_migration(&failure);
            StoreError::new(OPEN, path, reason, failure)
        })?;
        if is_changed {
            // Does what it can without waiting for a reader. What remains goes with a later checkpoint.
            connection
                .query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()))
                .map_err(|error| storage(error.into()))?;
        }
        private_store::prepare(&database).map_err(|error| storage(error.into()))?;
        Ok(Self {
            connection,
            path: path.to_path_buf(),
            held,
        })
    }

    pub(crate) fn files(&self) -> HeldFiles {
        HeldFiles {
            path: self.path.clone(),
            held: self.held,
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Runs one write transaction: all of it is stored, or none of it. The transaction takes the write lock at once, so
    /// what `write` reads cannot change before it writes.
    pub fn transaction<T>(
        &mut self,
        operation: &'static str,
        write: impl FnOnce(&Transaction<'_>) -> Result<T, StoreFailure>,
    ) -> Result<T, StoreError> {
        let written = self.transaction_unless_given_up(operation, |transaction| {
            write(transaction).map(ControlFlow::<Infallible, T>::Continue)
        })?;
        match written {
            ControlFlow::Continue(value) => Ok(value),
            ControlFlow::Break(never) => match never {},
        }
    }

    /// A [`Self::transaction`] that `write` can end without a failure, and then nothing of it is stored.
    pub(crate) fn transaction_unless_given_up<T, Reason>(
        &mut self,
        operation: &'static str,
        write: impl FnOnce(&Transaction<'_>) -> Result<ControlFlow<Reason, T>, StoreFailure>,
    ) -> Result<ControlFlow<Reason, T>, StoreError> {
        let Self { connection, path, .. } = self;
        let attempt = || {
            let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let written = write(&transaction)?;
            if written.is_continue() {
                transaction.commit()?;
            } else {
                transaction.rollback()?;
            }
            Ok(written)
        };
        attempt().map_err(|failure: StoreFailure| StoreError::writing(operation, path, failure))
    }

    /// Runs what SQLite refuses to do in a transaction.
    pub(crate) fn outside_a_transaction<T>(
        &mut self,
        operation: &'static str,
        work: impl FnOnce(&Connection) -> Result<T, StoreFailure>,
    ) -> Result<T, StoreError> {
        // A statement left open would stop it.
        self.connection.flush_prepared_statement_cache();
        work(&self.connection).map_err(|failure| StoreError::writing(operation, &self.path, failure))
    }

    /// Gives back the memory of the pages that were read and written. SQLite keeps as many as the largest transaction
    /// used, and a store that is open for days seldom has one as large.
    pub fn release_memory(&mut self) -> Result<(), StoreError> {
        self.outside_a_transaction("releaseMemory", |connection| {
            Ok(connection.execute_batch("PRAGMA shrink_memory")?)
        })
    }

    /// Closes the store as one file without a write-ahead log, which a copy or a backup of the host can take whole.
    pub fn quiesce(self) -> Result<(), StoreError> {
        let Self { connection, path, .. } = self;
        let quiesce = || {
            connection.flush_prepared_statement_cache();
            connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
            let mode: String = connection.query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))?;
            if mode == "delete" {
                Ok(())
            } else {
                Err(StoreFailure::stated(
                    StoreErrorReason::StorageFailure,
                    "SQLite did not enter DELETE journal mode during store quiescence",
                ))
            }
        };
        quiesce().map_err(|failure| StoreError::writing(QUIESCE, &path, failure))
    }
}

/// Opens the store, and tells which files the connection has from now on, whatever comes to their path.
pub(crate) fn hold(database: &Path) -> Result<(Connection, StoreIdentity), StoreFailure> {
    private_store::prepare(database)?;
    let held = private_files::identity_of(database)?;
    let connection = connect(database)?;
    // The first read opens the write-ahead log.
    version_of(&connection)?;
    private_files::require_held(database, held)?;
    Ok((connection, held))
}

fn connect(path: &Path) -> Result<Connection, rusqlite::Error> {
    let connection = Connection::open(path)?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    let mode: String = connection.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if mode != "wal" {
        connection.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    }
    // A power loss can take the last commits with it, and never damages the file. What the harnesses still hold is
    // collected again; an operator's command of the last moments is lost (ADR 0094).
    connection.pragma_update(None, "synchronous", "NORMAL")?;
    use_memory_for_sorts(&connection)?;
    connection.pragma_update(None, "cache_size", -PAGE_CACHE_KIB)?;
    connection.pragma_update(None, "foreign_keys", true)?;
    Ok(connection)
}

/// Waiting in vain for another writer is no fault of the migration. Whatever else stops one is.
fn reason_of_migration(failure: &StoreFailure) -> StoreErrorReason {
    match failure {
        StoreFailure::Stated { reason, .. } => *reason,
        StoreFailure::Sqlite(error)
            if matches!(
                error.sqlite_error_code(),
                Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
            ) =>
        {
            StoreErrorReason::StorageFailure
        }
        StoreFailure::Sqlite(_) | StoreFailure::PrivateFile(_) => StoreErrorReason::MigrationFailure,
    }
}
