//! A job that somebody asks for: the choice of a route is held against what is known now, the decision is kept, and the
//! client is started.
//!
//! The qualification that the choice names is no promise. The request is judged once more, by the same rules, and whoever
//! is signed in is asked once more. The same key gives the same job again, before anything is looked at.

use std::sync::Arc;

use ai_usage_control::command::QualificationPurpose;
use ai_usage_control::output::{Job, Output, Refused, bound_message};
use ai_usage_domain::executor::{AuthState, ExecutorHarness};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::review::{JobRefusal, JobState};
use ai_usage_sources::executors::{ClaudeAccount, CodexSignIn, claude_account, codex_account, codex_sign_in};
use ai_usage_store::delegations::{Query, query_delegation_jobs, read_delegation_qualification};
use ai_usage_store_writer::delegations::{
    Limits, NewDelegationJob, Qualification, RequestResult, State, request_delegation_job,
};
use ai_usage_work::delegation::qualification::{Decision, Refusal, Route};
use ai_usage_work::delegation::request::{ACTION, Request};
use ai_usage_work::delegation::selection::{Choice, Selection};
use ai_usage_work::delegation::stored::{StoredQualification, decide};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::policy::Assessment;
use super::worker::Placed;
use super::{Answer, Delegations, describe, unread};
use crate::commands::CommandFailure;
use crate::store::WriteError;

/// Why a job does not begin.
enum NotStarted {
    /// It may not. Whoever asked is told, and the decision is kept.
    Refused(Refusal),
    Failed(CommandFailure),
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

fn refusal(reason: JobRefusal, message: impl Into<String>) -> NotStarted {
    let message = message.into();
    NotStarted::Refused(Refusal { message, reason })
}

/// One request for a job, with what each of its rows says.
struct Asked {
    assessed: Assessment,
    at: Instant,
    idempotency_key: String,
    machine_id: String,
    request: Request,
    request_digest: String,
    selection: Selection,
    selection_digest: String,
}

impl Asked {
    /// A row that names no route. The qualification in it is the one that was made just now.
    fn row(&self, state: State) -> Result<NewDelegationJob, CommandFailure> {
        let qualification = serde_json::to_value(&self.assessed.qualification).and_then(Qualification::try_from);
        // The TypeScript engine writes the members of a request in the order of the alphabet.
        let mut request = self.request.to_value();
        request.sort_all_objects();
        Ok(NewDelegationJob {
            account_scope: None,
            action: ACTION.to_owned(),
            checkout_path: self.assessed.checkout.as_ref().map(|checkout| checkout.path.clone()),
            context: None,
            effort: None,
            executor_harness: None,
            failure_reason: None,
            idempotency_key: self.idempotency_key.clone(),
            job_id: None,
            launch_marker: None,
            machine_id: self.machine_id.clone(),
            model_requested: None,
            pool_id: None,
            qualification: Some(qualification.map_err(|_| CommandFailure::NotAnswered)?),
            qualification_id: Some(self.selection.qualification_id().to_owned()),
            refusal_reason: None,
            request,
            request_digest: self.request_digest.clone(),
            requested_at: self.at.to_string(),
            retry_of: self.request.retry_of.clone(),
            route_id: None,
            scope: self.assessed.scope().map(|scope| json!(scope)),
            selection: Some(json!(self.selection)),
            selection_digest: Some(self.selection_digest.clone()),
            state,
            task_category: self.request.task_category.as_str().to_owned(),
        })
    }
}

impl Delegations {
    /// Starts the job that a choice asks for, unless something stands in the way. That is an answer too.
    pub(crate) async fn start(
        self: &Arc<Self>,
        idempotency_key: &str,
        request: &Map<String, Value>,
        selection: &Map<String, Value>,
    ) -> Answer {
        let Some(start) = self.host.jobs.hold_start() else {
            let message = "The engine is stopping; no delegation can start.";
            return Ok(refused(JobRefusal::EngineStopping, message));
        };
        let (delegations, key) = (Arc::clone(self), idempotency_key.to_owned());
        let (request, selection) = (Value::Object(request.clone()), Value::Object(selection.clone()));
        // Once begun it goes on to where the client is followed, whoever still waits for it.
        let starting = tokio::spawn(async move {
            let started = Box::pin(delegations.begin(key, &request, &selection)).await;
            drop(start);
            started
        });
        starting.await.unwrap_or(Err(CommandFailure::Panicked))
    }

