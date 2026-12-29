//! Admission and recovery for delegation jobs. Retry counts, digests and reservations are checked under one lock.

use crate::{
    StoreWriter,
    reviews::{
        Evidence, Family, LiveRow, bounded, identity, invalid, json_column, mark_lost, positive, release, storage,
        transition,
    },
};
use ai_usage_domain::{
    json_output::stringify,
    quota::instant::{instant_ms, instant_text},
    review::{AcceptanceVerdict, EvaluationAuthor, JobRefusal, JobState, QualificationPurpose, VerificationVerdict},
};
use ai_usage_store::{
    StoreError, StoreFailure,
    delegations::{LIVE_SQL, count_retry_chain, read_job},
    reviews::reservations::{Check, Pool, Target, check_review_reservations, read_review_reservation_holders},
};
use rusqlite::{Connection, OptionalExtension as _, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

mod patch;
pub use patch::{JobResult, Outcome, Patch};
pub type Transition = crate::reviews::StateChange<JobState, Patch>;

const MAX_EVALUATIONS_PER_JOB_AUTHOR: usize = 10;
const MAX_QUALIFICATIONS_PER_MACHINE: usize = 500;
const QUALIFICATION_RETENTION_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_QUALIFICATION_BYTES: usize = 48 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewDelegationJob {
    pub account_scope: Option<String>,
    pub action: String,
    pub checkout_path: Option<String>,
    pub context: Option<String>,
    pub effort: Option<String>,
    pub executor_harness: Option<String>,
    pub failure_reason: Option<String>,
    pub idempotency_key: String,
    pub job_id: Option<String>,
    pub launch_marker: Option<String>,
    pub machine_id: String,
    pub model_requested: Option<String>,
    pub pool_id: Option<String>,
    pub qualification: Option<Qualification>,
    pub qualification_id: Option<String>,
    pub refusal_reason: Option<JobRefusal>,
    pub request: Value,
    pub request_digest: String,
    pub requested_at: String,
    pub retry_of: Option<String>,
    pub route_id: Option<String>,
    pub scope: Option<Value>,
    pub selection: Option<Value>,
    pub selection_digest: Option<String>,
    pub state: State,
    pub task_category: String,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Requested,
    Refused,
    Abstained,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub max_attempts: i64,
    pub max_concurrent: i64,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum RequestResult {
    Inserted {
        job: Value,
    },
    Reused {
        job: Value,
    },
    IdempotencyConflict {
        existing: Existing,
    },
    AttemptsExhausted {
        count: usize,
    },
    TargetReserved {
        existing: Existing,
        holder: Box<ai_usage_store::reviews::reservations::Holder>,
        message: String,
    },
    PoolBusy {
        count: usize,
        holders: Vec<ai_usage_store::reviews::reservations::Holder>,
        message: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Existing {
    pub job_id: String,
    pub state: String,
}

fn replay(db: &Connection, j: &NewDelegationJob) -> Result<Option<RequestResult>, StoreFailure> {
    let found = db
        .query_row("SELECT job_id,state,request_digest,selection_digest FROM delegation_jobs WHERE machine_id=? AND idempotency_key=? LIMIT 1", (&j.machine_id, &j.idempotency_key), |r| {
            Ok((Existing { job_id: r.get(0)?, state: r.get(1)? }, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?))
        })
        .optional()?;
    let Some((existing, request, selection)) = found else {
        return Ok(None);
    };
    if request != j.request_digest || selection != j.selection_digest {
        return Ok(Some(RequestResult::IdempotencyConflict { existing }));
    }
    let id = existing.job_id;
    match read_job(db, &id) {
        Ok(Some(job)) => Ok(Some(RequestResult::Reused { job })),
        Ok(None)
        | Err(StoreFailure::Stated {
            reason: ai_usage_store::StoreErrorReason::Corrupt,
            ..
        }) => Err(StoreFailure::corrupt(format!(
            "Delegation job {id} holds this request's key and digests but does not satisfy its own contract"
        ))),
        Err(error) => Err(error),
    }
}

pub fn request_delegation_job(
    writer: &mut StoreWriter,
    j: &NewDelegationJob,
    limits: Limits,
) -> Result<RequestResult, StoreError> {
    writer.transaction("requestDelegationJob", |db| {
        let concurrent = positive(limits.max_concurrent, "maxConcurrent")?;
        let attempts = positive(limits.max_attempts, "maxAttempts")?;
        let qualification = j.qualification.as_ref().map(|q| q.snapshot.as_str());
        if qualification.is_some_and(|s| s.len() > MAX_QUALIFICATION_BYTES) {
            return Err(invalid("qualification snapshot exceeds its byte bound"));
        }
        if let Some(answer) = replay(db, j)? {
            return Ok(answer);
        }
        let chain = count_retry_chain(db, j.retry_of.as_deref())?;
        let base = j.scope.as_ref().and_then(|s| s["baseSha"].as_str());
        let head = j.scope.as_ref().and_then(|s| s["headSha"].as_str());
        let state = match j.state {
            State::Abstained => "abstained",
            State::Refused => "refused",
            State::Requested => {
                let (Some(checkout_path), Some(base_sha), Some(head_sha)) = (j.checkout_path.as_deref(), base, head)
                else {
                    return Err(invalid("a requested job needs a checkout path and a frozen scope"));
                };
                let (Some(pool_id), Some(_)) = (j.pool_id.as_deref(), &j.route_id) else {
                    return Err(invalid("a requested job needs a route and a pool"));
                };
                if !chain.parent_known {
                    return Err(invalid("retryOf names a job this store does not hold"));
                }
                let holders = read_review_reservation_holders(db, &j.machine_id)?;
                let pool = Pool {
                    harness: j.executor_harness.as_deref().unwrap_or_default(),
                    pool_id,
                };
                let target = Target {
                    action: &j.action,
                    base_sha,
                    head_sha,
                    checkout_path,
                };
                match check_review_reservations(&holders, concurrent, &pool, &target) {
                    Check::Free => ai_usage_store::reviews::check_size(holders.len() + 1)?,
                    Check::TargetReserved { holder, message } => {
                        let existing = Existing {
                            job_id: holder.id.clone(),
                            state: holder.state.clone(),
                        };
                        return Ok(RequestResult::TargetReserved {
                            existing,
                            holder,
                            message,
                        });
                    }
                    Check::PoolBusy {
                        count,
                        holders,
                        message,
                    } => {
                        return Ok(RequestResult::PoolBusy {
                            count,
                            holders,
                            message,
                        });
                    }
                }
                if j.retry_of.is_some() && chain.attempts >= attempts {
                    return Ok(RequestResult::AttemptsExhausted { count: chain.attempts });
                }
                "requested"
            }
        };
        let id = identity(j.job_id.as_deref());
        db.execute(
            "INSERT INTO delegation_jobs (
            job_id,machine_id,idempotency_key,request_digest,selection_digest,request_json,action,task_category,
            checkout_path,base_sha,head_sha,retry_of,attempt_number,qualification_id,qualification_json,
            selection_json,route_id,pool_id,executor_harness,account_scope,context,model_requested,effort,
            state,refusal_reason,failure_reason,requested_at,updated_at,launch_marker,scope_json,trace_version
        ) VALUES (?,?,?,?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?,?,?,?,?, ?,?,?,?,?,?,?,1)",
            params![
                id,
                j.machine_id,
                j.idempotency_key,
                j.request_digest,
                j.selection_digest,
                stringify(&j.request),
                j.action,
                j.task_category,
                j.checkout_path,
                base,
                head,
                j.retry_of,
                chain.ancestors + 1,
                j.qualification_id,
                qualification,
                json_column(j.selection.as_ref()),
                j.route_id,
                j.pool_id,
                j.executor_harness,
                j.account_scope,
                j.context,
                j.model_requested,
                j.effort,
                state,
                j.refusal_reason.map(JobRefusal::as_str),
                bounded(j.failure_reason.as_deref(), 2000),
                j.requested_at,
                j.requested_at,
                j.launch_marker,
                json_column(j.scope.as_ref())
            ],
        )?;
        let job = read_job(db, &id)?.ok_or_else(|| {
            storage(format!(
                "Delegation job {id} does not satisfy its own contract after insert"
            ))
        })?;
        Ok(RequestResult::Inserted { job })
    })
}

pub fn transition_delegation_job(writer: &mut StoreWriter, id: &str, change: &Transition) -> Result<Value, StoreError> {
    writer.transaction("transitionDelegationJob", |db| transition(db, id, change))
}

pub fn mark_delegation_jobs_lost(
    writer: &mut StoreWriter,
    machine: &str,
    at: &str,
    reason: impl FnMut(&LiveRow) -> String,
) -> Result<Value, StoreError> {
    writer.transaction("markDelegationJobsLost", |db| {
        mark_lost(db, Family::Job, machine, at, reason)
    })
}

pub fn release_delegation_job_reservation(
    writer: &mut StoreWriter,
    id: &str,
    at: &str,
    evidence: Evidence,
    outcome: Option<&Outcome>,
) -> Result<Value, StoreError> {
    writer.transaction("releaseDelegationJobReservation", |db| {
        release(db, Family::Job, id, at, evidence, outcome)
    })
}

fn job_state(db: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    db.query_row("SELECT state FROM delegation_jobs WHERE job_id=? LIMIT 1", [id], |r| {
        r.get(0)
    })
    .optional()
}

pub fn request_delegation_cancel(writer: &mut StoreWriter, id: &str, at: &str) -> Result<Value, StoreError> {
    writer.transaction("requestDelegationCancel", |db| {
        let state = job_state(db, id)?;
        let changed = db.execute(&format!("UPDATE delegation_jobs SET cancel_requested_at=COALESCE(cancel_requested_at,?1), updated_at=?1 WHERE job_id=?2 AND {LIVE_SQL}"), (at, id))?;
        Ok(json!({"applied":changed>0,"state":state}))
    })
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EvaluationKind {
    Acceptance,
    Verification,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(untagged)]
pub enum Verdict {
    Acceptance(AcceptanceVerdict),
    Verification(VerificationVerdict),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewEvaluation {
    pub evaluation_id: Option<String>,
    pub job_id: String,
    pub kind: EvaluationKind,
    pub verdict: Verdict,
    pub author: EvaluationAuthor,
    pub author_label: Option<String>,
    pub note: Option<String>,
    pub checks: Vec<String>,
    pub recorded_at: String,
}

pub fn record_delegation_evaluation(writer: &mut StoreWriter, e: &NewEvaluation) -> Result<Value, StoreError> {
    writer.transaction("recordDelegationEvaluation", |db| {
        let Some(state) = job_state(db, &e.job_id)? else { return Ok(json!({"kind":"job-not-found"})) };
        let ended = matches!(state.as_str(), "cancelled" | "failed" | "finished");
        let automated = e.author == EvaluationAuthor::AutomatedCheck;
        let kind = match e.kind {
            EvaluationKind::Acceptance => "acceptance",
            EvaluationKind::Verification => "verification",
        };
        let verdict = match e.verdict {
            Verdict::Acceptance(v) => v.as_str(),
            Verdict::Verification(v) => v.as_str(),
        };
        if e.kind == EvaluationKind::Acceptance && !ended {
            return Ok(json!({"kind":"job-not-ended","state":state}));
        }
        if e.kind == EvaluationKind::Verification && !(state == "finished" || automated && ended) {
            return Ok(json!({"kind":"job-not-finished","state":state}));
        }
        if !automated {
            let count: usize = db.query_row("SELECT COUNT(*) FROM delegation_evaluations WHERE job_id=? AND kind=? AND author=?", (&e.job_id, kind, e.author.as_str()), |r| r.get(0))?;
            if count >= MAX_EVALUATIONS_PER_JOB_AUTHOR {
                return Ok(json!({"kind":"limit-reached","author":e.author,"evaluationKind":e.kind,"limit":MAX_EVALUATIONS_PER_JOB_AUTHOR}));
            }
        }
        let id = identity(e.evaluation_id.as_deref());
        let checks = e.checks.iter().take(12).map(|s| crate::reviews::quoted_prefix(s, 300)).collect::<Vec<_>>().join(",");
        db.execute(
            "INSERT INTO delegation_evaluations (evaluation_id,job_id,kind,verdict,author,author_label,note,checks_json,recorded_at)
            VALUES (?,?,?,?,?,?,?,?,?)",
            params![id, e.job_id, kind, verdict, e.author.as_str(), bounded(e.author_label.as_deref(), 256), bounded(e.note.as_deref(), 2000), format!("[{checks}]"), e.recorded_at],
        )?;
        Ok(json!({"kind":"recorded","evaluationId":id}))
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordQualification {
    pub machine_id: String,
    pub request_digest: String,
    pub purpose: QualificationPurpose,
    pub qualification: Qualification,
}

/// Keep the original snapshot, including the order of its keys, together with the columns derived from it.
#[derive(Deserialize)]
#[serde(try_from = "Value")]
pub struct Qualification {
    columns: QualificationColumns,
    snapshot: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QualificationColumns {
    qualification_id: String,
    qualified_at: String,
    valid_until: String,
    versions: Versions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Versions {
    policy_revision: String,
}

impl TryFrom<Value> for Qualification {
    type Error = serde_json::Error;
    fn try_from(value: Value) -> Result<Self, Self::Error> {
        let columns = QualificationColumns::deserialize(&value)?;
        if columns.qualification_id.trim().is_empty() {
            return Err(serde::de::Error::custom("Expected a qualification id"));
        }
        Ok(Self {
            columns,
            snapshot: stringify(&value),
        })
    }
}

pub fn record_delegation_qualification(
    writer: &mut StoreWriter,
    input: &RecordQualification,
) -> Result<Value, StoreError> {
    writer.transaction("recordDelegationQualification", |db| {
        let machine = &input.machine_id;
        let q = &input.qualification.columns;
        let snapshot = &input.qualification.snapshot;
        if snapshot.len() > MAX_QUALIFICATION_BYTES {
            return Err(invalid("qualification exceeds its byte bound"));
        }
        let at = &q.qualified_at;
        let qualified = instant_ms(at).ok_or_else(|| invalid("qualification.qualifiedAt is not an instant"))?;
        let cutoff = instant_text(qualified - QUALIFICATION_RETENTION_MS).ok_or_else(|| storage("Invalid time value"))?;
        let inserted = db.execute(
            "INSERT OR IGNORE INTO delegation_qualifications
            (qualification_id,machine_id,request_digest,policy_revision,purpose,qualified_at,valid_until,qualification_json)
            VALUES (?,?,?,?,?,?,?,?)",
            params![q.qualification_id, machine, input.request_digest, q.versions.policy_revision, input.purpose.as_str(), at, q.valid_until, snapshot],
        )?;
        let pruned = db.execute(
            "DELETE FROM delegation_qualifications WHERE machine_id=?1
            AND qualification_id NOT IN (SELECT qualification_id FROM delegation_jobs WHERE qualification_id IS NOT NULL)
            AND (qualified_at < ?2 OR qualification_id NOT IN (SELECT qualification_id FROM delegation_qualifications WHERE machine_id=?1
                ORDER BY qualified_at DESC,qualification_id DESC LIMIT ?3))",
            (machine, cutoff, MAX_QUALIFICATIONS_PER_MACHINE),
        )?;
        Ok(json!({"inserted":inserted>0,"pruned":pruned}))
    })
}
