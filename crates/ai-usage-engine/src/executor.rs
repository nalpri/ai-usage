//! What each command does. Those of parts that this engine does not have yet fail, and say so.

use std::panic::AssertUnwindSafe;
use std::sync::Arc;

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_control::command::{Command, fresh_report_sources};
use ai_usage_control::output::{MachineIdentity, Output, Publication};
use ai_usage_control::source_control::Availability;
use ai_usage_control::status::{DegradedReason, Readiness, Status};
use ai_usage_platform::event_log::{EventLog, Note};
use futures_util::FutureExt as _;
use tokio_util::sync::CancellationToken;

use crate::board::Board;
use crate::commands::{CommandFailure, Commands, Queue};
use crate::configuration::{ConfigurationError, ConfigurationWriter};
use crate::events;
use crate::own_machine::OwnMachine;
use crate::schedule::{Demand, Ended, Schedule, Unanswered};
use crate::store::{Store, WriteError};

pub(crate) struct Executor {
    pub(crate) board: Arc<Board>,
    pub(crate) configuration: ConfigurationWriter,
    pub(crate) machine: OwnMachine,
    pub(crate) log: EventLog,
    pub(crate) schedule: Schedule,
    pub(crate) store: Store,
    /// Ends the schedule.
    pub(crate) halting: CancellationToken,
}

type Outcome = Result<Output, CommandFailure>;

impl Executor {
    /// Runs the commands of a queue one after the other, until the engine takes no more.
    pub(crate) async fn serve(self: Arc<Self>, commands: Arc<Commands>, queue: Queue) {
        while let Some(turn) = commands.next(queue).await {
            let event = self.log.begin(events::COMMAND);
            let event = event.with("command", turn.command.name().as_str());
            let event = event.with("commandId", Note::text(turn.command_id.as_str()));
            // A command that is stopped no longer waits for its sources. They go on for whoever else waits.
            let outcome = tokio::select! {
                biased;
                () = turn.cancellation.cancelled() => Err(CommandFailure::Stopping),
                // Whatever one command does, the next ones have their turn.
                outcome = AssertUnwindSafe(self.execute(&turn.command)).catch_unwind() => {
                    outcome.unwrap_or(Err(CommandFailure::Panicked))
                }
            };
            let needs_recovery = outcome == Err(CommandFailure::Inconsistent);
            commands.finish(queue, turn, outcome, |failure| events::end_command(event, failure));
            if needs_recovery {
                self.board.is_now(degraded());
                self.halting.cancel();
                commands.refuse_what_waits();
            }
        }
    }

