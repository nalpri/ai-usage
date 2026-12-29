//! Guarded state changes shared by the two tables. Only the columns below can be patched.

use super::{bounded, invalid};
use ai_usage_domain::{json_output::stringify, text::cut};
use ai_usage_store::{
    StoreFailure,
    reviews::{LIVE_SQL, MAX_RECORDS, check_size},
};
use rusqlite::{Connection, OptionalExtension as _, params_from_iter, types::Value as Sql};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Family {
    Review,
    Job,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Evidence {
    ProcessAbsent,
    OutcomeRecordedLate,
    OperatorDeclaredEnded,
}

impl Evidence {
    fn text(self) -> &'static str {
        match self {
            Self::ProcessAbsent => "process-absent",
            Self::OutcomeRecordedLate => "outcome-recorded-late",
            Self::OperatorDeclaredEnded => "operator-declared-ended",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub at: String,
    pub from_states: Option<Vec<String>>,
    /// Omitted keys leave columns alone. An explicit null clears one.
    pub patch: Value,
}

pub struct LiveRow {
    pub id: String,
    pub pid: Option<i64>,
    pub state: String,
}

const LIVE: &[&str] = &["requested", "starting", "running"];
impl Family {
    fn table(self) -> (&'static str, &'static str) {
        match self {
            Self::Review => ("review_attempts", "attempt_id"),
            Self::Job => ("delegation_jobs", "job_id"),
        }
    }
    fn reason_limit(self) -> usize {
        match self {
            Self::Review => 512,
            Self::Job => 2000,
        }
    }
    fn reaching(self, state: &str) -> &'static [&'static str] {
        match state {
            "starting" => &["requested"],
            "running" | "finished" | "failed" => LIVE,
            "lost" if self == Self::Review => LIVE,
            "cancelled" if self == Self::Job => LIVE,
            _ => &[],
        }
    }
}

/// A split surrogate goes to SQLite as U+FFFD in plain text, but JSON.stringify
/// leaves the escaped high surrogate in the JSON columns.
pub(crate) fn quoted_prefix(text: &str, limit: usize) -> String {
    let prefix = cut(text, limit);
    if let Some(unit) = limit.checked_sub(1).and_then(|i| text.encode_utf16().nth(i))
        && (0xd800..=0xdbff).contains(&unit)
    {
        let mut quoted = stringify(&json!(cut(text, limit - 1)));
        quoted.pop();
        return format!("{quoted}\\u{unit:04x}\"");
    }
    stringify(&json!(prefix))
}

fn result_json(value: &Value) -> String {
    let excerpt = value["excerpt"]
        .as_str()
        .map_or_else(|| "null".into(), |s| quoted_prefix(s, 4000));
    let kind = stringify(&value["kind"]);
    let review = stringify(&value["review"]);
    format!(r#"{{"excerpt":{excerpt},"kind":{kind},"review":{review}}}"#)
}

struct Update {
    assignments: Vec<String>,
    values: Vec<Sql>,
}

impl Update {
    fn new(at: &str) -> Self {
        Self {
            assignments: vec!["updated_at = ?".into()],
            values: vec![at.to_owned().into()],
        }
    }
    fn set(&mut self, column: &str, value: impl Into<Sql>) {
        self.assignments.push(format!("{column} = ?"));
        self.values.push(value.into());
    }
    fn patch(&mut self, family: Family, patch: &Value, late: bool) -> Result<(), StoreFailure> {
        let fields = patch.as_object().ok_or_else(|| invalid("Expected a patch object"))?;
        for (key, value) in fields {
            if late
                && matches!(
                    key.as_str(),
                    "state" | "scope" | "executedScope" | "guarantee" | "startedAt" | "refusalReason"
                )
            {
                continue;
            }
            let column = match (family, key.as_str()) {
                (_, "endedAt") => "ended_at",
                (_, "exitCode") => "exit_code",
                (_, "guarantee") => "guarantee_json",
                (_, "nativeSessionId") => "native_session_id",
                (_, "startedAt") => "started_at",
                (_, "state") => "state",
                (_, "pid") => "pid",
                (_, "failureReason") => {
                    self.set("failure_reason", bounded(value.as_str(), family.reason_limit()));
                    continue;
                }
                (Family::Review, "scope") => "scope_json",
                (Family::Review, "nativeTurnId") => "native_turn_id",
                (Family::Review, "numTurns") => "num_turns",
                (Family::Review, "stopRequestedAt") => "stop_requested_at",
                (Family::Review, "stopConfirmedAt") => "stop_confirmed_at",
                (Family::Review, "durationMs") => "duration_ms",
                (Family::Review, "resultKind") => "result_kind",
                (Family::Review, "resultExcerpt") => {
                    self.set("result_excerpt", bounded(value.as_str(), 4000));
                    continue;
                }
                (Family::Review, "validations") => {
                    let validations: Vec<_> = value.as_array().into_iter().flatten().take(32).collect();
                    self.set("validations_json", stringify(&json!(validations)));
                    continue;
                }
                (Family::Job, "executedScope") => "executed_scope_json",
                (Family::Job, "usage") => "usage_json",
                (Family::Job, "harnessVersion") => "harness_version",
                (Family::Job, "modelResolved") => "model_resolved",
                (Family::Job, "refusalReason") => "refusal_reason",
                (Family::Job, "result") => {
                    let text = (!value.is_null()).then(|| result_json(value));
                    self.set("result_kind", value["kind"].as_str().map(str::to_owned));
                    self.set("result_json", text);
                    continue;
                }
                _ => continue,
            };
            let sql = match value {
                Value::Null => Sql::Null,
                _ if column.ends_with("_json") => Sql::Text(stringify(value)),
                Value::String(s) => Sql::Text(s.clone()),
                Value::Number(n) => n
                    .as_i64()
                    .map(Sql::Integer)
                    .or_else(|| n.as_f64().map(Sql::Real))
                    .ok_or_else(|| invalid("Invalid patch number"))?,
                Value::Bool(_) | Value::Object(_) | Value::Array(_) => return Err(invalid("Invalid patch value")),
            };
            self.set(column, sql);
        }
        Ok(())
    }
}

pub(crate) fn transition(
    db: &Connection,
    family: Family,
    id: &str,
    change: &Transition,
) -> Result<Value, StoreFailure> {
    let target = change
        .patch
        .get("state")
        .map(|v| v.as_str().ok_or_else(|| invalid("Invalid target state")))
        .transpose()?;
    let allowed = target.map_or(LIVE, |state| family.reaching(state));
    let from = if let Some(from) = &change.from_states {
        if let Some(to) = target
            && from.iter().any(|s| !allowed.contains(&s.as_str()))
        {
            return Err(invalid(format!(
                "The states {} include one the transition table does not let reach {to}.",
                from.join(", ")
            )));
        }
        json!(from)
    } else {
        json!(allowed)
    };
    if from.get(0).is_none() {
        return Ok(json!({"applied":false}));
    }
    let mut update = Update::new(&change.at);
    update.patch(family, &change.patch, false)?;
    let (table, key) = family.table();
    let sql = format!(
        "UPDATE {table} SET {} WHERE {key}=? AND state IN (SELECT value FROM json_each(?))",
        update.assignments.join(", ")
    );
    update
        .values
        .extend([Sql::Text(id.to_owned()), Sql::Text(stringify(&from))]);
    Ok(json!({"applied":db.execute(&sql,params_from_iter(update.values))?>0}))
}

pub(crate) fn mark_lost(
    db: &Connection,
    family: Family,
    machine: &str,
    at: &str,
    mut reason: impl FnMut(&LiveRow) -> String,
) -> Result<Value, StoreFailure> {
    let (table, key) = family.table();
    let order = match family {
        Family::Review => "requested_at",
        Family::Job => "requested_at, job_id",
    };
    let mut select = db.prepare(&format!(
        "SELECT {key}, pid, state FROM {table} WHERE machine_id=? AND {LIVE_SQL} ORDER BY {order} LIMIT ?"
    ))?;
    let rows = select
        .query_map((machine, MAX_RECORDS + 1), |r| {
            Ok(LiveRow {
                id: r.get(0)?,
                pid: r.get(1)?,
                state: r.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    check_size(rows.len())?;
    let mut update = db.prepare(&format!("UPDATE {table} SET state='lost',ended_at=COALESCE(ended_at,?1),updated_at=?1,failure_reason=?2 WHERE {key}=?3 AND {LIVE_SQL}"))?;
    let mut lost = Vec::new();
    for row in rows {
        let text = reason(&row);
        update.execute((at, cut(&text, family.reason_limit()).as_ref(), &row.id))?;
        lost.push(row.id);
    }
    Ok(json!({"lost":lost}))
}

pub(crate) fn release(
    db: &Connection,
    family: Family,
    id: &str,
    at: &str,
    evidence: Evidence,
    outcome: Option<&Value>,
) -> Result<Value, StoreFailure> {
    let (table, key) = family.table();
    let complete: Option<bool> = db.query_row(&format!("SELECT released_at IS NOT NULL AND release_evidence IS NOT NULL FROM {table} WHERE {key}=? AND state='lost'"), [id], |r| r.get(0)).optional()?;
    let Some(complete) = complete else {
        return Ok(json!({"applied":false}));
    };
    let mut update = Update::new(at);
    update.assignments.push("released_at=COALESCE(released_at,?)".into());
    update.assignments.push(
        "release_evidence=CASE WHEN released_at IS NULL OR release_evidence IS NULL THEN ? ELSE release_evidence END"
            .into(),
    );
    update
        .values
        .extend([Sql::Text(at.to_owned()), Sql::Text(evidence.text().to_owned())]);
    if let Some(patch) = outcome {
        update.patch(family, patch, true)?;
    }
    update.values.push(Sql::Text(id.to_owned()));
    let sql = format!(
        "UPDATE {table} SET {} WHERE {key}=? AND state='lost' RETURNING released_at,release_evidence",
        update.assignments.join(", ")
    );
    let result = db
        .query_row(&sql, params_from_iter(update.values), |row| match family {
            Family::Job => Ok(json!({"applied":true})),
            Family::Review => Ok(json!({"applied":true,"recorded":!complete,"releasedAt":row.get_ref(0)?.as_str().ok(),"releaseEvidence":row.get_ref(1)?.as_str().ok()})),
        })
        .optional()?;
    Ok(result.unwrap_or_else(|| json!({"applied":false})))
}
