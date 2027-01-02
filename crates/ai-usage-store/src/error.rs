//! Why the usage database could not be read or written.

use std::path::{Path, PathBuf};

use rusqlite::ErrorCode;

use crate::private_files::PrivateFileError;

/// The closed set of reasons other programs may act on. [`StoreErrorReason::as_str`] is the name they are sent.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum StoreErrorReason {
    /// Another connection held the database for longer than the wait.
    Busy,
    /// The file is no database, or not one this version can trust: damaged, altered, or open to other users.
    Corrupt,
    InvalidInput,
    MachineUnavailable,
    MigrationFailure,
    PreviewStale,
    PreviewUnavailable,
    RevisionExpired,
    RevisionUnavailable,
    SchemaTooNew,
    SchemaTooOld,
    SelfImport,
    StorageFailure,
    StoreMissing,
}

impl StoreErrorReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Busy => "busy",
            Self::Corrupt => "corrupt",
            Self::InvalidInput => "invalid-input",
            Self::MachineUnavailable => "machine-unavailable",
            Self::MigrationFailure => "migration-failure",
            Self::PreviewStale => "preview-stale",
            Self::PreviewUnavailable => "preview-unavailable",
            Self::RevisionExpired => "revision-expired",
            Self::RevisionUnavailable => "revision-unavailable",
            Self::SchemaTooNew => "schema-too-new",
            Self::SchemaTooOld => "schema-too-old",
            Self::SelfImport => "self-import",
            Self::StorageFailure => "storage-failure",
            Self::StoreMissing => "store-missing",
        }
    }
}

/// Column decoders identify a stored field without including the store path or the value.
#[derive(Debug, thiserror::Error)]
#[error("{operation}{}: {failure}", location(.path, .failure))]
pub struct StoreError {
    operation: &'static str,
    path: PathBuf,
    reason: StoreErrorReason,
    #[source]
    failure: StoreFailure,
}

fn location(path: &Path, failure: &StoreFailure) -> String {
    match failure {
        StoreFailure::Stated {
            operation:
                Some(
                    "decodeReviewAttempt"
                    | "decodeDelegationJob"
                    | "decodeDelegationEvaluation"
                    | "readDelegationQualification",
                ),
            reason: StoreErrorReason::Corrupt,
            ..
        } => String::new(),
        StoreFailure::Sqlite(_) | StoreFailure::PrivateFile(_) | StoreFailure::Stated { .. } => {
            format!(" {}", path.display())
        }
    }
}

/// What went wrong inside an operation, before the operation and its store are named.
#[derive(Debug, thiserror::Error)]
pub enum StoreFailure {
    #[error("{}", sqlite_message(.0))]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    PrivateFile(#[from] PrivateFileError),
    #[error("{message}")]
    Stated {
        reason: StoreErrorReason,
        message: String,
        /// The operation inside another one that failed. The text of the error names it, and not the one around it.
        operation: Option<&'static str>,
    },
}

impl StoreFailure {
    pub fn stated(reason: StoreErrorReason, message: impl Into<String>) -> Self {
        Self::Stated {
            reason,
            message: message.into(),
            operation: None,
        }
    }

    /// A stored value that no supported version writes. The message names the column, never the value.
    pub fn corrupt(message: impl Into<String>) -> Self {
        Self::stated(StoreErrorReason::Corrupt, message)
    }

    /// The reason of a failure met while reading: contention and damage are told apart from the rest.
    pub fn reason_of_read(&self) -> StoreErrorReason {
        match self {
            Self::Sqlite(error) if is_of_another_type(error) => StoreErrorReason::Corrupt,
            Self::Sqlite(error) => match error.sqlite_error_code() {
                Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => StoreErrorReason::Busy,
                Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => StoreErrorReason::Corrupt,
                // A function that reads a stored JSON says so without a code of its own.
                _ if sqlite_message(error).contains("malformed JSON") => StoreErrorReason::Corrupt,
                _ => StoreErrorReason::StorageFailure,
            },
            Self::PrivateFile(error) if error.is_unsafe() => StoreErrorReason::Corrupt,
            Self::PrivateFile(_) => StoreErrorReason::StorageFailure,
            Self::Stated { reason, .. } => *reason,
        }
    }

    /// The reason of a failure met while writing: what SQLite or the host refuses is a storage failure.
    pub fn reason_of_write(&self) -> StoreErrorReason {
        match self {
            Self::Sqlite(_) | Self::PrivateFile(_) => StoreErrorReason::StorageFailure,
            Self::Stated { reason, .. } => *reason,
        }
    }
}

impl StoreError {
    pub fn new(operation: &'static str, path: &Path, reason: StoreErrorReason, failure: StoreFailure) -> Self {
        let named = match failure {
            StoreFailure::Stated { operation, .. } => operation,
            StoreFailure::Sqlite(_) | StoreFailure::PrivateFile(_) => None,
        };
        Self {
            operation: named.unwrap_or(operation),
            path: path.to_path_buf(),
            reason,
            failure,
        }
    }

    pub fn reading(operation: &'static str, path: &Path, failure: impl Into<StoreFailure>) -> Self {
        let failure = failure.into();
        Self::new(operation, path, failure.reason_of_read(), failure)
    }

    pub fn writing(operation: &'static str, path: &Path, failure: impl Into<StoreFailure>) -> Self {
        let failure = failure.into();
        Self::new(operation, path, failure.reason_of_write(), failure)
    }

    pub fn reason(&self) -> StoreErrorReason {
        self.reason
    }

