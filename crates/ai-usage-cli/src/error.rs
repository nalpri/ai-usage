//! Why a command did not do what it was asked for. The text is what the person reads after `Error: `.

use std::io;

use ai_usage_config::paths::PathsError;
use ai_usage_platform::clock::ClockError;
use ai_usage_platform::event_log::settings::SettingError;
use ai_usage_store::{StoreError, StoreFailure};

use crate::arguments::ArgumentError;
use crate::engine::EngineError;
use crate::quota::refresh::RefreshError;

#[derive(Debug, thiserror::Error)]
pub(crate) enum CliError {
    #[error(transparent)]
    Argument(#[from] ArgumentError),
    #[error(transparent)]
    Clock(#[from] ClockError),
    #[error(transparent)]
    Engine(#[from] EngineError),
    /// The person stopped the program, and knows it.
    #[error("The command was interrupted.")]
    Interrupted,
    #[error(transparent)]
    LogSetting(#[from] SettingError),
    #[error(transparent)]
    Output(#[from] OutputError),
    #[error(transparent)]
    Paths(#[from] PathsError),
    #[error(transparent)]
    Refresh(#[from] RefreshError),
    #[error("The program cannot start: {0}")]
    Runtime(#[source] io::Error),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    StoreFailure(#[from] StoreFailure),
    #[error("The read of the usage store stopped before its end.")]
    UnfinishedRead,
}

/// A document that its reader did not get whole.
#[derive(Debug, thiserror::Error)]
pub(crate) enum OutputError {
    #[error("EPIPE: broken pipe, write")]
    NobodyReads,
    #[error("The output could not be written: {0}")]
    Io(#[source] io::Error),
    #[error("The output could not be made: {0}")]
    Json(#[from] serde_json::Error),
}

impl From<io::Error> for OutputError {
    fn from(error: io::Error) -> Self {
        if error.kind() == io::ErrorKind::BrokenPipe {
            Self::NobodyReads
        } else {
            Self::Io(error)
        }
    }
}
