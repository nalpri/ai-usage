//! `workAttempts.list`, and the commands about reviews.

mod commands;

use std::error::Error;
use std::iter;
use std::sync::Arc;

use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::work_attempts::{self as contract, AttemptQuery, ReviewedSession};
use ai_usage_control::command::Command;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::review::AttemptState;
use ai_usage_platform::event_log::Cause;
use ai_usage_store::native_sessions;
use ai_usage_store::reviews::{self, Attempts, query_review_attempts, query_review_target_resolution};
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};
use ai_usage_work::routing::candidates::declared_model;
use ai_usage_work::routing::review_targets::{ReviewTarget, checkout_of};
use serde_json::{Map, Value, json};

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;
use crate::work_routing::{Named, fitting, incompatibility, native_session};

/// How many reviews an answer has when nobody says it.
const DEFAULT_LIMIT: u32 = 20;

impl Answer<contract::List> for Services {
    async fn answer(&self, request: AttemptQuery) -> Result<Encoded<contract::List>, Failure> {
        let now = self.clock.now().into();
        let declared = self.declared().await?.map_err(|error| unavailable(error.into()))?;
        let question = Arc::new(Question {
            limit: usize::try_from(request.limit.unwrap_or(DEFAULT_LIMIT)).unwrap_or(usize::MAX),
            target: request.target,
            machine_id: declared.machine_id,
            review_targets: declared.review_targets,
            now,
        });
        let asked = Arc::clone(&question);
        let read: Result<_, StoreError> = self
            .read_served(move |snapshot| Ok(asked.answer(asked.read(snapshot)?)))
            .await?;
        match read {
            Err(error) if error.reason() == StoreErrorReason::StoreMissing => question.answer(Found::default()),
            read => read.map_err(unread)?,
        }
    }
}

struct Question {
    limit: usize,
    /// The Session whose reviews are asked for.
    target: Option<ReviewedSession>,
    /// This machine. `None` before it has an identity, and then nothing can be said of where a Session worked.
    machine_id: Option<String>,
    /// The checkouts that the settings let a review run in.
    review_targets: Vec<ReviewTarget>,
    now: Instant,
}

/// What the store has of it. Nothing, before the machine has a store.
#[derive(Default)]
struct Found {
    attempts: Attempts,
    /// The rows of the report, in the order of the reviews.
    rows: Vec<Option<String>>,
    /// Where the Session worked, and what says so.
    checkout: Option<(String, &'static str)>,
}

/// The members of a stored review that an answer has as they are.
const TOLD: [&str; 24] = [
    "acceptance",
    "attemptId",
    "candidateId",
    "durationMs",
    "endedAt",
    "executorHarness",
    "exitCode",
    "failureReason",
    "guarantee",
    "machineId",
    "nativeSessionId",
    "nativeTurnId",
    "numTurns",
    "requestedAt",
    "resultExcerpt",
    "resultKind",
    "scope",
    "startedAt",
    "state",
    "stopConfirmedAt",
    "stopRequestedAt",
    "target",
    "updatedAt",
    "validations",
];

impl Question {
    fn read(&self, snapshot: &StoreSnapshot) -> Result<Found, StoreError> {
        let query = reviews::Query {
            machine_id: self.machine_id.clone(),
            target: self.target.as_ref().map(|target| reviews::Session {
                harness: target.harness.clone(),
                source_session_id: target.source_session_id.clone(),
            }),
            limit: Some(self.limit),
            ..reviews::Query::default()
        };
        let attempts = query_review_attempts(snapshot, &query)?;
        let Some(machine) = self.machine_id.as_deref() else {
            return Ok(Found {
                attempts,
                ..Found::default()
            });
        };
        let sessions: Vec<_> = attempts
            .attempts
            .iter()
            .map(|attempt| native_session(attempt, machine))
            .collect();
        let rows = native_sessions::row_ids(snapshot, &sessions)?;
        let checkout = match &self.target {
            Some(ReviewedSession {
                harness,
                source_session_id,
            }) => {
                let facts = query_review_target_resolution(snapshot, machine, harness, source_session_id, None)?;
                checkout_of(&facts)
            }
            None => None,
        };
        Ok(Found {
            attempts,
            rows,
            checkout,
        })
    }

