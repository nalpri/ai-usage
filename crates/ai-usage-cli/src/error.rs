//! Why a command did not do what it was asked for. The text is what the person reads after `Error: `.

use std::io;

use ai_usage_config::paths::PathsError;
use ai_usage_platform::clock::ClockError;
use ai_usage_platform::event_log::settings::SettingError;
use ai_usage_reports::portable::{ExportError, InvalidSnapshot};
use ai_usage_reports::report::ReportError;
use ai_usage_store::{StoreError, StoreFailure};

use crate::arguments::ArgumentError;
use crate::cursor::NoCursorImport;
use crate::engine::EngineError;
use crate::machine::MachineError;
use crate::quota::refresh::RefreshError;
use crate::report::arguments::NoSuchDay;
use crate::report::collection::CollectionError;
use crate::snapshot::ExportFileError;
use crate::snapshot_file::SnapshotFileError;

#[derive(Debug, thiserror::Error)]
pub(crate) enum CliError {
    #[error(transparent)]
    Argument(#[from] ArgumentError),
    #[error(transparent)]
    Clock(#[from] ClockError),
    #[error(transparent)]
    Collection(#[from] CollectionError),
    #[error(transparent)]
    Day(#[from] NoSuchDay),
    #[error(transparent)]
    Delegation(#[from] crate::delegation::DelegationError),
    #[error("{0}")]
    Work(String),
    #[error(transparent)]
    Engine(#[from] EngineError),
    #[error(transparent)]
    Export(#[from] ExportError),
    #[error(transparent)]
    ExportFile(#[from] ExportFileError),
    /// A file that is wrong is named instead.
    #[error("The Sessions of this machine cannot be read beside the ones of these files.")]
    BesideFiles(#[from] InvalidSnapshot),
    /// The person stopped the program, and knows it.
    #[error("The command was interrupted.")]
    Interrupted,
    #[error(transparent)]
    Cursor(#[from] NoCursorImport),
    #[error(transparent)]
    LogSetting(#[from] SettingError),
    #[error(transparent)]
    Machine(#[from] MachineError),
    #[error(transparent)]
    Output(#[from] OutputError),
    #[error(transparent)]
    Paths(#[from] PathsError),
    #[error(transparent)]
    Refresh(#[from] RefreshError),
    #[error(transparent)]
    Report(#[from] ReportError),
    #[error("The program cannot start: {0}")]
    Runtime(#[source] io::Error),
    #[error(transparent)]
    SnapshotFile(#[from] SnapshotFileError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    StoreFailure(#[from] StoreFailure),
    #[error("The read of the usage store stopped before its end.")]
    UnfinishedRead,
}

impl CliError {
    /// This instead, where the reference tells a person who stopped the command that it was stopped.
    pub(crate) fn or_if_interrupted(self, told: impl Into<Self>) -> Self {
        if matches!(self, Self::Interrupted) {
            told.into()
        } else {
            self
        }
    }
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
