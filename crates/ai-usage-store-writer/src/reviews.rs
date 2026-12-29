//! Review admission, recovery and release. The lock is acquired before looking up an identity or counting a pool.

mod changes;
pub use changes::{Evidence, LiveRow, Transition};
pub(crate) use changes::{Family, mark_lost, quoted_prefix, release, transition};

use crate::StoreWriter;
use ai_usage_domain::{
    json_output::stringify,
    text::{cut, is_longer},
};
use ai_usage_store::{
    StoreError, StoreErrorReason, StoreFailure,
    reviews::{
        RESERVING_SQL, object_id, read_attempt,
        reservations::{
            self, Check, Holder, Pool, Target, check_review_reservations, describe_review_reservation,
            read_review_reservation_holders,
        },
    },
};
use rusqlite::{Connection, OptionalExtension as _, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewReviewAttempt {
    pub attempt_id: Option<String>,
    pub candidate_id: String,
    pub declaration: Option<Value>,
    pub executor_harness: String,
    pub failure_reason: Option<String>,
    pub idempotency_key: String,
    pub launch_session_id: Option<String>,
    pub machine_id: String,
    pub requested_at: String,
    pub state: State,
    pub target: ReviewTarget,
    pub reservation: Option<Reservation>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Requested,
    Refused,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTarget {
    pub harness: String,
    pub source_session_id: String,
    pub desktop_session_id: Option<String>,
    pub checkout_path: Option<String>,
    pub checkout_origin: Option<String>,
    pub project_label: Option<String>,
    pub session_title: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reservation {
    pub base_sha: String,
    pub head_sha: String,
    pub max_concurrent: i64,
    pub pool_id: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum RequestResult {
    Inserted {
        attempt: Value,
        reused: bool,
    },
    Reused {
        attempt: Value,
        reused: bool,
    },
    TargetReserved {
        holder: Box<Holder>,
        message: String,
    },
    PoolBusy {
        count: usize,
        holders: Vec<Holder>,
        message: String,
    },
}

pub(crate) fn invalid(message: impl Into<String>) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::InvalidInput, message)
}
pub(crate) fn storage(message: impl Into<String>) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::StorageFailure, message)
}
pub(crate) fn positive(n: i64, name: &str) -> Result<usize, StoreFailure> {
    usize::try_from(n)
        .ok()
        .filter(|_| (1..=9_007_199_254_740_991).contains(&n))
        .ok_or_else(|| invalid(format!("{name} must be a positive integer")))
}
pub(crate) fn bounded(s: Option<&str>, n: usize) -> Option<String> {
    s.map(|s| cut(s, n).into_owned())
}
pub(crate) fn identity(id: Option<&str>) -> String {
    id.map_or_else(|| Uuid::new_v4().to_string(), str::to_owned)
}

impl NewReviewAttempt {
    fn reservation(&self) -> Result<(&Reservation, Target<'_>, usize), StoreFailure> {
        let r = self.reservation.as_ref().ok_or_else(|| {
            invalid("a requested review attempt must carry the reservation the shared target and pool check needs")
        })?;
        if !object_id(&r.base_sha) || !object_id(&r.head_sha) {
            return Err(invalid(
                "reservation.baseSha and reservation.headSha must be git object ids (40 or 64 lowercase hex digits)",
            ));
        }
        let limit = positive(r.max_concurrent, "reservation.maxConcurrent")?;
        if r.pool_id.is_empty() {
            return Err(invalid(
                "reservation.poolId must name the quota pool the attempt occupies",
            ));
        }
        let path = self
            .target
            .checkout_path
            .as_deref()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| {
                invalid("a requested review attempt must name the checkout whose revision its reservation holds")
            })?;
        Ok((
            r,
            Target {
                action: "read-only-review",
                checkout_path: path,
                base_sha: &r.base_sha,
                head_sha: &r.head_sha,
            },
            limit,
        ))
    }
}

fn existing(db: &Connection, machine: &str, id: &str, target: &Target<'_>) -> Result<RequestResult, StoreFailure> {
    match read_attempt(db, id) {
        Ok(Some(attempt)) => return Ok(RequestResult::Reused { attempt, reused: true }),
        Ok(None)
        | Err(StoreFailure::Stated {
            reason: StoreErrorReason::Corrupt,
            ..
        }) => {}
        Err(error) => return Err(error),
    }
    let holder = read_review_reservation_holders(db, machine)?
        .into_iter()
        .find(|h| h.family == reservations::Family::ReviewAttempt && h.id == id)
        .ok_or_else(|| StoreFailure::corrupt(format!("Review attempt {id} holds this request's identity but does not satisfy its own contract and is no reservation holder of machine {machine}")))?;
    let message = if holder.reserves(target) {
        describe_review_reservation(&holder)
    } else {
        format!(
            "review attempt {id} ({}) already holds this review identity (same action, checkout and session); its stored row no longer satisfies its contract, so it is never reused, and it holds the identity until it is released with evidence",
            holder.state
        )
    };
    Ok(RequestResult::TargetReserved {
        holder: Box::new(holder),
        message,
    })
}

