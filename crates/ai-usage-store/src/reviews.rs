//! Review attempts and the facts that locate their targets. The writer uses the same decoder before committing.

pub(crate) mod contract;
pub mod executors;
pub mod reservations;

use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot, schema::columns_of};
use ai_usage_domain::json_input;
use rusqlite::{Connection, OptionalExtension as _, Row, params_from_iter, types::ValueRef};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const LIVE_SQL: &str = "state IN ('requested', 'starting', 'running')";
pub(crate) const RESERVING_SQL: &str =
    "(state IN ('requested', 'starting', 'running') OR (state = 'lost' AND released_at IS NULL))";
/// The writer checks for a replay inside its admission transaction.
pub fn reserving_attempt_id(db: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    db.query_row(
        &format!("SELECT attempt_id FROM review_attempts WHERE idempotency_key=? AND {RESERVING_SQL} LIMIT 1"),
        [key],
        |r| r.get(0),
    )
    .optional()
}

pub const MAX_LIST_LIMIT: usize = 50;
/// Defensive ceiling for reads that must return every match or fail, including recovery.
pub const MAX_RECORDS: usize = 16_384;
pub fn check_size(n: usize) -> Result<(), StoreFailure> {
    if n > MAX_RECORDS {
        return Err(StoreFailure::stated(
            StoreErrorReason::StorageFailure,
            "Too many records for a complete reservation or recovery read",
        ));
    }
    Ok(())
}

pub(crate) fn invalid(message: impl Into<String>) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::InvalidInput, message)
}

const COLUMNS: &str =
    "attempt_id, machine_id, idempotency_key, action, target_harness, source_session_id, desktop_session_id,
  checkout_path, checkout_origin, project_label, session_title, candidate_id, executor_harness, declaration_json,
  state, requested_at, started_at, ended_at, updated_at, native_session_id, pid, exit_code, result_kind,
  result_excerpt, num_turns, duration_ms, validations_json, acceptance, failure_reason, launch_session_id,
  released_at, release_evidence, scope_json, guarantee_json, native_turn_id, stop_requested_at, stop_confirmed_at";

fn field(column: &str) -> String {
    let mut parts = column.trim_end_matches("_json").split('_');
    let mut name = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let mut chars = part.chars();
        if let Some(first) = chars.next() {
            name.push(first.to_ascii_uppercase());
        }
        name.push_str(chars.as_str());
    }
    name
}

pub(crate) fn stored_json(
    row: &Row<'_>,
    column: &str,
    table: &str,
    operation: &'static str,
) -> Result<Value, StoreFailure> {
    let bad = |reason: &str| StoreFailure::Stated {
        reason: StoreErrorReason::Corrupt,
        operation: Some(operation),
        message: format!("stored JSON column {table}.{column} is {reason}"),
    };
    let text = row.get_ref(column)?;
    if text == ValueRef::Null {
        return Ok(Value::Null);
    }
    let value: Value =
        json_input::from_str(text.as_str().map_err(|_| bad("invalid"))?).map_err(|_| bad("unparseable"))?;
    if value.is_null() {
        return Err(bad("invalid"));
    }
    Ok(value)
}

/// Only the named columns are projected. Decode JSON before testing the shape, even on an otherwise refused row.
pub(crate) fn record(
    row: &Row<'_>,
    table: &str,
    operation: &'static str,
    json_columns: &[&str],
) -> Result<Value, StoreFailure> {
    let mut result = json!({});
    for column in json_columns {
        result[field(column)] = stored_json(row, column, table, operation)?;
    }
    for (index, column) in row.as_ref().column_names().enumerate() {
        if column.ends_with("_json") {
            continue;
        }
        result[field(column)] = match row.get_ref(index)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(i) => json!(i),
            ValueRef::Real(f) if f.is_finite() => json!(f),
            ValueRef::Text(bytes) => Value::from(String::from_utf8_lossy(bytes)),
            ValueRef::Real(_) | ValueRef::Blob(_) => json!({}),
        };
    }
    Ok(result)
}

fn attempt(row: &Row<'_>) -> Result<Value, StoreFailure> {
    let mut a = record(
        row,
        "review_attempts",
        "decodeReviewAttempt",
        &["validations_json", "declaration_json", "guarantee_json", "scope_json"],
    )?;
    let d = a["declaration"].take();
    a["declaration"] = contract::declaration(d, a["machineId"].as_str().unwrap_or_default()).unwrap_or_default();
    let mut target = json!({});
    if let Some(fields) = a.as_object_mut() {
        for name in [
            "checkoutPath",
            "checkoutOrigin",
            "desktopSessionId",
            "projectLabel",
            "sessionTitle",
            "sourceSessionId",
            "targetHarness",
        ] {
            target[if name == "targetHarness" { "harness" } else { name }] = fields.remove(name).unwrap_or_default();
        }
    }
    a["target"] = target;
    Ok(a)
}

pub fn read_attempt(db: &Connection, id: &str) -> Result<Option<Value>, StoreFailure> {
    let mut statement = db.prepare(&format!(
        "SELECT {COLUMNS} FROM review_attempts WHERE attempt_id=? LIMIT 1"
    ))?;
    let mut rows = statement.query([id])?;
    let Some(row) = rows.next()? else { return Ok(None) };
    let mut a = attempt(row)?;
    Ok(contract::valid(&mut a).then_some(a))
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub machine_id: Option<String>,
    pub target: Option<Session>,
    pub states: Vec<String>,
    pub reserving: bool,
    pub limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub harness: String,
    pub source_session_id: String,
}

#[derive(Default, Serialize)]
pub struct Attempts {
    pub attempts: Vec<Value>,
    pub unreadable: Vec<Value>,
    pub skipped: usize,
    pub truncated: bool,
}

