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
