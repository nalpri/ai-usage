//! A job in the hands of its client, from the place that it holds until its end is written.
//!
//! The order is the one of the reviews: the client is followed from the moment that it is there, the store learns which
//! process it is, and only then may its end be written. A client that was started can always be stopped, also one that the
//! store knows nothing of.

use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::{Arc, PoisonError};

use ai_usage_control::output::{Job, Output};
use ai_usage_domain::delegation::FileCoverage;
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::review::{JobRefusal, JobResultKind, JobState, ReleaseEvidence};
use ai_usage_domain::text::is_longer;
use ai_usage_sources::reviews::workers::{self, Event, Events, Launch, Spec, Termination};
use ai_usage_sources::reviews::{self as clients, FrozenRevision};
use ai_usage_store_writer::delegations::{
    JobResult, Outcome, Patch, Transition, record_delegation_evaluation, release_delegation_job_reservation,
};
use ai_usage_store_writer::reviews::Field;
use ai_usage_work::delegation::prompt::Task;
use ai_usage_work::delegation::qualification::{Refusal, Route};
use ai_usage_work::delegation::request::Request;
use ai_usage_work::delegation::result::output_schema;
use ai_usage_work::delegation::revision::{ExecutedFile, ExecutedScope};
use serde_json::json;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use super::conclusion::Conclusion;
use super::policy::scope_of;
use super::{Answer, Delegations, change};
use crate::runs::Followed;

/// The files that a job names. Their number is kept beside them.
const MAX_FILES: usize = 256;
/// Of a path, in UTF-16 units.
const MAX_PATH: usize = 1_024;

/// A job that has its place, and what its client is given.
pub(super) struct Placed<'a> {
    pub(super) id: &'a str,
    /// The root of the checkout, without a link on the way.
    pub(super) checkout: &'a str,
    /// What its process can be found by.
    pub(super) marker: String,
    pub(super) request: &'a Request,
    /// The commits that it was qualified for, whatever is checked out by now.
    pub(super) revision: &'a FrozenRevision,
    pub(super) route: &'a Route,
}

fn unavailable(message: impl Into<String>) -> Refusal {
    Refusal {
        message: message.into(),
        reason: JobRefusal::ExecutorUnavailable,
    }
}

impl Delegations {
    /// Starts the client of a job that has its place, and follows it from the moment that it is there.
    pub(super) async fn launch(self: &Arc<Self>, job: &Placed<'_>) -> Answer {
        let id = job.id;
        let (scope, launch) = match self.start_client(job).await {
            Ok(started) => started,
            Err(Refusal { message, reason }) => {
                let reason = reason.as_str();
                let failed = |at: &str| Patch {
                    state: Field::Set(JobState::Failed),
                    outcome: Outcome {
                        ended_at: Field::Set(Some(at.to_owned())),
                        failure_reason: Field::Set(Some(format!("{reason}: {message}"))),
                        result: Field::Set(Some(JobResult {
                            excerpt: None,
                            kind: JobResultKind::Error,
                            review: None,
                        })),
                        ..Outcome::default()
                    },
                    ..Patch::default()
                };
                self.change(id, failed).await?;
                self.remove_directory(id).await;
                self.host
                    .tell(format_args!("usage-engine delegation=failed job={id} reason={reason}"));
                return Ok(answer(id, JobState::Failed));
            }
        };
        let (pid, scope, guarantee) = (launch.pid, json!(scope), launch.guarantee.clone());
        let cancelled = CancellationToken::new();
        let followed = self.host.jobs.follow(id, pid, cancelled.clone());
        let (identified, is_identified) = oneshot::channel();
        tokio::spawn(Arc::clone(self).follow(followed, launch, cancelled, is_identified));

        let (row, at) = (id.to_owned(), self.host.now().to_string());
        let written = self.host.store.write(move |writer| {
            let version = guarantee["cliVersion"].as_str().map(str::to_owned);
            let what_it_is = |state, from_states| Transition {
                at: at.clone(),
                from_states,
                patch: Patch {
                    state,
                    started_at: Field::Set(Some(at.clone())),
                    executed_scope: Field::Set(Some(scope.clone())),
                    guarantee: Field::Set(Some(guarantee.clone())),
                    outcome: Outcome {
                        harness_version: Field::Set(version.clone()),
                        pid: Field::Set(Some(i64::from(pid))),
                        ..Outcome::default()
                    },
                    ..Patch::default()
                },
            };
            let starting = what_it_is(Field::Set(JobState::Starting), Some(vec![JobState::Requested]));
            if change(writer, &row, &starting)? {
                return Ok(true);
            }
            // The client has said already that it runs, and no state goes back.
            change(writer, &row, &what_it_is(Field::Absent, None))?;
            Ok(false)
        });
        let written = written.await;
        let tell = |state: JobState| {
            self.host.tell(format_args!(
                "usage-engine delegation={} job={id} harness={} pid={pid}",
                state.as_str(),
                job.route.harness.as_str()
            ));
        };
        let is_starting = matches!(written, Ok(true));
        if is_starting {
            tell(JobState::Starting);
        }
        // Its end may be written and told from now on. It goes on with its work, whatever became of this.
        drop(identified);
        written?;
        if is_starting {
            return Ok(answer(id, JobState::Starting));
        }
        let state = self.state_of(id).await?.unwrap_or(JobState::Starting);
        tell(state);
        Ok(answer(id, state))
    }