    async fn execute(&self, command: &Command) -> Outcome {
        match command {
            Command::CollectFreshQuota => {
                let is_quota = |source: &SourceId| source.definition().group == SourceGroup::ProviderUsage;
                self.collect(SourceId::ALL.into_iter().filter(is_quota).collect()).await
            }
            Command::CollectFreshReport {
                harness,
                include_cursor,
            } => self.collect(fresh_report_sources(*harness, *include_cursor)).await,
            Command::Publish => {
                self.schedule.ask(Demand::Publish).await?;
                Ok(Output::Publication {
                    publication: self.publication()?,
                })
            }
            Command::DetectAll => {
                self.schedule.ask(Demand::DetectAll).await?;
                Ok(Output::None)
            }
            Command::RunAllEnabled => {
                let ended = self.schedule.ask(Demand::RunAllEnabled).await?;
                if ended.iter().any(Ended::has_failed) {
                    return Err(CommandFailure::SourcesNotCollected);
                }
                Ok(Output::None)
            }
            Command::RunSource { source_id } => {
                let ended = self.schedule.ask(Demand::Run(*source_id)).await?;
                let uncollected = ended.iter().find_map(|ended| ended.uncollected);
                uncollected.map_or(Ok(Output::None), |why| Err(CommandFailure::SourceNotCollected(why)))
            }
            Command::SetMachineLabel { label } => {
                let renaming = self.configuration.rename_machine(&self.machine, label, &self.store);
                let machine = renaming.await?;
                self.schedule.ask(Demand::Publish).await?;
                Ok(Output::Machine {
                    machine: MachineIdentity {
                        id: machine.id,
                        label: machine.label,
                    },
                })
            }
            Command::SetSourceEnabled { enabled, source_id } => {
                let demand = self.schedule.demand(Demand::SetEnabled(*source_id, *enabled));
                let asked = self.configuration.keep_source_policy(*source_id, *enabled, demand);
                let ended = asked.await??.ended().await?;
                let failed = ended.iter().find(|ended| ended.has_failed());
                let uncollected = failed.and_then(|ended| ended.uncollected);
                uncollected.map_or(Ok(Output::None), |why| Err(CommandFailure::SourceNotCollected(why)))
            }
            Command::CancelDelegation { .. }
            | Command::ConfirmMerge { .. }
            | Command::ImportCursor { .. }
            | Command::PreviewMerge { .. }
            | Command::QualifyDelegation { .. }
            | Command::QualifyReviewRouting { .. }
            | Command::RecordDelegationEvaluation { .. }
            | Command::ReleaseReviewReservation { .. }
            | Command::ReplaceProjectAliases { .. }
            | Command::ReplaceProjectGroups { .. }
            | Command::ReplaceProjectGroupsByReference { .. }
            | Command::SetCampaignLabelOverride { .. }
            | Command::StartDelegation { .. }
            | Command::StartReviewAttempt { .. }
            | Command::StopReviewAttempt { .. }
            | Command::UpdateDelegationConfig { .. }
            | Command::WorkThread { .. } => Err(CommandFailure::NotPorted),
        }
    }

    /// Reads the sources one after the other. One that cannot be read, or fails, is told in the output and does not keep
    /// the others from being read. The answer names the report that is served, so without one the command fails, whatever
    /// was stored. It fails as well when this engine does not have one of the sources: a report without it is not the one
    /// that was asked for.
    async fn collect(&self, ids: Vec<SourceId>) -> Outcome {
        let snapshot = self.board.status().source_control;
        let here = snapshot.sources.iter();
        let is_missing = |id: &SourceId| {
            !here
                .clone()
                .any(|source| source.id == *id && source.availability != Availability::Unsupported)
        };
        if ids.iter().any(is_missing) {
            return Err(CommandFailure::NotPorted);
        }
        let mut sources = Vec::with_capacity(ids.len());
        for id in ids {
            let ended = self.schedule.ask(Demand::Run(id)).await?;
            sources.extend(ended.into_iter().map(|ended| ended.entry));
        }
        Ok(Output::Collection {
            publication: self.publication()?,
            sources,
        })
    }

    /// The report that is served.
    fn publication(&self) -> Result<Publication, CommandFailure> {
        Status::current_publication(&self.board.status()).ok_or(CommandFailure::NoPublication)
    }
}

/// The next start reconciles the store with the configuration.
fn degraded() -> Readiness {
    let message = "A usage mutation could not be reconciled; restart recovery is required.";
    Readiness::Degraded(DegradedReason {
        code: "mutation-consistency-unknown".to_owned(),
        message: Some(message.to_owned()),
    })
}

impl From<Unanswered> for CommandFailure {
    fn from(unanswered: Unanswered) -> Self {
        match unanswered {
            Unanswered::Stopped => Self::Stopping,
            Unanswered::NotPublished(failure) => Self::NotPublished(failure),
        }
    }
}

impl From<ConfigurationError> for CommandFailure {
    fn from(error: ConfigurationError) -> Self {
        match error {
            ConfigurationError::Refused(_) => Self::ConfigurationRefused(events::policy_refused()),
            ConfigurationError::NameRefused(_) => Self::ConfigurationRefused(events::name_refused()),
            ConfigurationError::Store(WriteError::Closed) => Self::Stopping,
            ConfigurationError::Store(error @ WriteError::Store(_)) => Self::NotStored(events::of_write(&error)),
            ConfigurationError::Unwritten => Self::Panicked,
            ConfigurationError::Inconsistent => Self::Inconsistent,
        }
    }
}
