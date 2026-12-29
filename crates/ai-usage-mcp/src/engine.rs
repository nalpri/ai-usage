//! The engine that runs, for the commands of a delegation. Without one there is no delegation: an engine that was started
//! for one command would end with it, and the review that it started as well.

use std::io::ErrorKind;
use std::path::PathBuf;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::client::{CancellationToken, Client};
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::TargetId;
use ai_usage_control::output::Output;
use ai_usage_control::rendezvous::{Rendezvous, RendezvousError};
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;

/// Why there is no answer, in the words that a client gets. What an error says of itself may name a path of this machine,
/// so none of it is kept.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Failure {
    Cancelled,
    EngineBusy,
    EngineUnavailable,
    /// With each thing that is wrong, where it is known.
    InvalidInput(Vec<String>),
    Unavailable,
}

impl Failure {
    pub(crate) const fn code(&self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::EngineBusy => "engine-busy",
            Self::EngineUnavailable => "engine-unavailable",
            Self::InvalidInput(_) => "invalid-input",
            Self::Unavailable => "unavailable",
        }
    }
}

#[derive(Clone)]
pub(crate) struct Engine {
    rendezvous: PathBuf,
    target: TargetId,
}

impl Engine {
    pub(crate) fn of(paths: &RuntimePaths) -> Self {
        Self {
            rendezvous: paths.rendezvous.clone(),
            target: TargetId::of(paths),
        }
    }

    /// Runs a command to its end. The engine is looked for each time, since it may have been started or stopped.
    pub(crate) async fn run(self, command: Command, cancelled: &CancellationToken) -> Result<Output, Failure> {
        // An engine that is just writing its file is waited for, on a thread that may wait.
        let found = tokio::task::spawn_blocking(move || self.find()).await;
        let client = found.unwrap_or(Err(Failure::Unavailable))?;
        // A file outlives an engine that was killed. A status tells that at once, where the events are waited for.
        let status = tokio::select! {
            biased;
            () = cancelled.cancelled() => return Err(Failure::Cancelled),
            status = client.status() => status,
        };
        status.map_err(|error| {
            if matches!(error.code(), ErrorCode::EngineUnavailable | ErrorCode::TransportFailed) {
                Failure::EngineUnavailable
            } else {
                Failure::Unavailable
            }
        })?;
        let execution = Execution::new(command, USAGE_STORE_SCHEMA_VERSION.unsigned_abs());
        let completed = client.complete(&execution, cancelled).await;
        completed
            .map(|completed| completed.output)
            .map_err(|error| failure_of(error.code()))
    }

    fn find(&self) -> Result<Client, Failure> {
        if let Err(error) = std::fs::symlink_metadata(&self.rendezvous) {
            let is_absent = matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory);
            return Err(if is_absent {
                Failure::EngineUnavailable
            } else {
                Failure::Unavailable
            });
        }
        let rendezvous = Rendezvous::load(&self.rendezvous, &self.target).map_err(|error| {
            // The engine of another store or installation is not the one of this server.
            if matches!(error, RendezvousError::AnotherTarget) {
                Failure::EngineUnavailable
            } else {
                Failure::Unavailable
            }
        })?;
        Client::of_engine(rendezvous).map_err(|_| Failure::Unavailable)
    }
}

fn failure_of(code: ErrorCode) -> Failure {
    match code {
        ErrorCode::Aborted => Failure::Cancelled,
        ErrorCode::EngineBusy => Failure::EngineBusy,
        ErrorCode::EngineUnavailable | ErrorCode::TransportFailed => Failure::EngineUnavailable,
        ErrorCode::CommandRejected | ErrorCode::RequestTooLarge => Failure::InvalidInput(Vec::new()),
        ErrorCode::AuthenticationFailed
        | ErrorCode::CommandFailed
        | ErrorCode::InvalidResponse
        | ErrorCode::MergeInvalidInput
        | ErrorCode::MergeInvalidJson
        | ErrorCode::MergeSelfMerge
        | ErrorCode::MergeStoreFailed
        | ErrorCode::PreviewStale
        | ErrorCode::ProjectGroupsStale
        | ErrorCode::ProtocolMismatch
        | ErrorCode::ResponseTooLarge
        | ErrorCode::Timeout => Failure::Unavailable,
    }
}
