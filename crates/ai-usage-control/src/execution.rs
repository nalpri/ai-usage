//! A command from the moment it is sent to the moment it ended.

use std::borrow::Cow;
use std::pin::pin;
use std::time::Duration;

use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

use crate::client::Client;
use crate::command::{Command, CommandName};
use crate::error::{ControlError, ErrorCode, Operation};
use crate::event::Payload;
use crate::identity::{CommandId, Instant};
use crate::output::Output;
use crate::source_control::LONGEST_SOURCE_RUN;
use crate::status::{Readiness, Status};

const LONGEST: Duration = Duration::from_secs(5 * 60);
/// What a command that reads sources gets beyond one whole run of a source.
const COLLECTION_MARGIN: Duration = Duration::from_secs(2 * 60);
/// The events of others that may come before the end of a command.
const UNRELATED_EVENTS: usize = 512;

const OPERATION: Operation = Operation::Command;

/// A command to run to its end.
#[derive(Clone, Debug)]
pub struct Execution {
    pub command: Command,
    pub command_id: CommandId,
    /// The schema of the store this program was built for. An engine with another one is refused.
    pub store_schema_version: u64,
    /// At most [`Execution::longest`].
    pub timeout: Duration,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Completed {
    pub command_id: CommandId,
    pub completed_at: Instant,
    /// The answer to the command that was sent, never one to another command.
    pub output: Output,
}

/// Why a command did not end well.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
pub enum CompletionError {
    /// The engine refused it or failed at it, was not in a state to take it, or nobody waited for its end any longer.
    #[error(transparent)]
    Command(ControlError),
    /// The engine was not reached, or what it answered cannot be read.
    #[error(transparent)]
    Engine(#[from] ControlError),
}

impl CompletionError {
    fn command(code: ErrorCode, message: impl Into<Cow<'static, str>>) -> Self {
        Self::Command(ControlError::new(code, OPERATION, message))
    }

    pub fn code(&self) -> ErrorCode {
        let (Self::Command(error) | Self::Engine(error)) = self;
        error.code()
    }

    pub fn into_inner(self) -> ControlError {
        let (Self::Command(error) | Self::Engine(error)) = self;
        error
    }
}

/// How far a command came, which decides whether there is something to cancel.
enum Progress {
    Unsent,
    Sent,
    Ended,
}

impl Execution {
    /// The command under a new identifier, with all the time it may have.
    pub fn new(command: Command, store_schema_version: u64) -> Self {
        Self {
            timeout: Self::longest(&command),
            command,
            command_id: CommandId::random(),
            store_schema_version,
        }
    }

    /// How long a client waits at most: long enough for one slow source where the command reads sources, and five
    /// minutes elsewhere.
    pub fn longest(command: &Command) -> Duration {
        let reads_sources = matches!(
            command.name(),
            CommandName::CollectFreshReport
                | CommandName::DetectAll
                | CommandName::RunAllEnabled
                | CommandName::RunSource
        );
        if reads_sources {
            LONGEST_SOURCE_RUN + COLLECTION_MARGIN
        } else {
            LONGEST
        }
    }
}

impl Client {
    /// Runs a command and waits for its end. An engine that is not ready, or whose store has another schema, gets no
    /// command. When the wait ends early, by its time or by `cancelled`, the engine is asked to stop the command, and nobody
    /// waits for that longer than [`Timing::cancellation`](crate::client::Timing::cancellation) says.
    ///
    /// Dropping the future instead of cancelling it leaves the command running.
    pub async fn complete(
        &self,
        execution: &Execution,
        cancelled: &CancellationToken,
    ) -> Result<Completed, CompletionError> {
        if execution.timeout.is_zero()
            || execution.timeout > Execution::longest(&execution.command)
            || execution.store_schema_version == 0
        {
            let message = "Usage engine command completion options are invalid.";
            return Err(ControlError::new(ErrorCode::CommandRejected, OPERATION, message).into());
        }
        let mut progress = Progress::Unsent;
        let outcome = tokio::select! {
            biased;
            () = cancelled.cancelled() => {
                Err(CompletionError::command(ErrorCode::Aborted, "Usage engine command was cancelled."))
            }
            () = sleep(execution.timeout) => {
                Err(CompletionError::command(ErrorCode::Timeout, "Usage engine command completion timed out."))
            }
            outcome = Box::pin(self.follow(execution, &mut progress)) => outcome,
        };
        if outcome.is_err() && matches!(progress, Progress::Sent) {
            // Whatever comes of it, the first failure is the one to tell.
            let within = self.timing().cancellation;
            drop(timeout(within, self.cancel(&execution.command_id)).await);
        }
        outcome
    }

    async fn follow(&self, execution: &Execution, progress: &mut Progress) -> Result<Completed, CompletionError> {
        let invalid = |message: &'static str| Err(CompletionError::command(ErrorCode::InvalidResponse, message));
        // The engine may be done before it answers the request, so the events come first.
        let mut changes = self.changes();
        let first = changes.next().await?;
        let Payload::Status(status) = &first.payload else {
            return invalid("The usage engine event stream did not begin with status.");
        };
        require_ready(status, execution.store_schema_version)?;
        *progress = Progress::Sent;
        // The next event is waited for meanwhile. So a connection that is lost now is made again now, and the engine may be
        // gone by the time that it would be made after the answer. Nor does the answer cut off one that is being made.
        let (instance_id, mut early) = {
            let mut next = pin!(changes.next());
            let mut admission = pin!(self.execute(&execution.command, &execution.command_id));
            let mut early = None;
            let result = loop {
                tokio::select! {
                    biased;
                    result = &mut admission => break result?,
                    event = &mut next, if early.is_none() => early = Some(event),
                }
            };
            if let Err(error) = result.admission {
                *progress = Progress::Ended;
                return Err(CompletionError::command(error.code, error.message));
            }
            if result.instance_id != first.instance_id {
                return invalid("The usage engine instance changed during command admission.");
            }
            let event = match early {
                Some(event) => event,
                None => next.await,
            };
            (result.instance_id, Some(event))
        };
        for _ in 0..=UNRELATED_EVENTS {
            let event = match early.take() {
                Some(event) => event?,
                None => changes.next().await?,
            };
            if event.instance_id != instance_id {
                return invalid("The usage engine instance changed before command completion.");
            }
            let Payload::CommandCompleted(completion) = event.payload else {
                continue;
            };
            if completion.command_id != execution.command_id {
                continue;
            }
            *progress = Progress::Ended;
            if completion.command != execution.command.name() {
                return invalid("Usage engine command completion kind is invalid.");
            }
            return match completion.outcome {
                Ok(output) => Ok(Completed {
                    command_id: completion.command_id,
                    completed_at: completion.completed_at,
                    output,
                }),
                Err(error) => Err(CompletionError::command(error.code, error.message)),
            };
        }
        invalid("Usage engine emitted too many unrelated events.")
    }
}

fn require_ready(status: &Status, store_schema_version: u64) -> Result<(), CompletionError> {
    if status
        .store_schema_version
        .is_some_and(|version| version != store_schema_version)
    {
        return Err(CompletionError::command(
            ErrorCode::ProtocolMismatch,
            "The usage engine store schema is incompatible.",
        ));
    }
    if status.readiness != Readiness::Ready {
        return Err(CompletionError::command(
            ErrorCode::EngineUnavailable,
            "The usage engine is not ready for mutations.",
        ));
    }
    Ok(())
}
