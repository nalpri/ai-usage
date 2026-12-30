//! The reviews that this engine starts, follows and stops, each in a client that can only read.
//!
//! One command does all of it. It reads what is known of the session and of the clients, lets go of what lost reviews of
//! the session hold for nothing, decides ([`decision`]), asks the policy that delegations have too ([`policy`]), writes
//! the attempt down with the commits that it holds, and starts a client on exactly those. The client then works behind
//! the engine ([`runs`]), and what it tells and how it ends goes to the same row.
//!
//! Nothing is started twice, and nothing is started again by itself. No process is stopped or taken over that this engine
//! did not start.

mod decision;
mod policy;
mod runs;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::Arc;

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::bounds;
use ai_usage_control::command::ReviewTarget;
use ai_usage_control::identity;
use ai_usage_control::output::{
    Attempt, AttemptRefusal, AttemptStop, Output, Refused, ReleaseEvidence, ReservationRelease, bound_message,
};
use ai_usage_domain::executor::{ExecutorHarness, ExecutorObservation};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::review::{AttemptResultKind, AttemptState};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::time_zone;
use ai_usage_sources::executors::observe;
use ai_usage_sources::reviews::{
    self as clients, Event, Events, Harness, Kind, Launch, Limits, ProcessScan, ResultKind, Spec, find_processes,
};
use ai_usage_store::quota_read::{QuotaFilter, latest_observations};
use ai_usage_store::reviews::executors::query_latest_executor_observations;
use ai_usage_store::reviews::{Attempts, Query, Session, query_review_attempts, query_review_target_resolution};
use ai_usage_store::{StoreError, StoreSnapshot, reviews as stored};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::reviews::{
    Evidence, Field, NewReviewAttempt, Outcome, Patch, RequestResult, ReviewTarget as StoredTarget, State, Transition,
    mark_review_attempts_lost, release_review_attempt_reservation, request_review_attempt, transition_review_attempt,
};
use ai_usage_work::routing::candidates::{Known, candidates};
use ai_usage_work::routing::declarations::Declaration;
use ai_usage_work::routing::{Target, TargetKind};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::commands::CommandFailure;
use crate::events;
use crate::own_machine::OwnMachine;
use crate::report;
use crate::store::{Store, WriteError};
use decision::{Chosen, NamedCheckout, Question, Refusal, Unresolved, decide, idempotency_key, named, refusal};
use policy::{Admission, Rules};
use runs::{Followed, Runs};

/// The states of a review that may have a process.
const LIVE: [AttemptState; 3] = [AttemptState::Requested, AttemptState::Starting, AttemptState::Running];
const WITHOUT_PROCESS: &str =
    "engine stopped before this attempt had a tracked process; verify in the harness (the target stays reserved)";
const STOPPED_HERE: &str = "stopped at engine shutdown: the engine terminated its process and saw it exit";
/// No name of a program and no place for one, so that nobody is asked who is signed in to Codex.
const NO_PROGRAM: &str = "no/program";

type Answer = Result<Output, CommandFailure>;

pub(crate) struct Reviews {
    clock: Clock,
    environment: Environment,
    files: ConfigFiles,
    limits: Limits,
    machine: OwnMachine,
    runs: Runs,
    store: Store,
}

/// Why a review does not begin.
enum NotStarted {
    /// It may not. Whoever asked is told, and the session keeps it.
    Refused(Refusal),
    Failed(CommandFailure),
}

impl From<Refusal> for NotStarted {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

impl From<CommandFailure> for NotStarted {
    fn from(failure: CommandFailure) -> Self {
        Self::Failed(failure)
    }
}

impl From<WriteError> for NotStarted {
    fn from(error: WriteError) -> Self {
        Self::Failed(error.into())
    }
}

/// A review as the store has it, as far as its place is concerned. It is also read from a row that is no attempt any more.
struct Held {
    id: String,
    ended_at: Option<String>,
    /// What its process would be found by. A review of Codex has nothing like it.
    marker: Option<String>,
    state: AttemptState,
}

impl Held {
    fn of(row: &Value) -> Option<Self> {
        let marker = text(&row["launchSessionId"]);
        Some(Self {
            id: text(&row["attemptId"])?,
            ended_at: text(&row["endedAt"]),
            marker: marker.filter(|_| row["executorHarness"] != ExecutorHarness::Codex.as_str()),
            state: AttemptState::parse(row["state"].as_str()?)?,
        })
    }

