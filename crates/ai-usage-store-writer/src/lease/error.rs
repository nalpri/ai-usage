use std::io;
use std::path::{Path, PathBuf};

/// Why a lease was not obtained, or not given back.
#[derive(Debug, thiserror::Error)]
pub enum LeaseError {
    /// Another engine holds the lease, or is taking it. Nothing is wrong, and this one must not write.
    #[error("{0}")]
    Contended(String),
    /// Something where the lease is kept is not what an engine leaves there. It is left as it was, for the operator.
    #[error("{message}")]
    Refused {
        message: String,
        #[source]
        cause: Option<Box<LeaseError>>,
    },
    /// Undoing a failure failed too, so files of the lease may remain. A later start reads them for what they are.
    #[error("{message}")]
    NotUndone { message: String, errors: Vec<LeaseError> },
    #[error("{}: {source}", path.display())]
    Io { path: PathBuf, source: io::Error },
}

impl LeaseError {
    pub(super) fn refused(message: impl Into<String>) -> Self {
        Self::Refused {
            message: message.into(),
            cause: None,
        }
    }

    pub(super) fn because(self, message: impl Into<String>) -> Self {
        Self::Refused {
            message: message.into(),
            cause: Some(Box::new(self)),
        }
    }

    pub(super) fn not_undone(self, message: impl Into<String>, second: Self) -> Self {
        Self::NotUndone {
            message: message.into(),
            errors: vec![self, second],
        }
    }

    pub(super) fn io(path: &Path, source: io::Error) -> Self {
        Self::Io {
            path: path.to_path_buf(),
            source,
        }
    }
}