    /// What stands in the way is kept with the job. It holds no word of the request, and no path that nobody declared.
    async fn start_client(self: &Arc<Self>, job: &Placed<'_>) -> Result<(ExecutedScope, Launch), Refusal> {
        let environment = &self.host.environment;
        if self.host.jobs.is_stopping() {
            return Err(unavailable("the engine is stopping; the worker was not launched"));
        }
        let checkout = Path::new(job.checkout);
        let prepared = clients::prepare_scope(checkout, environment, Some(job.revision), self.limits.patch).await;
        let prepared = prepared.map_err(|error| Refusal {
            message: format!("{}: {error}", json!(error).as_str().unwrap_or_default()),
            reason: JobRefusal::ScopeUnavailable,
        })?;
        let executed = executed_scope(&prepared.scope);
        let task = Task {
            request: job.request,
            scope: &scope_of(job.revision),
            executed: &executed,
            subject: prepared.scope.subject.as_deref(),
            patch: &prepared.patch,
        };
        let spec = Spec {
            checkout: checkout.to_owned(),
            launch_marker: job.marker.clone(),
            model: job.route.model.clone(),
            effort: job.route.effort.clone(),
            limits: self.limits,
            prompt: task.prompt(),
            output_schema: (job.route.harness == ExecutorHarness::Codex).then(output_schema),
            private_directory: self.make_directory(job.id).await?,
        };
        let telling = Telling {
            delegations: Arc::clone(self),
            job_id: job.id.to_owned(),
        };
        let launching = workers::launch(&spec, job.route.harness, environment, telling);
        let launched = Box::pin(launching).await.map_err(|error| {
            let kind = json!(error.kind);
            let kind = kind.as_str().unwrap_or_default();
            unavailable(format!("{} {kind}: {error}", error.harness.as_str()))
        });
        Ok((executed, launched?))
    }

    /// Waits for the end of a client, and writes it down once the store knows which process it was. The run counts until its
    /// directory is gone too.
    async fn follow(
        self: Arc<Self>,
        followed: Followed,
        launch: Launch,
        cancelled: CancellationToken,
        identified: oneshot::Receiver<()>,
    ) {
        let (stop, ending) = (launch.stop.clone(), self.host.jobs.token());
        let stopping = async {
            stop.terminate(tokio::select! {
                biased;
                () = cancelled.cancelled() => Termination::Cancel,
                () = ending.cancelled() => Termination::Shutdown,
            });
            std::future::pending::<Infallible>().await
        };
        let ended = tokio::select! {
            biased;
            ended = launch.outcome() => ended,
            never = stopping => match never {},
        };
        // What ends later than the engine is told to was stopped by it, and what ended before keeps its own end.
        let is_stopping = self.host.jobs.is_stopping();
        drop(identified.await);
        let id = followed.id();
        let lines = match ended {
            Ok(ended) => self.write_end(id, ended, is_stopping).await,
            // The engine lost sight of the client by a defect of its own. The row stays as it is.
            Err(_) => vec![write_failed(id, "panicked")],
        };
        if is_stopping {
            let mut untold = self.untold.lock().unwrap_or_else(PoisonError::into_inner);
            untold.extend(lines);
        } else {
            for line in lines {
                self.host.tell(format_args!("{line}"));
            }
        }
        self.remove_directory(id).await;
        drop(followed);
    }

