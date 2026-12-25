//! Commands to the usage engine: the one that runs, or one started for the command alone.

mod foreground;
mod startup;

use std::borrow::Cow;
use std::io;
use std::path::PathBuf;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::client::Client;
use ai_usage_control::command::{Command, fresh_report_sources};
use ai_usage_control::document::Document as _;
use ai_usage_control::error::{ControlError, ErrorCode, Operation, Refusal};
use ai_usage_control::execution::{CompletionError, Execution};
use ai_usage_control::identity::TargetId;
use ai_usage_control::output::Output;
use ai_usage_control::rendezvous::{Rendezvous, RendezvousError};
use ai_usage_control::source_control::{Availability, Policy};
use ai_usage_control::status::{Readiness, Status};
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use tokio_util::sync::CancellationToken;

use startup::StartupDiagnostic;

const STORE_SCHEMA_VERSION: u64 = USAGE_STORE_SCHEMA_VERSION.unsigned_abs();

/// Why the engine did not carry a command out.
#[derive(Debug, thiserror::Error)]
pub(crate) enum EngineError {
    /// The engine that runs, or the way to it, failed.
    #[error(transparent)]
    Control(#[from] ControlError),
    /// What an engine started for the command said against it.
    #[error("{0}")]
    Refused(String),
    /// The report needs a source that this engine does not have yet. It read none of the others.
    #[error("The usage engine does not have every source of this report yet.")]
    SourceNotPorted,
    #[error("Usage engine is unavailable.")]
    Unavailable,
    #[error("Usage engine is not ready.")]
    NotReady,
    #[error("Usage engine store schema is incompatible.")]
    AnotherStoreSchema,
    #[error("Usage engine protocol version mismatch.")]
    AnotherVersion,
    #[error("Usage engine target mismatch.")]
    AnotherTarget,
    #[error("Usage engine rendezvous is invalid.")]
    InvalidRendezvous,
    #[error("Usage engine request was aborted.")]
    RequestCancelled,
    #[error("Usage engine command was cancelled.")]
    Cancelled,
    #[error("Usage engine foreground command timed out.")]
    TimedOut,
    #[error("Usage engine foreground response is too large.")]
    AnswerTooLarge,
    #[error("Usage engine foreground response is invalid.")]
    InvalidAnswer,
    #[error("Usage engine foreground completion identity is invalid.")]
    AnotherCommand,
    #[error("Usage engine foreground process failed{}.", in_brackets(.0.as_ref()))]
    Failed(Option<StartupDiagnostic>),
}

fn in_brackets(diagnostic: Option<&StartupDiagnostic>) -> Cow<'static, str> {
    diagnostic.map_or(Cow::Borrowed(""), |diagnostic| Cow::Owned(format!(" ({diagnostic})")))
}

/// How commands reach the engine of this machine.
pub(crate) struct Engine<'a> {
    pub(crate) paths: &'a RuntimePaths,
    /// The program that is started when no engine runs.
    pub(crate) program: PathBuf,
}

impl Engine<'_> {
    /// Runs a command to its end. The engine that runs is asked first. Without one, an engine is started for this command
    /// alone and ends with it. An engine that runs and cannot be used is never replaced: it may be writing the store.
    pub(crate) async fn run(&self, command: Command, cancelled: &CancellationToken) -> Result<Output, EngineError> {
        if let Some(client) = self.running().await?
            && let Some(status) = ready_status(&client, cancelled).await?
        {
            // A command that the protocol cannot carry is told as in an engine started for it.
            command.to_json().map_err(|_| EngineError::Unavailable)?;
            let lacks_source = lacks_source(&status, &command);
            // Another engine that takes its place now gets no request: it was not asked whether it is ready.
            let execution = Execution::new(command, STORE_SCHEMA_VERSION);
            return match client
                .complete(&execution, cancelled)
                .await
                .map_err(CompletionError::into_inner)
            {
                Ok(completed) => Ok(completed.output),
                Err(error)
                    if lacks_source
                        && error.operation() == Operation::Command
                        && error.code() == ErrorCode::CommandFailed =>
                {
                    Err(EngineError::SourceNotPorted)
                }
                Err(error) => Err(error.into()),
            };
        }
        // The file of an engine that is gone leads nowhere.
        foreground::run(self, command, cancelled).await
    }

    /// The way to the engine that left a file here, if one did.
    async fn running(&self) -> Result<Option<Client>, EngineError> {
        let (path, target) = (self.paths.rendezvous.clone(), TargetId::of(self.paths));
        // An engine that is just writing its file is waited for, on a thread that may wait.
        let found = tokio::task::spawn_blocking(move || match std::fs::symlink_metadata(&path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(EngineError::Unavailable),
            Ok(_) => match Rendezvous::load(&path, &target) {
                Ok(rendezvous) => Ok(Some(rendezvous)),
                Err(RendezvousError::AnotherTarget) => Err(EngineError::AnotherTarget),
                Err(RendezvousError::Refused(error)) if error.reason() == Refusal::ProtocolMismatch => {
                    Err(EngineError::AnotherVersion)
                }
                Err(_) => Err(EngineError::InvalidRendezvous),
            },
        });
        let found = found.await.map_err(|_| EngineError::Unavailable)??;
        Ok(found.map(Client::of_engine).transpose()?)
    }
}

/// What an engine that is there says of itself, when it is ready for a command to a store of this version.
async fn ready_status(client: &Client, cancelled: &CancellationToken) -> Result<Option<Status>, EngineError> {
    let status = tokio::select! {
        biased;
        () = cancelled.cancelled() => return Err(EngineError::RequestCancelled),
        status = client.status() => status,
    };
    match status {
        Ok(status) => require_ready(&status).map(|()| Some(status)),
        Err(error) if matches!(error.code(), ErrorCode::EngineUnavailable | ErrorCode::TransportFailed) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Whether a report was asked for that needs a source which this engine does not have. Such an engine looks for that before
/// anything else, and answers that the command failed. An answer with another code is about something else.
fn lacks_source(status: &Status, command: &Command) -> bool {
    let Command::CollectFreshReport {
        harness,
        include_cursor,
    } = command
    else {
        return false;
    };
    fresh_report_sources(*harness, *include_cursor).into_iter().any(|id| {
        let mut sources = status.source_control.sources.iter();
        sources.any(|source| {
            source.id == id && source.policy == Policy::Enabled && source.availability == Availability::Unsupported
        })
    })
}

fn require_ready(status: &Status) -> Result<(), EngineError> {
    if status
        .store_schema_version
        .is_some_and(|version| version != STORE_SCHEMA_VERSION)
    {
        return Err(EngineError::AnotherStoreSchema);
    }
    if status.readiness == Readiness::Ready {
        Ok(())
    } else {
        Err(EngineError::NotReady)
    }
}