    fn answer(&self, found: Found) -> Result<Encoded<contract::List>, Failure> {
        let Attempts {
            attempts,
            unreadable,
            skipped,
            truncated,
        } = found.attempts;
        let rows = found.rows.into_iter().chain(iter::repeat(None));
        let attempts: Vec<Value> = attempts
            .into_iter()
            .zip(rows)
            .map(|(attempt, row)| told(attempt, row))
            .collect();
        let answer = json!({
            "attempts": attempts,
            "generatedAt": self.now,
            "skipped": skipped,
            "target": self.checkout(found.checkout),
            "truncated": truncated,
            "unreadable": unreadable.iter().filter_map(releasable).collect::<Vec<_>>(),
        });
        fitting(answer, |unfit| unavailable(unfit.into()))
    }

    /// Where a review of the Session would run, as far as this machine knows.
    fn checkout(&self, found: Option<(String, &'static str)>) -> Option<Value> {
        self.machine_id.as_ref()?;
        let target = self.target.as_ref()?;
        let (path, origin) = found.unzip();
        let is_admitted = path
            .as_deref()
            .is_some_and(|path| self.review_targets.iter().any(|target| target.admits(path)));
        Some(json!({
            "admitted": is_admitted,
            "checkoutOrigin": origin,
            "checkoutPath": path,
            "harness": target.harness,
            "sourceSessionId": target.source_session_id,
        }))
    }
}

/// A review as the page has it. The key of its request, its process and its launch stay here, and of the account that was
/// declared only the name, the effort and the model that was taken leave.
fn told(mut attempt: Value, row: Option<String>) -> Value {
    let declaration = &attempt["declaration"];
    let candidate = attempt["candidateId"].as_str().unwrap_or_default();
    let declared = (!declaration.is_null()).then(|| {
        json!({
            "accountScope": declaration["accountScope"],
            "effort": declaration["effort"],
            "model": declared_model(declaration, candidate),
        })
    });
    let reservation = json!({
        "held": is_held(&attempt),
        "releaseEvidence": attempt["releaseEvidence"],
        "releasedAt": attempt["releasedAt"],
    });
    let mut told: Map<String, Value> = TOLD
        .iter()
        .map(|member| ((*member).to_owned(), attempt[*member].take()))
        .collect();
    told.insert("declared".to_owned(), json!(declared));
    told.insert("nativeSessionRowId".to_owned(), row.into());
    told.insert("reservation".to_owned(), reservation);
    Value::Object(told)
}

/// Whether another review of the same Session has to wait for this one: while it runs, and when it is lost until something
/// shows that it is over.
fn is_held(attempt: &Value) -> bool {
    match attempt["state"].as_str().and_then(AttemptState::parse) {
        Some(AttemptState::Requested | AttemptState::Starting | AttemptState::Running) => true,
        Some(AttemptState::Lost) => attempt["releasedAt"].is_null(),
        Some(AttemptState::Finished | AttemptState::Failed | AttemptState::Refused) | None => false,
    }
}

/// A review whose row cannot be read, with what the operator needs to say that it is over. `None` for one that the command
/// for it could not name.
fn releasable(attempt: &Value) -> Option<Value> {
    let release = json!({ "attemptId": attempt["attemptId"], "command": "release-review-reservation" });
    Command::read_from_web(&release).ok()?;
    Some(json!({
        "attemptId": attempt["attemptId"],
        "endedAt": attempt["endedAt"],
        "reservationHeld": is_held(attempt),
        "state": attempt["state"],
    }))
}

fn unread(error: StoreError) -> Failure {
    match incompatibility(&error) {
        Some(message) => failure(Family::IncompatibleStore, message, error.into()),
        None => unavailable(error.into()),
    }
}

fn unavailable(cause: Box<dyn Error + Send + Sync>) -> Failure {
    let message = "Review attempts could not be read from the usage store.";
    failure(Family::Unavailable, message, cause)
}

fn failure(family: Family, message: &'static str, cause: Box<dyn Error + Send + Sync>) -> Failure {
    let name = Cause::new("WorkAttemptsReadError").with_code(family.as_str());
    Failure::new(
        Refusal::of_operation::<contract::List>(family, message, None),
        Named::new(name, cause),
    )
}