    fn all(attempts: &Attempts) -> Vec<Self> {
        let rows = attempts.attempts.iter().chain(&attempts.unreadable);
        rows.filter_map(Self::of).collect()
    }
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

/// What the store says of a session and of the clients, at one moment.
struct Facts {
    /// The reviews of the session that hold their place.
    attempts: Attempts,
    /// The last observation of each client.
    executors: Vec<ExecutorObservation>,
    quotas: Vec<ProviderStatus>,
    /// The session as Claude Desktop knows it, and as it was collected.
    session: Value,
}

impl Facts {
    fn read(store: &StoreSnapshot, machine_id: &str, session: &ReviewTarget) -> Result<Self, StoreError> {
        let zone = time_zone::of_host();
        let (harness, source) = (&session.harness, &session.source_session_id);
        let query = Query {
            machine_id: Some(machine_id.to_owned()),
            reserving: true,
            target: Some(Session {
                harness: harness.clone(),
                source_session_id: source.clone(),
            }),
            ..Query::default()
        };
        let desktop = session.desktop_session_id.as_deref();
        Ok(Self {
            attempts: query_review_attempts(store, &query)?,
            executors: query_latest_executor_observations(store, machine_id, &zone)?,
            quotas: quotas(store, machine_id, &zone)?,
            session: query_review_target_resolution(store, machine_id, harness, source, desktop)?,
        })
    }
}

/// The limits of the accounts of this machine, as they were last read.
fn quotas(store: &StoreSnapshot, machine_id: &str, zone: &TimeZone) -> Result<Vec<ProviderStatus>, StoreError> {
    let filter = QuotaFilter {
        machine_id: Some(machine_id),
        provider_key: None,
    };
    let readings = latest_observations(store, filter, zone)?.observations;
    let shown = readings
        .into_iter()
        .map(|reading| ProviderStatus::of_latest(reading.observation, &reading.last_observed_at, zone));
    Ok(shown.collect())
}

/// One request for a review, with what each of its rows says.
struct Asked {
    at: Instant,
    candidate_id: String,
    checkout: Option<NamedCheckout>,
    /// The client that was asked for, as far as it is declared.
    harness: ExecutorHarness,
    idempotency_key: String,
    machine_id: String,
    session: ReviewTarget,
    target: Target,
    /// What the store knows of the session.
    known: Value,
}

impl Asked {
    fn row(&self, state: State) -> NewReviewAttempt {
        let (desktop, session) = (&self.known["desktop"], &self.known["session"]);
        NewReviewAttempt {
            attempt_id: None,
            candidate_id: self.candidate_id.clone(),
            declaration: None,
            executor_harness: self.harness.as_str().to_owned(),
            failure_reason: None,
            idempotency_key: self.idempotency_key.clone(),
            launch_session_id: None,
            machine_id: self.machine_id.clone(),
            requested_at: self.at.to_string(),
            reservation: None,
            state,
            target: StoredTarget {
                checkout_origin: self.checkout.as_ref().map(|checkout| checkout.origin.to_owned()),
                checkout_path: self.checkout.as_ref().map(|checkout| checkout.path.clone()),
                // Of the session that was found. One that was named and does not exist is not kept.
                desktop_session_id: text(&desktop["desktopSessionId"]),
                harness: self.session.harness.clone(),
                project_label: text(&session["projectLabel"]),
                session_title: text(&desktop["title"]).or_else(|| text(&session["name"])),
                source_session_id: self.session.source_session_id.clone(),
            },
        }
    }
}

impl Reviews {
    pub(crate) fn new(
        clock: Clock,
        environment: Environment,
        files: ConfigFiles,
        machine: OwnMachine,
        store: Store,
    ) -> Self {
        Self {
            clock,
            environment,
            files,
            limits: Limits::default(),
            machine,
            runs: Runs::default(),
            store,
        }
    }

    /// Starts a review of a session with one route, unless something stands in the way. That is an answer too.
    pub(crate) async fn start(self: &Arc<Self>, candidate_id: &str, session: &ReviewTarget) -> Answer {
        let Some(start) = self.runs.hold_start() else {
            return Err(CommandFailure::Stopping);
        };
        let (reviews, candidate_id, session) = (Arc::clone(self), candidate_id.to_owned(), session.clone());
        // Once begun it goes on to where the client is followed, whoever still waits for it.
        let starting = tokio::spawn(async move {
            let started = Box::pin(reviews.begin(candidate_id, session)).await;
            drop(start);
            started
        });
        starting.await.unwrap_or(Err(CommandFailure::Panicked))
    }

