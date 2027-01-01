//! `workThreads.command`.

use std::error::Error;

use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::word::Word;
use ai_usage_contract::work_threads as contract;
use ai_usage_control::command::Command;
use ai_usage_control::execution::Execution;
use ai_usage_control::output::Output;
use ai_usage_domain::work_command::WorkThreadResult;
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use tokio_util::sync::CancellationToken;

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

impl Answer<contract::Command> for Services {
    /// The engine does it. A client that leaves takes nothing back, as with the application: the page finds the task as it is
    /// then.
    async fn answer(&self, request: contract::TaskCommand) -> Result<Encoded<contract::Command>, Failure> {
        let input = request.into();
        let schema = USAGE_STORE_SCHEMA_VERSION.unsigned_abs();
        let execution = Execution::new(Command::WorkThread { input }, schema);
        let engine = self.engine.clone();
        let completed = tokio::spawn(async move { engine.complete(&execution, &CancellationToken::new()).await })
            .await
            .map_err(unrecorded)?
            .map_err(unrecorded)?;
        let Output::WorkThread { result } = completed.output else {
            return Err(unrecorded("the engine answered with something else than a task"));
        };
        answer_to(result)
    }
}

pub(super) fn answer_to(result: WorkThreadResult) -> Result<Encoded<contract::Command>, Failure> {
    let change = change_of(result).ok_or_else(|| unrecorded("the task has a revision that no answer can tell"))?;
    Encoded::of(&change)
}

fn change_of(result: WorkThreadResult) -> Option<contract::TaskChange> {
    Some(match result {
        WorkThreadResult::Done {
            applied,
            follow_revision,
            thread_id,
        } => contract::TaskChange::Done(contract::ChangedTask {
            applied,
            follow_revision: Count::new(follow_revision)?,
            ok: Is,
            thread_id,
        }),
        WorkThreadResult::Refused {
            current_revision,
            failure,
            message,
        } => contract::TaskChange::Refused(contract::UnchangedTask {
            current_revision: match current_revision {
                Some(revision) => Some(Count::new(revision)?),
                None => None,
            },
            failure: Word(failure),
            message,
            ok: Is,
        }),
    })
}

/// Nobody knows whether the engine did it. The output of the server says why, and the log of events only that.
#[derive(Debug, thiserror::Error)]
#[error(transparent)]
pub(crate) struct UnrecordedCommand(Box<dyn Error + Send + Sync>);

pub(super) fn unrecorded(cause: impl Into<Box<dyn Error + Send + Sync>>) -> Failure {
    let message = "The task command could not be recorded.";
    let refusal = Refusal::without_data::<contract::Command>(Family::Unavailable, message);
    Failure::new(refusal, UnrecordedCommand(cause.into()))
}