    async fn begin(self: &Arc<Self>, key: String, request: &Value, selection: &Value) -> Answer {
        let machine_id = self.host.machine.current().id;
        let at = self.host.now();
        let request = match Request::read(request) {
            Ok(request) => request,
            Err(why) => {
                let Refusal { message, reason } = unread(why);
                return Ok(refused(reason, &message));
            }
        };
        let selection = match Selection::read(selection) {
            Ok(selection) => selection,
            Err(issues) => return Ok(refused(JobRefusal::InvalidRequest, &describe("selection", &issues))),
        };
        let (request_digest, selection_digest) = (request.digest(), selection.digest());
        let same = Query {
            idempotency_key: Some(key.clone()),
            limit: Some(1),
            machine_id: Some(machine_id.clone()),
            ..Query::default()
        };
        let same = self.host.look(move |store| query_delegation_jobs(store, &same)).await?;
        if let Some(job) = same.jobs.first() {
            let chosen = Selection::read(&job["selection"]);
            let is_same = job["requestDigest"] == request_digest.as_str()
                && chosen.is_ok_and(|chosen| chosen.digest() == selection_digest);
            if is_same {
                return again(job);
            }
            let id = job["jobId"].as_str().unwrap_or_default();
            let message = format!(
                "Idempotency key {key} already names job {id} for another request or selection; use a new key for new work."
            );
            return Ok(refused(JobRefusal::IdempotencyConflict, &message));
        }
        if let Some(before) = &request.retry_of
            && self.job(before).await?.is_none()
        {
            let message = format!("retryOf names job {before}, which this machine does not hold.");
            return Ok(refused(JobRefusal::InvalidRequest, &message));
        }
        self.host.settle_jobs(&machine_id).await?;
        let purpose = QualificationPurpose::Delegation;
        let assessed = self.host.assess(&machine_id, &request, purpose, at).await?;
        let (here, cited) = (machine_id.clone(), selection.qualification_id().to_owned());
        let cited = self
            .host
            .look(move |store| read_delegation_qualification(store, &here, &cited))
            .await?;
        let cited = StoredQualification::read(&cited["record"]["qualification"]);
        // The fresh qualification cannot vouch for itself: the digest and the time are those of what would begin.
        let decision = decide(&selection, cited.as_ref(), &assessed.qualification, &request_digest, at);
        let asked = Asked {
            assessed,
            at,
            idempotency_key: key,
            machine_id,
            request,
            request_digest,
            selection,
            selection_digest,
        };
        let route = match decision {
            Decision::Allowed(route) => route,
            Decision::Abstained => return self.keep(&asked, None).await,
            Decision::Refused(refusal) => {
                let refusal = in_the_words_of_the_store(&asked, refusal);
                return self.keep(&asked, Some(refusal)).await;
            }
        };
        match self.begin_if_allowed(&asked, &route).await {
            Ok(answer) => Ok(answer),
            Err(NotStarted::Refused(refusal)) => self.keep(&asked, Some(refusal)).await,
            Err(NotStarted::Failed(failure)) => Err(failure),
        }
    }