    async fn begin(self: &Arc<Self>, candidate_id: String, session: ReviewTarget) -> Answer {
        let machine_id = self.machine.current().id;
        if !decision::is_machine_id(&machine_id) {
            return Err(CommandFailure::NotAnswered);
        }
        let at = self.now();
        let rules = self.rules(&machine_id).await?;
        let (here, wanted) = (machine_id.clone(), session.clone());
        let facts = self.look(move |store| Facts::read(store, &here, &wanted)).await?;
        let checkout = NamedCheckout::of(&facts.session);
        let idempotency_key = idempotency_key(&machine_id, &session, checkout.as_ref());
        let is_same = |attempt: &&Value| attempt["idempotencyKey"] == idempotency_key.as_str();
        let same = facts.attempts.attempts.iter().filter(is_same).filter_map(Held::of);
        if let Some(live) = same.into_iter().find(|held| LIVE.contains(&held.state)) {
            return Ok(answer(&live.id, true, live.state));
        }
        let target = Target {
            kind: TargetKind::Session {
                harness: session.harness.clone(),
                session_id: session.source_session_id.clone(),
            },
            machine_id: machine_id.clone(),
            project: text(&facts.session["session"]["projectLabel"]),
        };
        let known = Known {
            declarations: &rules.declarations,
            executors: &facts.executors,
            now: at,
            quotas: &facts.quotas,
        };
        let asked = Asked {
            at,
            harness: harness_of(known, &target, &candidate_id),
            candidate_id,
            checkout,
            idempotency_key,
            machine_id,
            session,
            target,
            known: facts.session,
        };
        match self.begin_if_allowed(&asked, known, &rules, &facts.attempts).await {
            Ok(answer) => Ok(answer),
            Err(NotStarted::Refused(refusal)) => self.refuse(&asked, refusal).await,
            Err(NotStarted::Failed(failure)) => Err(failure),
        }
    }

    async fn begin_if_allowed(
        self: &Arc<Self>,
        asked: &Asked,
        known: Known<'_>,
        rules: &Rules,
        attempts: &Attempts,
    ) -> Result<Output, NotStarted> {
        // A lost review holds its place until the process that it started is shown to be gone.
        let mut unresolved = None;
        for lost in Held::all(attempts) {
            if lost.state == AttemptState::Lost {
                let still = self.settle(&lost).await?;
                unresolved = unresolved.or(still);
            }
        }
        let live = attempts.attempts.iter().filter_map(Held::of);
        let live = live.into_iter().find(|held| LIVE.contains(&held.state));
        let chosen = decide(Question {
            candidate_id: &asked.candidate_id,
            checkout: asked.checkout.as_ref(),
            known,
            live_attempt: live.as_ref().map(|live| live.id.as_str()),
            review_targets: &rules.targets,
            target: &asked.target,
            unresolved: unresolved.as_ref(),
        })?;
        let admission = self
            .admit(&asked.machine_id, &asked.candidate_id, &chosen.checkout)
            .await?;
        self.confirm_account(&asked.machine_id, &chosen.declaration).await?;

        let Admission {
            checkout,
            reservation,
            revision,
        } = admission;
        let row = asked.row(State::Requested);
        let row = NewReviewAttempt {
            declaration: Some(decision::snapshot(&chosen.declaration)),
            launch_session_id: Some(Uuid::new_v4().to_string()),
            reservation: Some(reservation),
            target: StoredTarget {
                // Where it runs, and what it holds. The origin says how the session led there.
                checkout_path: Some(checkout.to_string_lossy().into_owned()),
                ..row.target
            },
            ..row
        };
        // The store looks once more, and nobody else writes in between.
        let requested = self
            .store
            .write(move |writer| request_review_attempt(writer, &row))
            .await?;
        let attempt = match requested {
            RequestResult::Inserted { attempt, .. } => attempt,
            RequestResult::TargetReserved { message, .. } => {
                return Err(refusal(AttemptRefusal::TargetReserved, message).into());
            }
            RequestResult::PoolBusy { message, .. } => return Err(refusal(AttemptRefusal::PoolBusy, message).into()),
            RequestResult::Reused { attempt, .. } => {
                let same = Held::of(&attempt).ok_or(CommandFailure::NotAnswered)?;
                // It was lost since the first look. It still holds its place, and gets no twin.
                if same.state == AttemptState::Lost
                    && let Some(unresolved) = self.settle(&same).await?
                {
                    return Err(unresolved.refusal().into());
                }
                return Ok(answer(&same.id, true, same.state));
            }
        };
        let (Some(id), Some(launch_session_id)) = (text(&attempt["attemptId"]), text(&attempt["launchSessionId"]))
        else {
            return Err(CommandFailure::NotAnswered.into());
        };
        let spec = Spec {
            checkout,
            launch_session_id,
            model: chosen.model.clone(),
            effort: chosen.declaration.effort.clone(),
            session_title: text(&attempt["target"]["sessionTitle"]),
            // Never what is checked out by now.
            revision: Some(revision),
            limits: self.limits,
        };
        Ok(self.launch(&id, &chosen, &spec).await?)
    }