/// Build just the predicates requested so SQLite can still look up a job or target by index.
#[derive(Default)]
pub(crate) struct Filter {
    clauses: Vec<&'static str>,
    values: Vec<String>,
}

impl Filter {
    pub(crate) fn add(&mut self, clause: &'static str, value: Option<&str>) {
        if let Some(value) = value {
            self.clauses.push(clause);
            self.values.push(value.to_owned());
        }
    }

    pub(crate) fn finish(mut self, reserving: bool, states: &[String]) -> Result<(String, Vec<String>), StoreFailure> {
        if reserving {
            self.clauses.push(RESERVING_SQL);
        }
        if !states.is_empty() {
            self.clauses.push("state IN (SELECT value FROM json_each(?))");
            self.values.push(crate::work::json_list(states)?);
        }
        let filter = if self.clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", self.clauses.join(" AND "))
        };
        Ok((filter, self.values))
    }
}

pub fn query_review_attempts(store: &StoreSnapshot, q: &Query) -> Result<Attempts, StoreError> {
    store.read("queryReviewAttempts", |db| {
        let limit = q.limit.unwrap_or(MAX_LIST_LIMIT);
        if !(1..=MAX_LIST_LIMIT).contains(&limit) {
            return Err(invalid(format!("Review attempt limit must be between 1 and {MAX_LIST_LIMIT}")));
        }
        let columns = columns_of(db, "review_attempts")?;
        let missing: Vec<_> = COLUMNS.split(',').map(str::trim).filter(|s| !columns.iter().any(|c| c == s)).take(3).collect();
        if !missing.is_empty() {
            return Err(StoreFailure::stated(
                StoreErrorReason::SchemaTooOld,
                format!("The usage store has not been upgraded for review attempts yet (missing {}); it is upgraded at the next engine start", missing.join(", ")),
            ));
        }
        // Give held rows the first slots, then put the selected rows back in request order.
        // Leave the lookahead row undecoded: corruption outside the page is not part of this read.
        let mut filter = Filter::default();
        filter.add("machine_id = ?", q.machine_id.as_deref());
        if let Some(target) = &q.target {
            filter.add("target_harness = ?", Some(&target.harness));
            filter.add("source_session_id = ?", Some(&target.source_session_id));
        }
        let (clauses, values) = filter.finish(q.reserving, &q.states)?;
        let lookahead = limit + 1;
        let mut statement = db.prepare(&format!(
            "WITH candidates AS MATERIALIZED (
                SELECT rowid AS id, {RESERVING_SQL} AS held, requested_at, attempt_id
                FROM review_attempts {clauses}
                ORDER BY held DESC, requested_at DESC, attempt_id DESC LIMIT {lookahead}
             ), page AS (
                SELECT id FROM candidates
                ORDER BY held DESC, requested_at DESC, attempt_id DESC LIMIT {limit}
             )
             SELECT {COLUMNS}, (SELECT COUNT(*) FROM candidates) > {limit} AS truncated
             FROM review_attempts WHERE rowid IN (SELECT id FROM page)
             ORDER BY requested_at DESC, attempt_id DESC LIMIT {limit}"
        ))?;
        let mut rows = statement.query(params_from_iter(values))?;
        let mut result = Attempts::default();
        while let Some(row) = rows.next()? {
            result.truncated = row.get("truncated")?;
            let mut a = attempt(row)?;
            if let Some(fields) = a.as_object_mut() {
                fields.remove("truncated");
            }
            if contract::valid(&mut a) {
                result.attempts.push(a);
            } else {
                result.skipped += 1;
                if let Some(tuple) = contract::unreadable(&a) {
                    result.unreadable.push(tuple);
                }
            }
        }
        Ok(result)
    })
}

pub fn query_review_target_resolution(
    store: &StoreSnapshot,
    machine: &str,
    harness: &str,
    source: &str,
    desktop: Option<&str>,
) -> Result<Value, StoreError> {
    store.read("queryReviewTargetResolution", |db| {
        let desktop = if harness == "claude" {
            db.query_row(
                "SELECT desktop_session_id,cwd,worktree_path,title FROM claude_desktop_sessions
                WHERE machine_id=?1 AND cli_session_id=?2 AND (?3 IS NULL OR desktop_session_id=?3)
                ORDER BY last_activity_at DESC,id DESC LIMIT 1",
                (machine, source, desktop),
                |r| {
                    Ok(json!({
                        "desktopSessionId":r.get::<_,String>(0)?,"cwd":r.get::<_,Option<String>>(1)?,
                        "worktreePath":r.get::<_,Option<String>>(2)?,"title":r.get::<_,Option<String>>(3)?
                    }))
                },
            )
            .optional()?
        } else {
            None
        };
        let session = db
            .query_row(
                "SELECT project_label, json_extract(source_row_json,'$.source.sourcePath'),json_extract(source_row_json,'$.name')
            FROM served_report_rows WHERE revision=(SELECT revision FROM served_report_current INNER JOIN served_report_revisions USING(revision)
                WHERE singleton=1 AND complete=1 LIMIT 1)
            AND machine_id=? AND json_extract(source_row_json,'$.source.harnessKey')=? AND json_extract(source_row_json,'$.source.sourceSessionId')=?
            ORDER BY ordinal LIMIT 1",
                (machine, harness, source),
                |r| {
                    Ok(json!({"projectLabel":r.get::<_,Option<String>>(0)?,
                "sourcePath":r.get_ref(1)?.as_str().ok(),"name":r.get_ref(2)?.as_str().ok()}))
                },
            )
            .optional()?;
        Ok(json!({"desktop":desktop,"session":session}))
    })
}

pub use contract::object_id;