    async fn begin_if_allowed(self: &Arc<Self>, asked: &Asked, route: &Route) -> Result<Output, NotStarted> {
        // A route is only admitted when both are there.
        let (Some(checkout), Some(revision)) = (&asked.assessed.checkout, &asked.assessed.revision) else {
            return Err(CommandFailure::NotAnswered.into());
        };
        self.confirm_sign_in(&asked.assessed, route).await?;
        let marker = Uuid::new_v4().to_string();
        let row = NewDelegationJob {
            account_scope: route.account_scope.clone(),
            context: route.context.map(|context| context.as_str().to_owned()),
            effort: route.effort.clone(),
            executor_harness: Some(route.harness.as_str().to_owned()),
            launch_marker: Some(marker.clone()),
            model_requested: route.model.clone(),
            pool_id: Some(route.pool_id.clone()),
            route_id: Some(route.route_id.clone()),
            ..asked.row(State::Requested)?
        };
        let max_attempts = route.requirements.max_attempts;
        let limits = Limits {
            max_attempts: i64::from(max_attempts),
            max_concurrent: i64::from(route.requirements.max_concurrent),
        };
        // The store looks once more, and nobody else writes in between.
        let requested = self
            .host
            .store
            .write(move |writer| request_delegation_job(writer, &row, limits));
        let job = match requested.await? {
            RequestResult::Inserted { job } => job,
            RequestResult::Reused { job } => return Ok(again(&job)?),
            RequestResult::IdempotencyConflict { existing } => {
                return Ok(taken_key(&asked.idempotency_key, &existing.job_id));
            }
            RequestResult::TargetReserved { message, .. } => return Err(refusal(JobRefusal::TargetReserved, message)),
            RequestResult::PoolBusy { message, .. } => return Err(refusal(JobRefusal::PoolBusy, message)),
            RequestResult::AttemptsExhausted { count } => {
                let chain = asked.request.retry_of.as_deref().unwrap_or("this request");
                let message = format!(
                    "The retry chain of {chain} already counts {count} attempt(s); the limit is {max_attempts}."
                );
                return Err(refusal(JobRefusal::AttemptsExhausted, message));
            }
        };
        let id = job["jobId"].as_str().ok_or(CommandFailure::NotAnswered)?;
        let placed = Placed {
            id,
            checkout: &checkout.path,
            marker,
            request: &asked.request,
            revision,
            route,
        };
        Ok(self.launch(&placed).await?)
    }

    /// Asks the client who is signed in, right before a job. What was observed is as old as the last look at the clients.
    /// Nobody else may pay for the job than who was declared, and nobody may pay for it by the word.
    async fn confirm_sign_in(&self, assessed: &Assessment, route: &Route) -> Result<(), NotStarted> {
        let declaration = assessed.declaration_of(route);
        let pin = declaration.and_then(|declaration| declaration.account_fingerprint.as_deref());
        match route.harness {
            ExecutorHarness::ClaudeCode => match pin {
                Some(pin) => self.confirm_claude_account(pin).await,
                None => Ok(()),
            },
            ExecutorHarness::Codex => {
                self.confirm_codex_sign_in().await?;
                match pin {
                    Some(pin) => self.confirm_codex_account(pin).await,
                    None => Ok(()),
                }
            }
        }
    }

    async fn confirm_claude_account(&self, pin: &str) -> Result<(), NotStarted> {
        let ClaudeAccount { evidence, fingerprint } = claude_account(&self.host.environment).await;
        let message = match fingerprint {
            Some(account) if account == pin => return Ok(()),
            Some(account) => format!(
                "Claude Code is now signed in to another account (fingerprint {account}) than the pin {pin}: sign back in \
                 to that account, or re-declare accountFingerprint and declaredAt."
            ),
            None => format!(
                "The signed-in Claude Code account could not be confirmed against the pin {pin} at start ({evidence}); \
                 qualify again."
            ),
        };
        Err(refusal(JobRefusal::IdentityChanged, message))
    }

    async fn confirm_codex_sign_in(&self) -> Result<(), NotStarted> {
        let CodexSignIn {
            evidence,
            method,
            state,
            ..
        } = codex_sign_in(&self.host.environment).await;
        match state {
            AuthState::LoggedIn => {}
            AuthState::LoggedOut => {
                let message = format!(
                    "Codex is not signed in for the launch profile ({evidence}); sign in with codex login under that \
                     profile, then qualify again."
                );
                return Err(refusal(JobRefusal::ExecutorUnavailable, message));
            }
            AuthState::Unknown => {
                let message = format!(
                    "The Codex sign-in for the launch profile could not be confirmed at start ({evidence}); qualify again."
                );
                return Err(refusal(JobRefusal::ExecutorUnavailable, message));
            }
        }
        match method.filter(|method| method.contains("api")) {
            None => Ok(()),
            Some(method) => {
                let message = format!(
                    "The Codex launch profile is signed in with an API key ({method}), which bills the API; delegation \
                     routes are subscription-only. Sign that profile in with a ChatGPT subscription, then qualify again."
                );
                Err(refusal(JobRefusal::RouteNotAdmissible, message))
            }
        }
    }