    /// Keeps that a review was refused, which holds nothing, and tells why.
    async fn refuse(&self, asked: &Asked, refusal: Refusal) -> Answer {
        let Refused { message, reason } = refusal;
        let row = NewReviewAttempt {
            failure_reason: Some(format!("{}: {message}", reason.as_str())),
            ..asked.row(State::Refused)
        };
        let refused = self
            .store
            .write(move |writer| request_review_attempt(writer, &row))
            .await?;
        let RequestResult::Inserted { attempt, .. } = refused else {
            return Err(CommandFailure::NotAnswered);
        };
        let id = text(&attempt["attemptId"]).ok_or(CommandFailure::NotAnswered)?;
        report::line(format_args!(
            "usage-engine review-attempt=refused attempt={id} reason={reason}"
        ));
        Ok(Output::ReviewAttempt {
            attempt: Attempt {
                attempt_id: id,
                reused: false,
                state: AttemptState::Refused,
            },
            refusal: Some(Refused {
                message: bound_message(&message),
                reason,
            }),
        })
    }

    /// Asks Claude Code who is signed in, right before a review that one account is meant for. What was observed is as old
    /// as the last look at the clients, and nobody else may pay for the review. Codex says it in the process that reviews.
    async fn confirm_account(&self, machine_id: &str, declaration: &Declaration) -> Result<(), NotStarted> {
        let pin = declaration.account_fingerprint.as_deref();
        let Some(pin) = pin.filter(|_| declaration.harness == ExecutorHarness::ClaudeCode) else {
            return Ok(());
        };
        let environment = self.environment.clone().with("AI_USAGE_CODEX_EXECUTABLE", NO_PROGRAM);
        let seen = observe(&environment, machine_id, &self.clock, &CancellationToken::new()).await;
        let (account, evidence) = match seen {
            Ok(seen) => {
                let claude = seen
                    .into_iter()
                    .find(|seen| seen.harness == ExecutorHarness::ClaudeCode);
                claude.map_or_else(Default::default, |seen| (seen.account_fingerprint, seen.auth_evidence))
            }
            Err(error) => (None, error.to_string()),
        };
        let message = match account {
            Some(account) if account == pin => return Ok(()),
            Some(account) => format!(
                "Claude Code is now signed in to another account (fingerprint {account}) than the pin {pin}: sign back in \
                 to that account, or re-declare accountFingerprint and declaredAt"
            ),
            None => format!(
                "the signed-in account could not be confirmed against the pin {pin} at start ({evidence}); qualify again"
            ),
        };
        Err(refusal(AttemptRefusal::IdentityChanged, message).into())
    }

    /// Starts the client of an attempt that has its place, and follows it from the moment that it is there.
    async fn launch(self: &Arc<Self>, id: &str, chosen: &Chosen, spec: &Spec) -> Answer {
        let stopping = CancellationToken::new();
        let launch = match self.start_client(id, chosen, spec, &stopping).await {
            Ok(launch) => launch,
            Err(reason) => {
                let kind = reason.split(':').next().unwrap_or_default().to_owned();
                let outcome = Outcome {
                    ended_at: Field::Set(Some(self.now().to_string())),
                    failure_reason: Field::Set(Some(reason)),
                    result_kind: Field::Set(Some(AttemptResultKind::Error)),
                    ..Outcome::default()
                };
                let failed = Patch {
                    state: Field::Set(AttemptState::Failed),
                    outcome,
                    ..Patch::default()
                };
                self.change(id, failed).await?;
                report::line(format_args!(
                    "usage-engine review-attempt=failed attempt={id} reason={kind}"
                ));
                return Ok(answer(id, false, AttemptState::Failed));
            }
        };
        let (pid, scope, guarantee) = (launch.pid, json!(launch.scope), launch.guarantee.clone());
        let followed = self.runs.follow(id, pid, stopping.clone());
        let (identified, is_identified) = oneshot::channel();
        tokio::spawn(Arc::clone(self).follow(followed, launch, is_identified));

        let (attempt, at) = (id.to_owned(), self.now().to_string());
        let written = self.store.write(move |writer| {
            let what_it_is = |state| Transition {
                at: at.clone(),
                from_states: None,
                patch: Patch {
                    state,
                    started_at: Field::Set(Some(at.clone())),
                    scope: Field::Set(Some(scope.clone())),
                    guarantee: Field::Set(Some(guarantee.clone())),
                    outcome: Outcome {
                        pid: Field::Set(Some(i64::from(pid))),
                        ..Outcome::default()
                    },
                },
            };
            if change(writer, &attempt, &what_it_is(Field::Set(AttemptState::Starting)))? {
                return Ok(true);
            }
            // The client has said already that it runs. The store lets no state go back.
            change(writer, &attempt, &what_it_is(Field::Absent))?;
            Ok(false)
        });
        let written = written.await;
        if written.is_err() {
            // The store does not know which process it is, and nobody else would.
            stopping.cancel();
        }
        // Its end may be written from now on.
        drop(identified);
        let state = if written? {
            AttemptState::Starting
        } else {
            self.state_of(id).await?
        };
        report::line(format_args!(
            "usage-engine review-attempt={} attempt={id} pid={pid}",
            state.as_str()
        ));
        Ok(answer(id, false, state))
    }

