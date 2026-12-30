//! What each command does.

use std::panic::AssertUnwindSafe;
use std::sync::Arc;

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_config::update::Section;
use ai_usage_control::bounds;
use ai_usage_control::command::{Command, FileInput, ReviewAction, fresh_report_sources};
use ai_usage_control::error::ErrorCode;
use ai_usage_control::output::{MachineIdentity, Output, Publication};
use ai_usage_control::source_control::SourceEntry;
use ai_usage_control::status::Status;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_command::{WorkThreadCommand, WorkThreadResult};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::{Cause, EventLog, Execution, Note};
use ai_usage_store_writer::work;
use futures_util::FutureExt as _;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::board::Board;
use crate::commands::{CommandFailure, Commands, Queue};
use crate::configuration::{ConfigurationError, ConfigurationWriter};
use crate::delegations::{self, Change, Delegations, Judgment};
use crate::handed_files::HandedFiles;
use crate::kept_exports::{Kept, KeptExports};
use crate::merges::Merges;
use crate::own_machine::OwnMachine;
use crate::reviews::Reviews;
use crate::schedule::{Demand, Ended, Schedule, Unanswered};
use crate::store::{Store, WriteError};
use crate::{events, report};

pub(crate) struct Executor {
    pub(crate) board: Arc<Board>,
    pub(crate) clock: Clock,
    pub(crate) configuration: ConfigurationWriter,
    pub(crate) delegations: Arc<Delegations>,
    pub(crate) exports: KeptExports,
    pub(crate) files: Arc<HandedFiles>,
    pub(crate) machine: OwnMachine,
    pub(crate) merges: Merges,
    pub(crate) log: EventLog,
    pub(crate) reviews: Arc<Reviews>,
    pub(crate) schedule: Schedule,
    pub(crate) store: Store,
    /// Ends the schedule.
    pub(crate) halting: CancellationToken,
}

pub(crate) type Outcome = Result<Output, CommandFailure>;

impl Executor {
    /// Runs the commands of a queue one after the other, until the engine takes no more.
    pub(crate) async fn serve(self: Arc<Self>, commands: Arc<Commands>, queue: Queue) {
        while let Some(turn) = commands.next(queue).await {
            let event = self.log.begin(events::COMMAND);
            let event = event.with("command", turn.command.name().as_str());
            let mut event = event.with("commandId", Note::text(turn.command_id.as_str()));
            // A command that is stopped no longer waits for its sources. They go on for whoever else waits.
            let outcome = tokio::select! {
                biased;
                () = turn.cancellation.cancelled() => Err(CommandFailure::Stopping),
                // Whatever one command does, the next ones have their turn.
                outcome = AssertUnwindSafe(self.execute(&turn.command, &mut event)).catch_unwind() => {
                    outcome.unwrap_or(Err(CommandFailure::Panicked))
                }
            };
            if outcome.is_err() {
                // One that was stopped may not have read its file.
                self.files.discard(&turn.command);
            }
            let needs_recovery = outcome == Err(CommandFailure::Inconsistent);
            commands.finish(queue, turn, outcome, |failure| events::end_command(event, failure));
            if needs_recovery {
                self.halting.cancel();
            }
        }
    }