    async fn confirm_codex_account(&self, pin: &str) -> Result<(), NotStarted> {
        let message = match codex_account(&self.host.environment).await {
            Some(account)
                if account.method.as_deref() == Some("chatgpt") && account.fingerprint.as_deref() == Some(pin) =>
            {
                return Ok(());
            }
            Some(_) => "The Codex ChatGPT account differs from the pinned route; qualify again.",
            None => "The pinned Codex account could not be confirmed at start; qualify again.",
        };
        Err(refusal(JobRefusal::IdentityChanged, message))
    }

    /// Keeps a decision that starts nothing: a refusal, or that whoever chose wants none of the routes. It holds no place.
    async fn keep(&self, asked: &Asked, refusal: Option<Refusal>) -> Answer {
        let (state, kept) = match refusal {
            Some(_) => (JobState::Refused, State::Refused),
            None => (JobState::Abstained, State::Abstained),
        };
        let row = NewDelegationJob {
            // The whole of it. The answer is cut to what one may carry.
            failure_reason: refusal.as_ref().map(|refusal| refusal.message.clone()),
            refusal_reason: refusal.as_ref().map(|refusal| refusal.reason),
            ..asked.row(kept)?
        };
        // They count for a job that wants a place, and the store takes no less.
        let limits = Limits {
            max_attempts: 1,
            max_concurrent: 1,
        };
        let kept = self
            .host
            .store
            .write(move |writer| request_delegation_job(writer, &row, limits));
        let job = match kept.await? {
            RequestResult::Inserted { job } => job,
            RequestResult::Reused { job } => return again(&job),
            RequestResult::IdempotencyConflict { existing } => {
                return Ok(taken_key(&asked.idempotency_key, &existing.job_id));
            }
            RequestResult::TargetReserved { .. }
            | RequestResult::PoolBusy { .. }
            | RequestResult::AttemptsExhausted { .. } => return Err(CommandFailure::NotAnswered),
        };
        let id = job["jobId"].as_str().ok_or(CommandFailure::NotAnswered)?;
        let reason = refusal
            .as_ref()
            .map(|refusal| format!(" reason={}", refusal.reason.as_str()));
        self.host.tell(format_args!(
            "usage-engine delegation={} job={id}{}",
            state.as_str(),
            reason.unwrap_or_default()
        ));
        Ok(Output::DelegationStart {
            job: Some(Job {
                job_id: id.to_owned(),
                reused: false,
                state,
            }),
            refusal: refusal.map(|refusal| Refused {
                message: bound_message(&refusal.message),
                reason: refusal.reason,
            }),
        })
    }
}

/// A pool that is full is told by who fills it, as the store would tell it.
fn in_the_words_of_the_store(asked: &Asked, refusal: Refusal) -> Refusal {
    let Selection::Choice(Choice { route_id, .. }) = &asked.selection else {
        return refusal;
    };
    if refusal.reason != JobRefusal::PoolBusy {
        return refusal;
    }
    let mut routes = asked.assessed.qualification.routes.iter();
    let route = routes.find(|route| route.route_id == *route_id);
    let message = route.and_then(|route| asked.assessed.who_fills_the_pool(route));
    Refusal {
        message: message.unwrap_or(refusal.message),
        reason: refusal.reason,
    }
}

/// Of a request that leaves no row.
fn refused(reason: JobRefusal, message: &str) -> Output {
    Output::DelegationStart {
        job: None,
        refusal: Some(Refused {
            message: bound_message(message),
            reason,
        }),
    }
}

fn taken_key(key: &str, id: &str) -> Output {
    let message = format!("Idempotency key {key} already names job {id} for another request or selection.");
    refused(JobRefusal::IdempotencyConflict, &message)
}

/// The job that the same key has started before. One that was refused says so again.
fn again(job: &Value) -> Answer {
    let text = |name: &str| job[name].as_str();
    let (Some(id), Some(state)) = (text("jobId"), text("state").and_then(JobState::parse)) else {
        return Err(CommandFailure::NotAnswered);
    };
    let reason = text("refusalReason").and_then(JobRefusal::parse);
    let reason = reason.filter(|_| state == JobState::Refused);
    Ok(Output::DelegationStart {
        job: Some(Job {
            job_id: id.to_owned(),
            reused: true,
            state,
        }),
        refusal: reason.map(|reason| Refused {
            message: bound_message(text("failureReason").unwrap_or(reason.as_str())),
            reason,
        }),
    })
}