    /// An error is the reason that is kept.
    async fn start_client(
        self: &Arc<Self>,
        id: &str,
        chosen: &Chosen,
        spec: &Spec,
        stopping: &CancellationToken,
    ) -> Result<Launch, String> {
        if self.runs.is_stopping() {
            return Err("executor-unavailable: Error".to_owned());
        }
        let pin = chosen.declaration.account_fingerprint.as_deref();
        let harness = match (chosen.declaration.harness, pin) {
            (ExecutorHarness::ClaudeCode, _) => Harness::Claude {
                managed_settings_paths: None,
            },
            (ExecutorHarness::Codex, Some(account_fingerprint)) => Harness::Codex {
                account_fingerprint,
                clock: &self.clock,
            },
            (ExecutorHarness::Codex, None) => {
                return Err("identity-changed: Codex requires a pinned account".to_owned());
            }
        };
        let telling = Telling {
            attempt_id: id.to_owned(),
            reviews: Arc::clone(self),
        };
        let launched = clients::launch(spec, harness, &self.environment, telling, stopping);
        Box::pin(launched).await.map_err(|error| error.failure_reason())
    }

    /// Waits for the end of a client, and writes it down once the store knows which process it was.
    async fn follow(self: Arc<Self>, followed: Followed, launch: Launch, identified: oneshot::Receiver<()>) {
        let ended = launch.outcome().await;
        // What ends later than the engine is told to was stopped by it, and what ended before keeps its own end.
        let is_stopping = self.runs.is_stopping();
        drop(identified.await);
        self.write_end(followed.attempt_id(), ended.ok(), is_stopping).await;
        drop(followed);
    }

    /// `None` when the engine lost sight of the client by a defect of its own.
    async fn write_end(&self, id: &str, ended: Option<clients::Outcome>, is_stopping: bool) {
        let (attempt, at) = (id.to_owned(), self.now().to_string());
        let is_stopped_here = is_stopping && ended.as_ref().is_some_and(|ended| ended.kind == Kind::Failed);
        let word = match &ended {
            _ if is_stopped_here => "stopped",
            Some(ended) => state_of_end(ended.kind).as_str(),
            None => AttemptState::Lost.as_str(),
        };
        let number = |number: Option<String>| number.unwrap_or_else(|| "null".to_owned());
        let exit = number(
            ended
                .as_ref()
                .and_then(|ended| ended.exit_code)
                .map(|code| code.to_string()),
        );
        let turns = number(
            ended
                .as_ref()
                .and_then(|ended| ended.num_turns)
                .map(|turns| turns.to_string()),
        );
        let written = self.store.write(move |writer| {
            let mut patch = Patch {
                state: Field::Set(
                    ended
                        .as_ref()
                        .map_or(AttemptState::Lost, |ended| state_of_end(ended.kind)),
                ),
                outcome: match &ended {
                    Some(ended) => outcome_of(ended, &at),
                    None => Outcome {
                        ended_at: Field::Set(Some(at.clone())),
                        failure_reason: Field::Set(Some(clients::LaunchError::SupervisorLost.failure_reason())),
                        ..Outcome::default()
                    },
                },
                ..Patch::default()
            };
            if is_stopped_here {
                let reason = ended.as_ref().and_then(|ended| ended.failure_reason.as_deref());
                let reason = format!("{STOPPED_HERE} ({})", reason.unwrap_or("no reason"));
                patch.outcome.failure_reason = Field::Set(Some(reason));
                patch.outcome.result_kind = Field::Set(Some(AttemptResultKind::Error));
            }
            let end = Transition {
                at: at.clone(),
                from_states: None,
                patch,
            };
            let is_applied = change(writer, &attempt, &end)?;
            let is_late = match ended {
                // It was taken for lost while it ran. Its end is known now, so it holds nothing any more.
                Some(ended) if !is_applied && ended.kind != Kind::Lost => {
                    let evidence = Evidence::OutcomeRecordedLate;
                    let outcome = outcome_of(&ended, &at);
                    let released = release_review_attempt_reservation(writer, &attempt, &at, evidence, Some(&outcome))?;
                    released["applied"] == true
                }
                Some(_) | None => false,
            };
            Ok((is_applied, is_late))
        });
        match written.await {
            Ok((is_applied, is_late)) => report::line(format_args!(
                "usage-engine review-attempt={word} attempt={id} exit={exit} turns={turns} applied={is_applied} \
                 late={is_late}"
            )),
            Err(error) => report::line(format_args!(
                "usage-engine review-attempt=write-failed attempt={id} reason={}",
                error.reason()
            )),
        }
    }

