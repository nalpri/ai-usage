//! What each command does. Those of parts that this engine does not have yet fail, and say so.

use std::panic::AssertUnwindSafe;
use std::sync::Arc;

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_control::command::{Command, fresh_report_sources};
use ai_usage_control::output::{MachineIdentity, Output};
use ai_usage_control::status::Status;
use futures_util::FutureExt as _;

use crate::board::Board;
use crate::commands::{CommandFailure, Commands, Queue};
use crate::configuration::{self, ConfigurationError};
use crate::schedule::{Demand, Ended, Schedule, Stopped};

const NOT_PORTED: &str = "This engine cannot run this command yet.";

pub(crate) struct Executor {
    pub(crate) board: Arc<Board>,
    pub(crate) schedule: Schedule,
}

type Outcome = Result<Output, CommandFailure>;

impl Executor {
    /// Runs the commands of a queue one after the other, until the engine takes no more.
    pub(crate) async fn serve(self: Arc<Self>, commands: Arc<Commands>, queue: Queue) {
        while let Some(turn) = commands.next(queue).await {
            // A command that is stopped no longer waits for its sources. They go on for whoever else waits.
            let outcome = tokio::select! {
                biased;
                () = turn.cancellation.cancelled() => Err(CommandFailure::default()),
                // Whatever one command does, the next ones have their turn.
                outcome = AssertUnwindSafe(self.execute(&turn.command)).catch_unwind() => {
                    outcome.unwrap_or_else(|_| Err(CommandFailure::default()))
                }
            };
            commands.finish(queue, turn, outcome);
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
            Command::DetectAll => {
                self.schedule.ask(Demand::DetectAll).await?;
                Ok(Output::None)
            }
            Command::RunAllEnabled => self.run(Demand::RunAllEnabled).await,
            Command::RunSource { source_id } => {
                let ended = self.schedule.ask(Demand::Run(*source_id)).await?;
                if ended.iter().any(|ended| !ended.has_run || ended.has_failed()) {
                    return Err(CommandFailure::default());
                }
                Ok(Output::None)
            }
            Command::SetMachineLabel { label } => {
                let machine = configuration::write_machine_label(label)?;
                Ok(Output::Machine {
                    machine: MachineIdentity {
                        id: machine.id,
                        label: machine.label,
                    },
                })
            }
            Command::SetSourceEnabled { enabled, source_id } => {
                configuration::write_source_policy(*source_id, *enabled)?;
                self.run(Demand::SetEnabled(*source_id, *enabled)).await
            }
            Command::CancelDelegation { .. }
            | Command::ConfirmMerge { .. }
            | Command::ImportCursor { .. }
            | Command::PreviewMerge { .. }
            | Command::Publish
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
            | Command::WorkThread { .. } => Err(CommandFailure::because(NOT_PORTED)),
        }
    }

    /// Waits for the runs that a demand leads to. One that failed fails the command.
    async fn run(&self, demand: Demand) -> Outcome {
        let ended = self.schedule.ask(demand).await?;
        if ended.iter().any(Ended::has_failed) {
            return Err(CommandFailure::default());
        }
        Ok(Output::None)
    }

    /// Reads the sources one after the other. One that cannot be read, or fails, is told in the output and does not keep
    /// the others from being read. The answer names the report that is served, so without one the command fails, whatever
    /// was stored.
    async fn collect(&self, ids: Vec<SourceId>) -> Outcome {
        let mut sources = Vec::with_capacity(ids.len());
        for id in ids {
            let ended = self.schedule.ask(Demand::Run(id)).await?;
            sources.extend(ended.into_iter().map(|ended| ended.entry));
        }
        let publication = Status::current_publication(&self.board.status());
        let publication = publication.ok_or_else(|| {
            CommandFailure::because("The sources were read, and this engine has no published report to answer with.")
        })?;
        Ok(Output::Collection { publication, sources })
    }
}

impl From<Stopped> for CommandFailure {
    fn from(_: Stopped) -> Self {
        Self::default()
    }
}

impl From<ConfigurationError> for CommandFailure {
    fn from(error: ConfigurationError) -> Self {
        match error {
            ConfigurationError::NotWritable => Self::because("This engine cannot write the configuration yet."),
            ConfigurationError::Refused(_) | ConfigurationError::NoMachine => Self::default(),
        }
    }
}
