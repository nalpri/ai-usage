//! Sessions that a collector read, and that it says are no usage of its harness.

use std::collections::HashSet;

use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredJson};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row::UsageRow;
use ai_usage_store::{StoreError, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params, params_from_iter};

use super::{NAME_MACHINE, advance_fleet_generation, advance_generation, invalid_input, keep_fleet_order};
use crate::StoreWriter;

const RETIRE: &str = "retireLocalRows";

/// How many Sessions one statement looks for.
const LOOKUP: usize = 400;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Retired {
    pub retired: usize,
    /// Rows that were retired before.
    pub already_retired: usize,
    /// Rows that break a rule. They stay active.
    pub skipped: usize,
    /// Sessions without a row to retire. A superseded row is none.
    pub unmatched: usize,
}

/// Takes the rows of these Sessions out of the reports, in one transaction.
///
/// Only a Session that was read belongs here, and never one that is missing from its source. When it is imported again,
/// it counts again.
pub fn retire_sessions(
    writer: &mut StoreWriter,
    machine: &RowMachine,
    harness_key: &str,
    session_ids: &[String],
    retired_at: Timestamp,
) -> Result<Retired, StoreError> {
    let refused = |message| Err(StoreError::writing(RETIRE, writer.path(), invalid_input(message)));
    if machine.id.is_empty() || harness_key.is_empty() {
        return refused("Machine identity and harness key must be non-empty.");
    }
    if session_ids.iter().any(String::is_empty) {
        return refused("Source session ids must be non-empty.");
    }
    let mut named = HashSet::new();
    let sessions: Vec<&str> = session_ids
        .iter()
        .map(String::as_str)
        .filter(|session| named.insert(*session))
        .collect();
    if sessions.is_empty() {
        return Ok(Retired::default());
    }
    let now = format!("{retired_at:.3}");
    writer.transaction(RETIRE, |transaction| {
        let order = TextOrder::new()?;
        let mut result = Retired::default();
        for sessions in sessions.chunks(LOOKUP) {
            let rows = rows_of(transaction, machine, harness_key, sessions)?;
            let matched: HashSet<&str> = rows.iter().map(|row| row.session.as_str()).collect();
            result.unmatched += sessions.len() - matched.len();
            for row in &rows {
                if row.is_retired {
                    result.already_retired += 1;
                } else if retire(transaction, machine, harness_key, row.id, &order, &now)? {
                    result.retired += 1;
                } else {
                    result.skipped += 1;
                }
            }
        }
        if result.retired > 0 {
            keep_fleet_order(transaction, &machine.id)?;
            advance_generation(transaction)?;
            advance_fleet_generation(transaction)?;
        }
        Ok(result)
    })
}

struct Candidate {
    id: i64,
    session: String,
    is_retired: bool,
}

fn rows_of(
    store: &Connection,
    machine: &RowMachine,
    harness_key: &str,
    sessions: &[&str],
) -> Result<Vec<Candidate>, rusqlite::Error> {
    let of_sessions = [machine.id.as_str(), harness_key]
        .into_iter()
        .chain(sessions.iter().copied());
    store
        .prepare(&format!(
            "SELECT rowid, source_session_id, status = 'deleted' FROM usage_rows
             WHERE origin_machine_id = ? AND harness_key = ? AND source_authority = 'local-observed'
               AND status IN ('active', 'deleted') AND source_session_id IN ({})",
            vec!["?"; sessions.len()].join(", ")
        ))?
        .query_map(params_from_iter(of_sessions), |row| {
            Ok(Candidate {
                id: row.get(0)?,
                session: row.get(1)?,
                is_retired: row.get(2)?,
            })
        })?
        .collect()
}

/// Retires one row, unless it breaks a rule or is not what its columns say.
fn retire(
    store: &Connection,
    machine: &RowMachine,
    harness_key: &str,
    row: i64,
    order: &TextOrder,
    now: &str,
) -> Result<bool, StoreFailure> {
    let found = store
        .prepare_cached(
            "SELECT row_key, row_json,
               CASE WHEN json_valid(row_json) THEN json_extract(row_json, '$.source.harnessKey') IS ? END
             FROM usage_rows WHERE rowid = ?",
        )?
        .query_row(params![harness_key, row], |columns| {
            let Ok(json) = columns.get_ref(1)?.as_str() else {
                return Ok(None);
            };
            let is_of_harness: Option<bool> = columns.get(2)?;
            let checked = UsageRow::parse(json, order).filter(|row| {
                is_of_harness == Some(true)
                    && row.status() == RowStatus::Active.as_str()
                    && row.machine_id() == machine.id
            });
            let Some((checked, stored)) = checked.zip(StoredJson::read(json).ok()) else {
                return Ok(None);
            };
            let row_key: String = columns.get(0)?;
            Ok(Some((row_key, checked.machine_name(), stored)))
        })
        .optional()?
        .flatten();
    let Some((row_key, machine_name, mut stored)) = found else {
        return Ok(false);
    };
    stored.set_status(RowStatus::Deleted);
    store
        .prepare_cached(
            "UPDATE usage_rows
             SET content_hash = ?1, row_json = ?2, status = 'deleted', last_seen_at = ?3, updated_at = ?3
             WHERE rowid = ?4",
        )?
        .execute(params![stored.content_hash(), stored.to_json(), now, row])?;
    store.prepare_cached(NAME_MACHINE)?.execute([machine_name, row_key])?;
    Ok(true)
}