    /// Looks for the process of a lost review. `None` once it holds nothing any more, because no process carries its
    /// mark. Otherwise it keeps its place.
    async fn settle(&self, lost: &Held) -> Result<Option<Unresolved>, WriteError> {
        let still = |pids| {
            Ok(Some(Unresolved {
                attempt_id: lost.id.clone(),
                lost_at: lost.ended_at.clone(),
                marker: lost.marker.clone(),
                pids,
            }))
        };
        if let Some(pid) = self.runs.pid_of(&lost.id) {
            return still(Some(vec![pid]));
        }
        match self.look_for(lost).await {
            Some(ProcessScan::Found { pids }) => return still(Some(pids)),
            Some(ProcessScan::Unavailable { .. }) | None => return still(None),
            Some(ProcessScan::Absent) => {}
        }
        let (id, at) = (lost.id.clone(), self.now().to_string());
        let release = self
            .store
            .write(move |writer| release_review_attempt_reservation(writer, &id, &at, Evidence::ProcessAbsent, None));
        release.await?;
        report::line(format_args!(
            "usage-engine review-attempt=released attempt={} evidence=process-absent",
            lost.id
        ));
        Ok(None)
    }

    /// `None` when nothing would tell its process from any other.
    async fn look_for(&self, held: &Held) -> Option<ProcessScan> {
        let marker = held.marker.as_deref()?;
        Some(find_processes(ExecutorHarness::ClaudeCode, marker, &self.environment).await)
    }

    /// Asks the client of a review to end. It gets a moment for that, and what it said until then is kept.
    pub(crate) async fn stop(&self, id: &str) -> Answer {
        let answer = |result| {
            Ok(Output::ReviewAttemptStop {
                attempt_id: id.to_owned(),
                result,
            })
        };
        if self.runs.pid_of(id).is_none() {
            let rows = self.attempts(Query::default()).await?;
            let row = rows.attempts.iter().filter_map(Held::of).find(|held| held.id == id);
            let has_ended = row.is_some_and(|row| row.state != AttemptState::Lost && !LIVE.contains(&row.state));
            return answer(if has_ended {
                AttemptStop::AlreadyEnded
            } else {
                AttemptStop::NotOwned
            });
        }
        let outcome = Outcome {
            stop_requested_at: Field::Set(Some(self.now().to_string())),
            ..Outcome::default()
        };
        let asked = Patch {
            outcome,
            ..Patch::default()
        };
        if !self.change(id, asked).await? {
            return answer(AttemptStop::AlreadyEnded);
        }
        self.runs.stop(id);
        answer(AttemptStop::Requested)
    }

    /// Lets go of what a lost review holds, because a person says that it has ended. The engine looks for itself first:
    /// their word only counts where it cannot tell. Nothing is stopped.
    pub(crate) async fn release(&self, id: &str) -> Answer {
        let answer = |result, pids: &[u32]| Output::ReviewReservationRelease {
            attempt_id: id.to_owned(),
            evidence: None,
            pids: pids
                .iter()
                .take(bounds::RESERVATION_PROCESSES)
                .copied()
                .map(u64::from)
                .collect(),
            released_at: None,
            result,
        };
        let held = Query {
            reserving: true,
            ..Query::default()
        };
        let held = Held::all(&self.attempts(held).await?).into_iter();
        let lost = held
            .into_iter()
            .find(|held| held.id == id && held.state == AttemptState::Lost);
        let Some(lost) = lost else {
            return Ok(answer(ReservationRelease::NotHeld, &[]));
        };
        if let Some(pid) = self.runs.pid_of(id) {
            return Ok(answer(ReservationRelease::ProcessFound, &[pid]));
        }
        let (evidence, told) = match self.look_for(&lost).await {
            Some(ProcessScan::Found { pids }) => return Ok(answer(ReservationRelease::ProcessFound, &pids)),
            Some(ProcessScan::Absent) => (Evidence::ProcessAbsent, ReleaseEvidence::ProcessAbsent),
            Some(ProcessScan::Unavailable { .. }) | None => {
                (Evidence::OperatorDeclaredEnded, ReleaseEvidence::OperatorDeclaredEnded)
            }
        };
        let at = self.now().to_string();
        let release = self
            .store
            .write(move |writer| release_review_attempt_reservation(writer, &lost.id, &at, evidence, None));
        let released = release.await?;
        // Somebody else may have done it in the meantime, with another evidence.
        if released["applied"] != true || released["recorded"] != true {
            return Ok(answer(ReservationRelease::NotHeld, &[]));
        }
        let released_at = released["releasedAt"].as_str().map(identity::Instant::parse);
        let Some(Ok(released_at)) = released_at.filter(|_| released["releaseEvidence"] == evidence.as_str()) else {
            return Err(CommandFailure::NotAnswered);
        };
        report::line(format_args!(
            "usage-engine review-attempt=released attempt={id} evidence={}",
            evidence.as_str()
        ));
        Ok(Output::ReviewReservationRelease {
            attempt_id: id.to_owned(),
            evidence: Some(told),
            pids: Vec::new(),
            released_at: Some(released_at),
            result: ReservationRelease::Released,
        })
    }

