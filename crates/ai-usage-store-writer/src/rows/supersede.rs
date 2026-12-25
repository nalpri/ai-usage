//! Rows whose usage another row counts now. They stay in the store, out of the reports, with the key of the other one.

use ai_usage_domain::source_turn::ReproducedRow;
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredJson, StoredRow};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row::UsageRow;
use ai_usage_store::{StoreError, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};

use super::import::unwritable;
use super::write::name_machine;
use super::{advance_fleet_generation, advance_generation, invalid_input, keep_fleet_order, text_of};
use crate::StoreWriter;

const SUPERSEDE: &str = "supersedeReproducedLocalRows";

/// The rows that this machine read itself of one harness.
#[derive(Clone, Copy, Debug)]
pub(super) struct Scope<'a> {
    pub(super) machine_id: &'a str,
    pub(super) harness_key: &'a str,
}

impl<'a> Scope<'a> {
    pub(super) fn new(machine: &'a RowMachine, harness_key: &'a str) -> Result<Self, StoreFailure> {
        if machine.id.is_empty() || harness_key.is_empty() {
            return Err(invalid_input("Machine identity and harness key must be non-empty."));
        }
        Ok(Self {
            machine_id: &machine.id,
            harness_key,
        })
    }
}

/// A stored row that keeps every rule.
pub(super) struct Found {
    pub(super) usage: UsageRow,
    pub(super) stored: StoredJson,
}

impl Found {
    pub(super) fn read(json: &str, order: &TextOrder) -> Option<Self> {
        Some(Self {
            usage: UsageRow::parse(json, order)?,
            stored: StoredJson::read(json).ok()?,
        })
    }

    /// Whether the row says of itself what its columns say.
    pub(super) fn is(&self, status: RowStatus, scope: Scope<'_>) -> bool {
        self.usage.status() == status.as_str()
            && self.usage.machine_id() == scope.machine_id
            && self.usage.harness_key() == scope.harness_key
    }

    /// Writes the row with another status. When it was seen last does not change, since nobody saw it now.
    pub(super) fn write(
        &mut self,
        store: &Connection,
        row_key: &str,
        status: RowStatus,
        held_by: Option<&str>,
        now: &str,
    ) -> Result<(), rusqlite::Error> {
        self.stored.set_status(status);
        store
            .prepare_cached(
                "UPDATE usage_rows
                 SET content_hash = ?, row_json = ?, status = ?, superseded_by = ?, updated_at = ?
                 WHERE row_key = ?",
            )?
            .execute(params![
                self.stored.content_hash(),
                self.stored.to_json(),
                status.as_str(),
                held_by,
                now,
                row_key
            ])?;
        name_machine(store, row_key, &self.usage.machine_name())
    }
}

/// Tells the readers that rows count, or do not count any more.
pub(super) fn announce(store: &Connection, scope: Scope<'_>) -> Result<(), StoreFailure> {
    keep_fleet_order(store, scope.machine_id)?;
    advance_generation(store)?;
    advance_fleet_generation(store)?;
    Ok(())
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Superseded {
    pub superseded: usize,
    /// Rows that break a rule. They stay active.
    pub skipped: usize,
}

/// Takes the rows out of the reports that a source made again of a part of what it read, in one transaction (ADR 0098).
///
/// Only a row that is stored exactly like this is one of them, and only while the row that holds its usage counts. Where
/// a record with keys of `key_version` says what a row was made of, only the record decides.
pub fn supersede_reproduced(
    writer: &mut StoreWriter,
    machine: &RowMachine,
    harness_key: &str,
    key_version: Option<u32>,
    rows: &[ReproducedRow],
    at: Timestamp,
) -> Result<Superseded, StoreError> {
    let scope =
        Scope::new(machine, harness_key).map_err(|refused| StoreError::writing(SUPERSEDE, writer.path(), refused))?;
    if rows.is_empty() {
        return Ok(Superseded::default());
    }
    let now = format!("{at:.3}");
    writer.transaction(SUPERSEDE, |store| {
        let order = TextOrder::new()?;
        let mut result = Superseded::default();
        for ReproducedRow { row, held_by } in rows {
            let [row, held_by] = [row, held_by].map(|row| StoredRow::new(row.clone(), machine, RowStatus::Active));
            let row = row.map_err(|error| unwritable(&error))?;
            let held_by = held_by.map_err(|error| unwritable(&error))?;
            let Some(json) = candidate(store, scope, key_version, &row, &held_by)? else {
                continue;
            };
            match Found::read(&json, &order).filter(|found| found.is(RowStatus::Active, scope)) {
                Some(mut found) => {
                    let held_by = Some(held_by.row_key());
                    found.write(store, row.row_key(), RowStatus::Superseded, held_by, &now)?;
                    result.superseded += 1;
                }
                None => result.skipped += 1,
            }
        }
        if result.superseded > 0 {
            announce(store, scope)?;
        }
        Ok(result)
    })
}

/// What the store has under the key of a row that was made again, when it is the same row and counts beside the other
/// one. A column that holds no text gives an empty one, which is no row.
fn candidate(
    store: &Connection,
    scope: Scope<'_>,
    key_version: Option<u32>,
    row: &StoredRow,
    held_by: &StoredRow,
) -> Result<Option<String>, rusqlite::Error> {
    if row.row_key() == held_by.row_key() {
        return Ok(None);
    }
    store
        .prepare_cached(
            "SELECT row_json FROM usage_rows AS u
             WHERE row_key = ?1 AND content_hash = ?2 AND origin_machine_id = ?3 AND harness_key = ?4
               AND source_authority = 'local-observed' AND status = 'active' AND source_session_id IS NULL
               AND EXISTS (
                 SELECT 1 FROM usage_rows
                 WHERE row_key = ?5 AND origin_machine_id = ?3 AND harness_key = ?4
                   AND source_authority = 'local-observed' AND status = 'active'
               )
               AND NOT EXISTS (
                 SELECT 1 FROM usage_row_source_turns
                 WHERE row_key = ?1 AND turn_key_version = ?6 AND row_content_hash = ?2
               )",
        )?
        .query_row(
            params![
                row.row_key(),
                row.content_hash(),
                scope.machine_id,
                scope.harness_key,
                held_by.row_key(),
                key_version
            ],
            |columns| Ok(text_of(columns, 0)?.unwrap_or_default()),
        )
        .optional()
}