    async fn execute(&self, command: &Command, event: &mut Execution) -> Outcome {
        match command {
            Command::PreviewMerge { .. } => {
                let turn = self.schedule.turn().await?;
                self.merges.preview(command, turn).await.map(Output::MergePreview)
            }
            Command::ConfirmMerge {
                confirmation_token,
                document_digest,
                ..
            } => {
                let turn = self.schedule.turn().await?;
                let confirming = self
                    .merges
                    .confirm(command, confirmation_token, document_digest, event, turn);
                confirming.await?;
                // What was taken in stays, and is in the next report.
                drop(self.schedule.ask(Demand::Publish).await);
                Ok(Output::None)
            }
            Command::ImportCursor { input } => {
                let kept = self.keep_export(command, input).await?;
                // The copy stays, and every collection from now on finds it, whatever becomes of this one.
                drop(self.schedule.ask(Demand::DetectAndRun(SourceId::CursorSessions)).await);
                Ok(Output::CursorImport {
                    already_imported: kept.is_known,
                    artifact_name: kept.name,
                })
            }
            Command::CollectFreshQuota => {
                let is_quota = |source: &SourceId| source.definition().group == SourceGroup::ProviderUsage;
                let quotas = SourceId::ALL.into_iter().filter(is_quota).collect();
                Ok(Output::Collection {
                    sources: self.collect(quotas).await?,
                    // Quotas are read from the store, so it does not matter how old the report is.
                    publication: self.publication()?,
                })
            }
            Command::CollectFreshReport {
                harness,
                include_cursor,
            } => {
                let sources = self.collect(fresh_report_sources(*harness, *include_cursor)).await?;
                // Whoever waits for a run waits for the report of what that changed. What the store had before may be in no
                // report either, because its publication failed. Then the one that is served is not the one asked for.
                self.schedule.ask(Demand::PublishOwed).await?;
                Ok(Output::Collection {
                    publication: self.publication()?,
                    sources,
                })
            }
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
            Command::ReplaceProjectAliases { project_aliases } => {
                let aliases = json!(project_aliases);
                self.configuration.replace(Section::ProjectAliases, aliases).await?;
                self.publish_projects().await
            }
            Command::ReplaceProjectGroups { project_groups } => {
                let groups = json!(project_groups);
                self.configuration.replace(Section::ProjectGroups, groups).await?;
                self.publish_projects().await
            }
            Command::ReplaceProjectGroupsByReference {
                project_groups,
                revision,
            } => {
                let replacing = self
                    .configuration
                    .replace_groups_of_page(project_groups, revision, &self.store);
                replacing.await?;
                self.publish_projects().await
            }
            Command::SetCampaignLabelOverride { campaign_key, label } => {
                let naming = self.configuration.set_campaign_label(campaign_key, label.as_deref());
                naming.await?;
                // Readers take the names of Campaigns from the configuration, and no report has them.
                Ok(Output::None)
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
            Command::WorkThread { input } => self.change_task(input).await,
            Command::StartReviewAttempt {
                action: ReviewAction::ReadOnlyReview,
                candidate_id,
                target,
            } => self.reviews.start(candidate_id, target).await,
            Command::StopReviewAttempt { attempt_id } => self.reviews.stop(attempt_id).await,
            Command::ReleaseReviewReservation { attempt_id } => self.reviews.release(attempt_id).await,
            Command::QualifyReviewRouting { target } => {
                let since = Instant::from(self.clock.now());
                let source = self.look_at_the_clients().await?;
                self.delegations.recommend(target, source.as_ref(), since).await
            }
            Command::QualifyDelegation { purpose, request } => {
                let source = self.look_at_the_clients().await?;
                self.delegations.qualify(*purpose, request, source.as_ref()).await
            }
            Command::StartDelegation {
                idempotency_key,
                request,
                selection,
            } => self.delegations.start(idempotency_key, request, selection).await,
            Command::CancelDelegation { job_id } => self.delegations.cancel(job_id).await,
            Command::RecordDelegationEvaluation {
                author,
                author_label,
                evaluation,
                job_id,
            } => {
                let judgment = Judgment {
                    author: *author,
                    author_label: author_label.as_deref(),
                    evaluation,
                    job_id,
                };
                delegations::evaluate(judgment, &self.store, self.clock, report::line).await
            }
            Command::UpdateDelegationConfig {
                delegation,
                executors,
                expected_revision,
                review_targets,
            } => {
                let change = Change {
                    delegation: delegation.clone().map(Value::Object),
                    executors: executors.clone(),
                    expected_revision: expected_revision.clone(),
                    review_targets: review_targets.clone(),
                };
                let machine = self.machine.current().id;
                delegations::change_rules(change, &self.store, &self.configuration, machine, report::line).await
            }
        }
    }

    /// Asks the clients that could take work how they are, so that a qualification rests on what is true now. How that
    /// ended is part of the answer: one that failed does not keep the qualification from being made.
    async fn look_at_the_clients(&self) -> Result<Option<SourceEntry>, CommandFailure> {
        let ended = self.collect(vec![SourceId::ExecutorsCapabilities]).await?;
        Ok(ended
            .into_iter()
            .find(|source| source.id == SourceId::ExecutorsCapabilities))
    }

    /// Tells readers which Sessions belong together by now. The configuration keeps that, also when there is no new report.
    async fn publish_projects(&self) -> Outcome {
        self.schedule.ask(Demand::Publish).await?;
        Ok(Output::None)
    }

    /// Does what the operator asks of a task. That it cannot be done is an answer too, but one with too many words is none
    /// that a client could read. The store keeps it then all the same, as the TypeScript engine does.
    async fn change_task(&self, command: &WorkThreadCommand) -> Outcome {
        let (machine, command, clock) = (self.machine.current(), command.clone(), self.clock);
        let written = self
            .store
            .write(move |writer| work::carry_out(writer, &machine.id, &command, Instant::from(clock.now())));
        let result = written.await?;
        if let WorkThreadResult::Refused { message, .. } = &result
            && message.len() > bounds::MESSAGE
        {
            return Err(CommandFailure::NotAnswered);
        }
        Ok(Output::WorkThread { result })
    }

    /// Has a turn of its own until the copy is there, so that the collection which follows cannot be one that began before.
    async fn keep_export(&self, command: &Command, input: &FileInput) -> Result<Kept, CommandFailure> {
        let turn = self.schedule.turn().await?;
        let read = self.files.take(command, turn).await;
        let (export, turn) = read.map_err(|_| CommandFailure::FileNotRead)?;
        let (exports, input, now) = (self.exports.clone(), input.clone(), self.merges.clock.now());
        let keep = move || {
            let kept = exports.keep(&export, &input, now);
            // Also when nobody waits for this any more. Until then nobody else has a file in memory.
            drop((export, turn));
            kept
        };
        let kept = tokio::task::spawn_blocking(keep)
            .await
            .map_err(|_| CommandFailure::Panicked)?;
        kept.map_err(|_| CommandFailure::ExportNotKept)
    }

    /// Reads the sources one after the other, and says how each one is then. One that cannot be read, or fails, does not
    /// keep the others from being read.
    async fn collect(&self, ids: Vec<SourceId>) -> Result<Vec<SourceEntry>, CommandFailure> {
        let mut sources = Vec::with_capacity(ids.len());
        for id in ids {
            let ended = self.schedule.ask(Demand::Run(id)).await?;
            sources.extend(ended.into_iter().map(|ended| ended.entry));
        }
        Ok(sources)
    }

    /// The report that is served. Without one the command fails, whatever was stored.
    fn publication(&self) -> Result<Publication, CommandFailure> {
        Status::current_publication(&self.board.status()).ok_or(CommandFailure::NoPublication)
    }
}

impl From<Unanswered> for CommandFailure {
    fn from(unanswered: Unanswered) -> Self {
        match unanswered {
            Unanswered::Stopped => Self::Stopping,
            Unanswered::NotPublished(failure) => Self::NotPublished(failure),
        }
    }
}

impl From<WriteError> for CommandFailure {
    fn from(error: WriteError) -> Self {
        match error {
            WriteError::Closed => Self::Stopping,
            WriteError::Store(_) => Self::NotStored(events::of_write(&error)),
        }
    }
}

impl From<ConfigurationError> for CommandFailure {
    fn from(error: ConfigurationError) -> Self {
        match error {
            ConfigurationError::Refused(_) => Self::ConfigurationRefused(events::policy_refused()),
            ConfigurationError::NameRefused(_) => Self::ConfigurationRefused(events::name_refused()),
            ConfigurationError::NotChanged(error) => Self::ConfigurationRefused(events::of_configuration(&error)),
            ConfigurationError::GroupsChanged => Self::MergeRefused(ErrorCode::ProjectGroupsStale),
            ConfigurationError::Unusable => Self::ConfigurationRefused(Cause::new("Error")),
            ConfigurationError::Store(error) => Self::from(error),
            ConfigurationError::Unwritten => Self::Panicked,
            ConfigurationError::Inconsistent => Self::Inconsistent,
        }
    }
}