    /// Takes the reviews that an engine before this one did not end for lost. Each one keeps its place, unless no process
    /// carries its mark. Before the first command, and once: it means every review that is not over.
    pub(crate) async fn recover(&self) -> Result<(), WriteError> {
        let (machine_id, at) = (self.machine.current().id, self.now().to_string());
        let mut scans = HashMap::new();
        for live in Held::all(&self.attempts(live()).await?) {
            if let Some(scan) = self.look_for(&live).await {
                scans.insert(live.id, scan);
            }
        }
        let recovery = self.store.write(move |writer| {
            let lost = mark_review_attempts_lost(writer, &machine_id, &at, |row| {
                format!("engine restarted while {}; {}", row.state, told(scans.get(&row.id)))
            })?;
            let lost: Vec<String> = lost["lost"].as_array().into_iter().flatten().filter_map(text).collect();
            let is_gone = |id: &&String| scans.get(*id) == Some(&ProcessScan::Absent);
            for id in lost.iter().filter(is_gone) {
                release_review_attempt_reservation(writer, id, &at, Evidence::ProcessAbsent, None)?;
            }
            Ok((lost.len(), lost.iter().filter(|id| !is_gone(id)).count()))
        });
        let (lost, held) = recovery.await?;
        if lost > 0 {
            report::line(format_args!(
                "usage-engine review-attempt=lost count={lost} held={held} phase=startup"
            ));
        }
        Ok(())
    }

    /// Stops the clients, and returns once the end of each one is written. A review that still has none is lost then.
    /// Nothing starts any more.
    pub(crate) async fn shut_down(&self) -> Result<(), WriteError> {
        let stopped = self.runs.stop_all().await;
        let left = self.attempts(live()).await?.attempts.len();
        if left == 0 {
            if stopped > 0 {
                report::line(format_args!(
                    "usage-engine review-attempt=stopped count={stopped} phase=shutdown"
                ));
            }
            return Ok(());
        }
        let (machine_id, at) = (self.machine.current().id, self.now().to_string());
        let lose = self
            .store
            .write(move |writer| mark_review_attempts_lost(writer, &machine_id, &at, |_| WITHOUT_PROCESS.to_owned()));
        lose.await?;
        report::line(format_args!(
            "usage-engine review-attempt=lost count={left} stopped={stopped} phase=shutdown"
        ));
        Ok(())
    }

    fn now(&self) -> Instant {
        Instant::from(self.clock.now())
    }

    async fn rules(&self, machine_id: &str) -> Result<Rules, CommandFailure> {
        let (files, machine_id) = (self.files.clone(), machine_id.to_owned());
        let reading = tokio::task::spawn_blocking(move || Rules::read(&files, &machine_id));
        let rules = reading.await.map_err(|_| CommandFailure::Panicked)?;
        rules.map_err(|error| CommandFailure::ConfigurationRefused(events::of_configuration(&error)))
    }

    /// Reads the store as it is now.
    async fn look<T: Send + 'static>(
        &self,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, WriteError> {
        let store = self.store.clone();
        let reading = tokio::task::spawn_blocking(move || read(&StoreSnapshot::open(store.database())?));
        Ok(reading.await.map_err(|_| WriteError::Closed)??)
    }

    /// The reviews of this machine.
    async fn attempts(&self, query: Query) -> Result<Attempts, WriteError> {
        let query = Query {
            machine_id: Some(self.machine.current().id),
            ..query
        };
        self.look(move |store| query_review_attempts(store, &query)).await
    }

    async fn state_of(&self, id: &str) -> Result<AttemptState, CommandFailure> {
        let id = id.to_owned();
        let read = move |store: &StoreSnapshot| {
            store.read("queryReviewAttempts", |connection| {
                stored::read_attempt(connection, &id)
            })
        };
        let attempt = self.look(read).await?.as_ref().and_then(Held::of);
        attempt.map(|attempt| attempt.state).ok_or(CommandFailure::NotAnswered)
    }