pub fn request_review_attempt(writer: &mut StoreWriter, a: &NewReviewAttempt) -> Result<RequestResult, StoreError> {
    writer.transaction("requestReviewAttempt", |db| {
        let (state, revision) = match a.state {
            State::Refused => ("refused", None),
            State::Requested => {
                let (r, target, limit) = a.reservation()?;
                let id: Option<String> = db.query_row(&format!("SELECT attempt_id FROM review_attempts WHERE idempotency_key=? AND {RESERVING_SQL} LIMIT 1"), [&a.idempotency_key], |r| r.get(0)).optional()?;
                if let Some(id) = id {
                    return existing(db, &a.machine_id, &id, &target);
                }
                let pool = Pool { harness: &a.executor_harness, pool_id: &r.pool_id };
                let holders = read_review_reservation_holders(db, &a.machine_id)?;
                match check_review_reservations(&holders, limit, &pool, &target) {
                    Check::Free => {
                        ai_usage_store::reviews::check_size(holders.len() + 1)?;
                        ("requested", Some(r))
                    }
                    Check::TargetReserved { holder, message } => return Ok(RequestResult::TargetReserved { holder, message }),
                    Check::PoolBusy { count, holders, message } => return Ok(RequestResult::PoolBusy { count, holders, message }),
                }
            }
        };
        let id = identity(a.attempt_id.as_deref());
        let declaration = a.declaration.as_ref().map(stringify);
        if declaration.as_deref().is_some_and(|s| is_longer(s, 8192)) {
            return Err(storage("Review attempt declaration snapshot exceeds its bound"));
        }
        let t = &a.target;
        db.execute(
            "INSERT INTO review_attempts (
            attempt_id,machine_id,idempotency_key,action,target_harness,source_session_id,desktop_session_id,
            checkout_path,checkout_origin,project_label,session_title,candidate_id,executor_harness,
            declaration_json,state,requested_at,updated_at,validations_json,acceptance,failure_reason,launch_session_id,base_sha,head_sha
        ) VALUES (?,?,?,'read-only-review',?,?,?,?,?,?,?,?,?,?,?,?,?,'[]','pending',?,?,?,?)",
            params![
                id,
                a.machine_id,
                a.idempotency_key,
                t.harness,
                t.source_session_id,
                t.desktop_session_id,
                t.checkout_path,
                t.checkout_origin,
                bounded(t.project_label.as_deref(), 256),
                bounded(t.session_title.as_deref(), 256),
                a.candidate_id,
                a.executor_harness,
                declaration,
                state,
                a.requested_at,
                a.requested_at,
                bounded(a.failure_reason.as_deref(), 512),
                a.launch_session_id,
                revision.map(|r| &r.base_sha),
                revision.map(|r| &r.head_sha)
            ],
        )?;
        let attempt = read_attempt(db, &id)?.ok_or_else(|| storage(format!("Review attempt {id} does not satisfy its own contract after insert")))?;
        Ok(RequestResult::Inserted { attempt, reused: false })
    })
}

pub fn transition_review_attempt(writer: &mut StoreWriter, id: &str, change: &Transition) -> Result<Value, StoreError> {
    writer.transaction("transitionReviewAttempt", |db| {
        transition(db, Family::Review, id, change)
    })
}

pub fn mark_review_attempts_lost(
    writer: &mut StoreWriter,
    machine: &str,
    at: &str,
    reason: impl FnMut(&LiveRow) -> String,
) -> Result<Value, StoreError> {
    writer.transaction("markReviewAttemptsLost", |db| {
        mark_lost(db, Family::Review, machine, at, reason)
    })
}

pub fn release_review_attempt_reservation(
    writer: &mut StoreWriter,
    id: &str,
    at: &str,
    evidence: Evidence,
    outcome: Option<&Value>,
) -> Result<Value, StoreError> {
    writer.transaction("releaseReviewAttemptReservation", |db| {
        release(db, Family::Review, id, at, evidence, outcome)
    })
}
