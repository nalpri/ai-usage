//! Guarded state changes shared by the two tables. Only the columns below can be patched.

use super::invalid;
use ai_usage_domain::{
    json_output::stringify,
    review::{AttemptState, JobState},
    text::cut,
    vocabulary::Vocabulary,
};
use ai_usage_store::{
    StoreFailure,
    reviews::{LIVE_SQL, MAX_RECORDS, check_size},
};
use rusqlite::{
    Connection, OptionalExtension as _, params_from_iter,
    types::{Value as Sql, ValueRef},
};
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

/// A missing field leaves the column unchanged. Only nullable columns accept Set(None).
#[derive(Default, Clone, Copy)]
pub enum Field<T> {
    #[default]
    Absent,
    Set(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Field<T> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        T::deserialize(deserializer).map(Self::Set)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Transition<S, P> {
    pub at: String,
    pub from_states: Option<Vec<S>>,
    pub patch: P,
}

pub struct LiveRow {
    pub id: String,
    /// Recovery must still visit a live row when the stored PID has the wrong SQLite type.
    pub pid: Value,
    pub state: String,
}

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
}

pub(crate) trait StatePatch<S: Vocabulary>: Assignments {
    const FAMILY: Family;
    const LIVE: &'static [S];
    fn target(&self) -> Field<S>;
    fn reaching(target: S) -> &'static [S];
}

impl StatePatch<AttemptState> for super::Patch {
    const FAMILY: Family = Family::Review;
    const LIVE: &'static [AttemptState] = &[AttemptState::Requested, AttemptState::Starting, AttemptState::Running];

    fn target(&self) -> Field<AttemptState> {
        self.state
    }

    fn reaching(target: AttemptState) -> &'static [AttemptState] {
        match target {
            AttemptState::Starting => &[AttemptState::Requested],
            AttemptState::Running | AttemptState::Finished | AttemptState::Failed | AttemptState::Lost => Self::LIVE,
            AttemptState::Requested | AttemptState::Refused => &[],
        }
    }
}

impl StatePatch<JobState> for crate::delegations::Patch {
    const FAMILY: Family = Family::Job;
    const LIVE: &'static [JobState] = &[JobState::Requested, JobState::Starting, JobState::Running];

    fn target(&self) -> Field<JobState> {
        self.state
    }

    fn reaching(target: JobState) -> &'static [JobState] {
        match target {
            JobState::Starting => &[JobState::Requested],
            JobState::Running | JobState::Finished | JobState::Failed | JobState::Cancelled => Self::LIVE,
            JobState::Requested | JobState::Refused | JobState::Abstained | JobState::Lost => &[],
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

/// What a column of JSON holds. A JSON null is no value there, as an absent one.
pub(crate) fn json_column(value: Option<&Value>) -> Option<String> {
    value.filter(|value| !value.is_null()).map(stringify)
}

pub(crate) trait Assignments {
    fn apply(&self, update: &mut Update);
}

pub(crate) struct Update {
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
    pub(crate) fn set(&mut self, column: &str, value: impl Into<Sql>) {
        self.assignments.push(format!("{column} = ?"));
        self.values.push(value.into());
    }
    pub(crate) fn field<T: Clone + Into<Sql>>(&mut self, column: &str, field: &Field<T>) {
        if let Field::Set(value) = field {
            self.set(column, value.clone());
        }
    }

    pub(crate) fn json(&mut self, column: &str, field: &Field<Option<Value>>) {
        if let Field::Set(value) = field {
            self.set(column, json_column(value.as_ref()));
        }
    }
}

pub(crate) fn transition<S: Vocabulary + Eq + serde::Serialize, P: StatePatch<S>>(
    db: &Connection,
    id: &str,
    change: &Transition<S, P>,
) -> Result<Value, StoreFailure> {
    let target = change.patch.target();
    let allowed = match target {
        Field::Absent => P::LIVE,
        Field::Set(s) => P::reaching(s),
    };
    let from = change.from_states.as_deref().unwrap_or(allowed);
    if let Field::Set(to) = target
        && from.iter().any(|s| !allowed.contains(s))
    {
        let names = from.iter().map(|s| s.text()).collect::<Vec<_>>().join(", ");
        return Err(invalid(format!(
            "The states {names} include one the transition table does not let reach {}.",
            to.text()
        )));
    }
    if from.is_empty() {
        return Ok(json!({"applied":false}));
    }
    let mut update = Update::new(&change.at);
    if let Field::Set(target) = target {
        update.set("state", target.text().to_owned());
    }
    change.patch.apply(&mut update);
    let (table, key) = P::FAMILY.table();
    let sql = format!(
        "UPDATE {table} SET {} WHERE {key}=? AND state IN (SELECT value FROM json_each(?))",
        update.assignments.join(", ")
    );
    update
        .values
        .extend([Sql::Text(id.to_owned()), Sql::Text(stringify(&json!(from)))]);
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
                pid: match r.get_ref(1)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => Value::from(n),
                    ValueRef::Real(n) => Value::from(n),
                    ValueRef::Text(text) => Value::from(String::from_utf8_lossy(text)),
                    // Bun exposes a blob as a Uint8Array with indexed JSON properties.
                    ValueRef::Blob(bytes) => Value::Object(
                        bytes
                            .iter()
                            .enumerate()
                            .map(|(index, byte)| (index.to_string(), Value::from(*byte)))
                            .collect(),
                    ),
                },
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
    outcome: Option<&impl Assignments>,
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
        patch.apply(&mut update);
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