    /// Changes a review that is not over. `false` when it is.
    async fn change(&self, id: &str, patch: Patch) -> Result<bool, WriteError> {
        let id = id.to_owned();
        let transition = Transition {
            at: self.now().to_string(),
            from_states: None,
            patch,
        };
        self.store.write(move |writer| change(writer, &id, &transition)).await
    }
}

fn change(writer: &mut StoreWriter, id: &str, transition: &Transition) -> Result<bool, StoreError> {
    Ok(transition_review_attempt(writer, id, transition)?["applied"] == true)
}

fn live() -> Query {
    Query {
        states: LIVE.map(|state| state.as_str().to_owned()).to_vec(),
        ..Query::default()
    }
}

fn answer(id: &str, reused: bool, state: AttemptState) -> Output {
    Output::ReviewAttempt {
        attempt: Attempt {
            attempt_id: id.to_owned(),
            reused,
            state,
        },
        refusal: None,
    }
}

/// The client of a route that is declared, on whatever machine. The usual one stands for the others.
fn harness_of(known: Known<'_>, target: &Target, candidate_id: &str) -> ExecutorHarness {
    let candidates = candidates(known, target);
    let candidate = candidates.iter().find(|candidate| candidate.id == candidate_id);
    let declaration = candidate.and_then(|candidate| candidate.declaration);
    declaration.map_or(ExecutorHarness::ClaudeCode, |declaration| declaration.harness)
}

const fn state_of_end(kind: Kind) -> AttemptState {
    match kind {
        Kind::Failed => AttemptState::Failed,
        Kind::Finished => AttemptState::Finished,
        Kind::Lost => AttemptState::Lost,
    }
}

fn outcome_of(ended: &clients::Outcome, at: &str) -> Outcome {
    let number = |number: u64| i64::try_from(number).unwrap_or(i64::MAX);
    let turn = ended.codex.as_ref();
    Outcome {
        duration_ms: Field::Set(Some(number(ended.duration_ms))),
        ended_at: Field::Set(Some(at.to_owned())),
        exit_code: Field::Set(ended.exit_code.map(i64::from)),
        failure_reason: Field::Set(ended.failure_reason.clone()),
        native_session_id: Field::Set(ended.native_session_id.clone()),
        native_turn_id: turn.map_or(Field::Absent, |turn| Field::Set(turn.native_turn_id.clone())),
        num_turns: Field::Set(ended.num_turns.map(number)),
        result_excerpt: Field::Set(ended.result_excerpt.clone()),
        result_kind: Field::Set(Some(match ended.result_kind {
            ResultKind::Error => AttemptResultKind::Error,
            ResultKind::Review => AttemptResultKind::Review,
            ResultKind::Timeout => AttemptResultKind::Timeout,
        })),
        stop_confirmed_at: turn.map_or(Field::Absent, |turn| {
            Field::Set(turn.stop_confirmed.then(|| at.to_owned()))
        }),
        // It ran no check, and says so.
        validations: Field::Set(Vec::new()),
        ..Outcome::default()
    }
}

/// What looking for the process of a review gave, for whoever reads why it is lost.
fn told(scan: Option<&ProcessScan>) -> String {
    match scan {
        Some(ProcessScan::Found { pids }) => format!(
            "a process carrying its launch marker still runs (pid {}); it is not adopted or stopped, and the target stays \
             reserved",
            named(pids)
        ),
        Some(ProcessScan::Unavailable { reason }) => {
            format!("the process table is not readable ({reason}); the target stays reserved")
        }
        Some(ProcessScan::Absent) => "no process carries its launch marker, so the reservation is released".to_owned(),
        None => "no independently verifiable process marker is available for this harness; the target stays reserved"
            .to_owned(),
    }
}

/// Writes down what a client tells while it reviews.
struct Telling {
    attempt_id: String,
    reviews: Arc<Reviews>,
}

impl Events for Telling {
    async fn record(&self, event: Event) -> bool {
        let running = |outcome| Patch {
            state: Field::Set(AttemptState::Running),
            outcome,
            ..Patch::default()
        };
        // Once the engine ends, the end of the review says the rest. Only by its turn could Codex be told to stop.
        let is_over = self.reviews.runs.is_stopping();
        let patch = match event {
            Event::Init(_) | Event::Heartbeat if is_over => return true,
            Event::Init(session) => running(Outcome {
                native_session_id: Field::Set(Some(session)),
                ..Outcome::default()
            }),
            Event::Heartbeat => Patch::default(),
            Event::Turn(turn) => Patch {
                outcome: Outcome {
                    native_turn_id: Field::Set(Some(turn)),
                    ..Outcome::default()
                },
                ..Patch::default()
            },
        };
        let (reviews, id) = (Arc::clone(&self.reviews), self.attempt_id.clone());
        // Whoever waits for it may be done with the client, and the store leaves out what nobody waits for.
        let writing = tokio::spawn(async move { reviews.change(&id, patch).await });
        matches!(writing.await, Ok(Ok(_)))
    }
}