    pub fn operation(&self) -> &'static str {
        self.operation
    }

    /// What SQLite answered, by the name that it has for that: whether the disk is full, or somebody else writes. Its text
    /// can hold a path or what is stored, and a reason of this version is too coarse to act on.
    pub fn sqlite_code(&self) -> Option<&'static str> {
        match &self.failure {
            StoreFailure::Sqlite(error) => error.sqlite_error_code().map(name_of),
            StoreFailure::PrivateFile(_) | StoreFailure::Stated { .. } => None,
        }
    }
}

fn name_of(code: ErrorCode) -> &'static str {
    match code {
        ErrorCode::InternalMalfunction => "SQLITE_INTERNAL",
        ErrorCode::PermissionDenied => "SQLITE_PERM",
        ErrorCode::OperationAborted => "SQLITE_ABORT",
        ErrorCode::DatabaseBusy => "SQLITE_BUSY",
        ErrorCode::DatabaseLocked => "SQLITE_LOCKED",
        ErrorCode::OutOfMemory => "SQLITE_NOMEM",
        ErrorCode::ReadOnly => "SQLITE_READONLY",
        ErrorCode::OperationInterrupted => "SQLITE_INTERRUPT",
        ErrorCode::SystemIoFailure => "SQLITE_IOERR",
        ErrorCode::DatabaseCorrupt => "SQLITE_CORRUPT",
        ErrorCode::NotFound => "SQLITE_NOTFOUND",
        ErrorCode::DiskFull => "SQLITE_FULL",
        ErrorCode::CannotOpen => "SQLITE_CANTOPEN",
        ErrorCode::FileLockingProtocolFailed => "SQLITE_PROTOCOL",
        ErrorCode::SchemaChanged => "SQLITE_SCHEMA",
        ErrorCode::TooBig => "SQLITE_TOOBIG",
        ErrorCode::ConstraintViolation => "SQLITE_CONSTRAINT",
        ErrorCode::TypeMismatch => "SQLITE_MISMATCH",
        ErrorCode::ApiMisuse => "SQLITE_MISUSE",
        ErrorCode::NoLargeFileSupport => "SQLITE_NOLFS",
        ErrorCode::AuthorizationForStatementDenied => "SQLITE_AUTH",
        ErrorCode::ParameterOutOfRange => "SQLITE_RANGE",
        ErrorCode::NotADatabase => "SQLITE_NOTADB",
        ErrorCode::Unknown | _ => "SQLITE_ERROR",
    }
}

/// What SQLite says, without the statement that rusqlite adds to it.
fn sqlite_message(error: &rusqlite::Error) -> String {
    if let rusqlite::Error::SqliteFailure(_, Some(message)) | rusqlite::Error::SqlInputError { msg: message, .. } =
        error
    {
        return message.clone();
    }
    error.to_string()
}

/// Whether a column held a value of another type than every supported version writes there.
fn is_of_another_type(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::InvalidColumnType(..)
            | rusqlite::Error::FromSqlConversionFailure(..)
            | rusqlite::Error::IntegralValueOutOfRange(..)
            | rusqlite::Error::Utf8Error(..)
    )
}

#[cfg(test)]
mod tests {
    use rusqlite::{Connection, OpenFlags};

    use super::*;

    #[test]
    fn what_sqlite_refuses_has_its_name_and_nothing_of_its_text() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("usage.sqlite");
        let holds_it = Connection::open(&path).unwrap();
        holds_it
            .execute_batch(
                "CREATE TABLE notes (note TEXT UNIQUE); INSERT INTO notes VALUES ('whisper'); BEGIN IMMEDIATE",
            )
            .unwrap();
        let other = directory.path().join("other.sqlite");
        std::fs::write(&other, "whisper ".repeat(1000)).unwrap();
        let says_so = "CREATE TABLE notes (note TEXT UNIQUE); INSERT INTO notes VALUES ('whisper');
            CREATE TRIGGER refuse BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'whisper'); END;";
        for (expected, place, prepared, refused) in [
            ("SQLITE_BUSY", &path, "PRAGMA busy_timeout = 0", "DELETE FROM notes"),
            ("SQLITE_NOTADB", &other, "", "DELETE FROM notes"),
            (
                "SQLITE_FULL",
                &directory.path().join("full.sqlite"),
                "CREATE TABLE notes (note TEXT); PRAGMA max_page_count = 2",
                "INSERT INTO notes VALUES (zeroblob(100000))",
            ),
            (
                "SQLITE_READONLY",
                &directory.path().join("closed.sqlite"),
                "CREATE TABLE notes (note TEXT); PRAGMA query_only = 1",
                "INSERT INTO notes VALUES ('whisper')",
            ),
            (
                "SQLITE_CONSTRAINT",
                &directory.path().join("told.sqlite"),
                says_so,
                "DELETE FROM notes",
            ),
        ] {
            let store = Connection::open(place).unwrap();
            store.execute_batch(prepared).unwrap();
            let error = StoreError::writing("writeNotes", place, store.execute_batch(refused).unwrap_err());
            let told = (error.operation(), error.reason(), error.sqlite_code());
            assert_eq!(told, ("writeNotes", StoreErrorReason::StorageFailure, Some(expected)));
        }
        let missing = directory.path().join("missing.sqlite");
        let unopened = Connection::open_with_flags(&missing, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap_err();
        let unopened = StoreError::writing("writeNotes", &missing, unopened);
        assert_eq!(unopened.sqlite_code(), Some("SQLITE_CANTOPEN"));
        let stated = StoreFailure::stated(StoreErrorReason::StorageFailure, "whisper");
        assert_eq!(StoreError::writing("writeNotes", &path, stated).sqlite_code(), None);
    }
}
