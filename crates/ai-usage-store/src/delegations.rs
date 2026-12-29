//! Delegation jobs, their qualifications and evaluations. A combined read shares one snapshot.

mod contract;
mod tally;
pub use crate::reviews::LIVE_SQL;
pub use tally::{
    CatalogEntry, MAX_CATALOG_ENTRIES, MAX_ENTRY_HARNESSES, MAX_GROUPS, query_delegation_catalog_tally,
    query_delegation_model_tally,
};

use crate::{
    StoreError, StoreErrorReason, StoreFailure, StoreSnapshot,
    reviews::{Filter, MAX_RECORDS, check_size, invalid, record, stored_json},
    schema::has_table,
};
use rusqlite::{Connection, OptionalExtension as _, Row, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

pub(crate) const DELEGATION_TABLES: [&str; 3] =
    ["delegation_jobs", "delegation_evaluations", "delegation_qualifications"];
pub const MAX_LIST_LIMIT: usize = 200;
pub const MAX_EVALUATION_JOB_IDS: usize = 200;
pub const MAX_RETRY_CHAIN_DEPTH: usize = 16;

const JOB_COLUMNS: &str = "job_id, machine_id, idempotency_key, request_digest, request_json, action, task_category,
  checkout_path, retry_of, attempt_number, qualification_id, qualification_json, selection_json,
  route_id, pool_id, executor_harness, account_scope, context, model_requested, model_resolved, effort, harness_version,
  state, refusal_reason, failure_reason, requested_at, started_at, ended_at, updated_at, cancel_requested_at,
  launch_marker, pid, native_session_id, exit_code, result_kind, result_json, usage_json, guarantee_json, scope_json,
  executed_scope_json, released_at, release_evidence, trace_version";

pub(crate) fn assert_delegation_tables(db: &Connection) -> Result<(), StoreFailure> {
    let mut missing = Vec::new();
    for name in DELEGATION_TABLES {
        if !has_table(db, name)? {
            missing.push(name);
        }
    }
    if !missing.is_empty() {
        return Err(StoreFailure::stated(
            StoreErrorReason::SchemaTooOld,
            format!(
                "The usage store has not been upgraded for delegation yet (missing {}); it is upgraded at the next engine start",
                missing.join(", ")
            ),
        ));
    }
    Ok(())
}

fn job(row: &Row<'_>) -> Result<Value, StoreFailure> {
    let mut j = record(
        row,
        "delegation_jobs",
        "decodeDelegationJob",
        &[
            "result_json",
            "executed_scope_json",
            "guarantee_json",
            "qualification_json",
            "request_json",
            "scope_json",
            "selection_json",
            "usage_json",
        ],
    )?;
    if let Some(fields) = j.as_object_mut() {
        let kind = fields.remove("resultKind").unwrap_or_default();
        if kind.is_null() {
            j["result"] = Value::Null;
        } else if let Some(result) = j["result"].as_object_mut() {
            result.insert("kind".into(), kind);
        }
    }
    Ok(j)
}

/// Also used by the writer for replay and for the check after insertion.
pub fn read_job(db: &Connection, id: &str) -> Result<Option<Value>, StoreFailure> {
    let mut statement = db.prepare(&format!(
        "SELECT {JOB_COLUMNS} FROM delegation_jobs WHERE job_id=? LIMIT 1"
    ))?;
    let mut rows = statement.query([id])?;
    let Some(row) = rows.next()? else { return Ok(None) };
    let mut value = job(row)?;
    Ok(contract::valid(&mut value).then_some(value))
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Query {
    pub machine_id: Option<String>,
    pub job_id: Option<String>,
    pub idempotency_key: Option<String>,
    pub checkout_path: Option<String>,
    pub reserving: bool,
    pub states: Vec<String>,
    pub limit: Option<usize>,
}

#[derive(Default, Debug, Serialize)]
pub struct Jobs {
    pub jobs: Vec<Value>,
    pub skipped: usize,
    pub unreadable: Vec<Value>,
    pub truncated: bool,
}

fn list_limit(q: &Query) -> Result<usize, StoreFailure> {
    let limit = q.limit.unwrap_or(50);
    if !(1..=MAX_LIST_LIMIT).contains(&limit) {
        return Err(invalid(format!(
            "Delegation job limit must be between 1 and {MAX_LIST_LIMIT}"
        )));
    }
    Ok(limit)
}

pub fn query_delegation_jobs(store: &StoreSnapshot, q: &Query) -> Result<Jobs, StoreError> {
    query_page(
        store,
        q,
        list_limit(q).map_err(|e| StoreError::reading("queryDelegationJobs", store.path(), e))?,
    )
}

fn query_page(store: &StoreSnapshot, q: &Query, limit: usize) -> Result<Jobs, StoreError> {
    store.read("queryDelegationJobs", |db| {
        assert_delegation_tables(db)?;
        let mut filter = Filter::default();
        filter.add("machine_id = ?", q.machine_id.as_deref());
        filter.add("job_id = ?", q.job_id.as_deref());
        filter.add("idempotency_key = ?", q.idempotency_key.as_deref());
        filter.add("checkout_path = ?", q.checkout_path.as_deref());
        let (clauses, values) = filter.finish(q.reserving, &q.states)?;
        let lookahead = limit + 1;
        let mut statement = db.prepare(&format!(
            "SELECT {JOB_COLUMNS} FROM delegation_jobs {clauses}
             ORDER BY requested_at DESC,job_id DESC LIMIT {lookahead}"
        ))?;
        let mut rows = statement.query(params_from_iter(values))?;
        let mut result = Jobs::default();
        for _ in 0..limit {
            let Some(row) = rows.next()? else { return Ok(result) };
            let mut j = job(row)?;
            if contract::valid(&mut j) {
                result.jobs.push(j);
            } else {
                result.skipped += 1;
                if let Some(tuple) = contract::unreadable(&j) {
                    result.unreadable.push(tuple);
                }
            }
        }
        result.truncated = rows.next()?.is_some();
        Ok(result)
    })
}

#[derive(Default, Debug, Serialize)]
pub struct Evaluations {
    pub evaluations: Vec<Value>,
    pub skipped: usize,
}

pub fn query_delegation_evaluations(store: &StoreSnapshot, ids: &[&str]) -> Result<Evaluations, StoreError> {
    store.read("queryDelegationEvaluations", |db| {
        if ids.len() > MAX_EVALUATION_JOB_IDS {
            return Err(invalid(format!("At most {MAX_EVALUATION_JOB_IDS} job ids per read")));
        }
        let mut result = Evaluations::default();
        if ids.is_empty() {
            return Ok(result);
        }
        assert_delegation_tables(db)?;
        let mut statement = db.prepare(
            "SELECT evaluation_id,job_id,kind,verdict,author,author_label,note,checks_json,recorded_at
            FROM delegation_evaluations WHERE job_id IN (SELECT value FROM json_each(?))
            ORDER BY recorded_at DESC,evaluation_id DESC LIMIT ?",
        )?;
        let mut rows = statement.query((crate::work::json_list(ids)?, MAX_RECORDS + 1))?;
        while let Some(row) = rows.next()? {
            check_size(result.evaluations.len() + result.skipped + 1)?;
            let mut value = record(
                row,
                "delegation_evaluations",
                "decodeDelegationEvaluation",
                &["checks_json"],
            )?;
            if contract::evaluation(&mut value) {
                result.evaluations.push(value);
            } else {
                result.skipped += 1;
            }
        }
        Ok(result)
    })
}

pub fn read_delegation_qualification(store: &StoreSnapshot, machine: &str, id: &str) -> Result<Value, StoreError> {
    store.read("readDelegationQualification", |db| {
        assert_delegation_tables(db)?;
        let mut statement = db.prepare(
            "SELECT request_digest,policy_revision,purpose,qualified_at,valid_until,qualification_json
            FROM delegation_qualifications WHERE machine_id=? AND qualification_id=? LIMIT 1",
        )?;
        let mut rows = statement.query((machine, id))?;
        let Some(row) = rows.next()? else { return Ok(json!({"record":null,"skipped":0})) };
        let q = stored_json(row, "qualification_json", "delegation_qualifications", "readDelegationQualification")?;
        let purpose: String = row.get("purpose")?;
        if q["schemaVersion"].as_f64() != Some(1.0) || q["qualificationId"] != id || ai_usage_domain::review::QualificationPurpose::parse(&purpose).is_none() {
            return Ok(json!({"record":null,"skipped":1}));
        }
        Ok(json!({"skipped":0,"record":{"qualification":q,"purpose":purpose,"requestDigest":row.get::<_,String>(0)?,
            "policyRevision":row.get::<_,String>(1)?,"qualifiedAt":row.get::<_,String>(3)?,"validUntil":row.get::<_,String>(4)?}}))
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chain {
    pub ancestors: usize,
    pub attempts: usize,
    pub parent_known: bool,
}

/// Follow links up, then count the whole tree, including sibling retries.
pub fn count_retry_chain(db: &Connection, retry_of: Option<&str>) -> Result<Chain, StoreFailure> {
    let mut chain = Chain {
        ancestors: 0,
        attempts: 0,
        parent_known: true,
    };
    let Some(mut current) = retry_of.map(str::to_owned) else {
        return Ok(chain);
    };
    let mut root = current.clone();
    let mut parent = db.prepare("SELECT retry_of FROM delegation_jobs WHERE job_id=? LIMIT 1")?;
    while chain.ancestors < MAX_RETRY_CHAIN_DEPTH {
        let previous: Option<Option<String>> = parent.query_row([&current], |r| r.get(0)).optional()?;
        let Some(previous) = previous else {
            if chain.ancestors == 0 {
                chain.parent_known = false;
                return Ok(chain);
            }
            break;
        };
        root = current;
        chain.ancestors += 1;
        let Some(id) = previous else { break };
        current = id;
    }
    chain.attempts = db.query_row(
        "WITH RECURSIVE chain(job_id,depth) AS (
        SELECT job_id,0 FROM delegation_jobs WHERE job_id=?
        UNION SELECT j.job_id,chain.depth+1 FROM delegation_jobs j JOIN chain ON j.retry_of=chain.job_id WHERE chain.depth<?
        ) SELECT COUNT(*) FROM chain JOIN delegation_jobs USING(job_id) WHERE state NOT IN ('refused','abstained')",
        (root, MAX_RETRY_CHAIN_DEPTH),
        |r| r.get(0),
    )?;
    Ok(chain)
}

pub fn count_delegation_retry_chain(store: &StoreSnapshot, retry_of: Option<&str>) -> Result<Chain, StoreError> {
    store.read("countDelegationRetryChain", |db| {
        assert_delegation_tables(db)?;
        count_retry_chain(db, retry_of)
    })
}

fn failure(error: &StoreError) -> Value {
    let message = error.to_string();
    let reason = error.reason().as_str();
    match error.reason() {
        StoreErrorReason::StoreMissing => json!({"kind":"store-missing"}),
        StoreErrorReason::SchemaTooOld => json!({"kind":"store-not-upgraded","message":message}),
        StoreErrorReason::Corrupt | StoreErrorReason::SchemaTooNew => {
            json!({"kind":"incompatible-store","message":message,"reason":reason})
        }
        StoreErrorReason::Busy
        | StoreErrorReason::InvalidInput
        | StoreErrorReason::MachineUnavailable
        | StoreErrorReason::MigrationFailure
        | StoreErrorReason::PreviewStale
        | StoreErrorReason::PreviewUnavailable
        | StoreErrorReason::RevisionExpired
        | StoreErrorReason::RevisionUnavailable
        | StoreErrorReason::SelfImport
        | StoreErrorReason::StorageFailure => json!({"kind":"unavailable","message":message,"reason":reason}),
    }
}

fn combined(path: &Path, q: &Query, single: bool) -> Result<Value, StoreError> {
    let limit = list_limit(q).map_err(|e| StoreError::reading("queryDelegationJobs", path, e))?;
    let store = StoreSnapshot::open(path)?;
    let page = query_page(&store, q, limit)?;
    let ids: Vec<_> = page.jobs.iter().filter_map(|j| j["jobId"].as_str()).collect();
    let evaluations = query_delegation_evaluations(&store, &ids)?;
    let skipped = page.skipped + evaluations.skipped;
    if single {
        return Ok(match page.jobs.first() {
            Some(job) => json!({"kind":"ok","job":job,"evaluations":evaluations.evaluations,"skipped":skipped}),
            None => json!({"kind":"not-found","skipped":skipped}),
        });
    }
    Ok(
        json!({"kind":"ok","jobs":page.jobs,"evaluations":evaluations.evaluations,"skipped":skipped,"truncated":page.truncated}),
    )
}

pub fn read_delegation_jobs(path: &Path, q: &Query) -> Value {
    combined(path, q, false).unwrap_or_else(|e| failure(&e))
}

pub fn read_delegation_job(path: &Path, id: &str) -> Value {
    combined(
        path,
        &Query {
            job_id: Some(id.to_owned()),
            limit: Some(1),
            ..Query::default()
        },
        true,
    )
    .unwrap_or_else(|e| failure(&e))
}