    /// Gives what there is to tell of it.
    async fn write_end(&self, id: &str, ended: workers::Outcome, is_stopping: bool) -> Vec<String> {
        let number = |number: Option<String>| number.unwrap_or_else(|| "null".to_owned());
        let exit = number(ended.exit_code.map(|code| code.to_string()));
        let turns = number(ended.num_turns.map(|turns| turns.to_string()));
        let conclusion = Conclusion::of(&ended, is_stopping);
        let (word, kind, verdict) = (conclusion.word(), conclusion.kind, conclusion.verdict);
        let (job, at) = (id.to_owned(), self.host.now().to_string());
        let written = self.host.store.write(move |writer| {
            let end = Transition {
                at: at.clone(),
                from_states: None,
                patch: Patch {
                    state: Field::Set(conclusion.state),
                    outcome: conclusion.outcome(&ended, &at),
                    ..Patch::default()
                },
            };
            if change(writer, &job, &end)? {
                let checked = record_delegation_evaluation(writer, &conclusion.check(&job, &at))?;
                return Ok((true, false, checked["kind"].as_str().map(str::to_owned)));
            }
            // It was taken for lost while it ran. Its end is known now, so it holds nothing any more.
            let (evidence, outcome) = (ReleaseEvidence::OutcomeRecordedLate, conclusion.outcome(&ended, &at));
            let released = release_delegation_job_reservation(writer, &job, &at, evidence, Some(&outcome))?;
            Ok((false, released["applied"] == true, None))
        });
        match written.await {
            Ok((is_applied, is_late, checked)) => {
                let checked = checked.map(|recorded| {
                    let verdict = verdict.as_str();
                    format!("usage-engine delegation=output-check job={id} verdict={verdict} recorded={recorded}")
                });
                let ended = format!(
                    "usage-engine delegation={word} job={id} result={} exit={exit} turns={turns} applied={is_applied} \
                     late={is_late}",
                    kind.as_str()
                );
                checked.into_iter().chain([ended]).collect()
            }
            Err(error) => vec![write_failed(id, error.reason())],
        }
    }

    async fn make_directory(&self, id: &str) -> Result<PathBuf, Refusal> {
        let (directories, id) = (self.directories.clone(), id.to_owned());
        let made = tokio::task::spawn_blocking(move || directories.make(&id)).await;
        // What went wrong there would tell a path. Only the class of the error is named, as in the TypeScript engine.
        made.ok().and_then(Result::ok).ok_or_else(|| unavailable("Error"))
    }

    async fn remove_directory(&self, id: &str) {
        let (directories, id) = (self.directories.clone(), id.to_owned());
        drop(tokio::task::spawn_blocking(move || directories.remove(&id)).await);
    }
}

fn answer(id: &str, state: JobState) -> Output {
    Output::DelegationStart {
        job: Some(Job {
            job_id: id.to_owned(),
            reused: false,
            state,
        }),
        refusal: None,
    }
}

/// `reason` is a closed word.
fn write_failed(id: &str, reason: &str) -> String {
    format!("usage-engine delegation=write-failed job={id} reason={reason}")
}

/// What the client was shown of the change.
fn executed_scope(scope: &clients::Scope) -> ExecutedScope {
    let count = |count: usize| u64::try_from(count).unwrap_or(u64::MAX);
    let files = scope.files.iter().filter(|file| !is_longer(&file.path, MAX_PATH));
    ExecutedScope {
        file_count: count(scope.file_count),
        files: files
            .take(MAX_FILES)
            .map(|file| ExecutedFile {
                // Whoever reads it must not take for shown what was not.
                coverage: FileCoverage::parse(file.coverage).unwrap_or(FileCoverage::Omitted),
                path: file.path.clone(),
            })
            .collect(),
        included_bytes: count(scope.included_bytes),
        patch_bytes: count(scope.patch_bytes),
        patch_sha256: scope.patch_sha256.clone(),
        is_truncated: scope.truncated || scope.included_bytes < scope.patch_bytes,
        is_working_tree_dirty: scope.working_tree_dirty,
    }
}

/// Writes down what a client tells while it works.
pub(super) struct Telling {
    pub(super) delegations: Arc<Delegations>,
    pub(super) job_id: String,
}

impl Events for Telling {
    async fn record(&self, event: Event) -> bool {
        // Once the engine ends, the end of the job says the rest.
        if self.delegations.host.jobs.is_stopping() {
            return true;
        }
        let patch = match event {
            Event::Init {
                native_session_id,
                resolved_model,
            } => Patch {
                state: Field::Set(JobState::Running),
                outcome: Outcome {
                    model_resolved: resolved_model.map_or(Field::Absent, |model| Field::Set(Some(model))),
                    native_session_id: Field::Set(Some(native_session_id)),
                    ..Outcome::default()
                },
                ..Patch::default()
            },
            Event::Heartbeat => Patch::default(),
        };
        let (delegations, id) = (Arc::clone(&self.delegations), self.job_id.clone());
        // Whoever waits for it may be done with the client, and the store leaves out what nobody waits for.
        let writing = tokio::spawn(async move { delegations.change(&id, |_| patch).await });
        matches!(writing.await, Ok(Ok(_)))
    }
}
