//! What the collectors read, kept as one row for each Session: the counterpart of `local-rows.ts`,
//! `row-supersession.ts` and `source-turn-records.ts` in `packages/usage-store`.
//!
//! A row is only ever changed by what a collector says. A Session that a source no longer holds stays as it is, so a pass
//! that was cancelled, or that could read only a part of its files, takes nothing away. A row goes out of the reports in
//! two ways, and keeps its place in the store in both:
//!
//! - [`retire`]: the collector read the Session and says that it is none of its rows.
//! - [`supersede`] and [`pass`]: another row now counts all that it counted.
//!
//! Everything here writes the rows that were read on this machine. A row that came from another one with a merge is
//! nobody's to change, until this machine reads the same Session itself.

pub mod import;
pub mod pass;
pub mod relabel;
pub mod retire;
pub mod savings;
mod stored;
pub mod supersede;
mod turns;

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use rusqlite::{Connection, OptionalExtension as _};

use crate::fleet_order;

/// Where a collector works: the machine and the harness whose rows it may change.
#[derive(Clone, Copy, Debug)]
pub struct RowScope<'a> {
    pub machine: &'a RowMachine,
    pub harness_key: &'a str,
}

/// How many values one statement asks for.
const LOOKUP: usize = 400;

/// Writes the name of its machine beside a row. A trigger takes it away with every change of the row, so this comes after.
const NAME_MACHINE: &str = "UPDATE usage_rows SET machine_label = ?, fleet_metadata_valid = 1 WHERE row_key = ?";

impl RowScope<'_> {
    fn require_named(self) -> Result<(), StoreFailure> {
        if self.machine.id.is_empty() || self.harness_key.is_empty() {
            return Err(invalid_input("Machine identity and harness key must be non-empty."));
        }
        Ok(())
    }
}

fn invalid_input(message: impl Into<String>) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::InvalidInput, message)
}

/// The name under which a machine is shown.
fn name_of(machine: &RowMachine) -> &str {
    if machine.label.is_empty() {
        &machine.id
    } else {
        &machine.label
    }
}

/// Tells the readers that a report of today differs from the last one.
fn advance_generation(store: &Connection) -> Result<(), rusqlite::Error> {
    advance(store, "generation")
}

/// Tells the readers that a machine was seen again, or shows other rows. Its place in their order follows.
fn advance_fleet(store: &Connection, machine_id: &str) -> Result<(), StoreFailure> {
    if is_order_stale(store, machine_id)? {
        fleet_order::rebuild(store)?;
    }
    Ok(advance(store, "machine_fleet_generation")?)
}

fn advance(store: &Connection, counter: &str) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached("UPDATE usage_store_metadata SET value = value + 1 WHERE key = ?")?
        .execute([counter])
        .map(drop)
}

/// Whether the machine has another name in the order than in the row that was seen last.
fn is_order_stale(store: &Connection, machine_id: &str) -> Result<bool, rusqlite::Error> {
    let seen: Option<String> = store
        .prepare_cached(
            "SELECT COALESCE(NULLIF(machine_label, ''), origin_machine_id)
             FROM usage_rows
             WHERE fleet_metadata_valid = 1 AND origin_machine_id = ?
             ORDER BY last_seen_at DESC, row_key ASC
             LIMIT 1",
        )?
        .query_row([machine_id], |row| row.get(0))
        .optional()?;
    let ordered: Option<String> = store
        .prepare_cached("SELECT machine_label FROM usage_machine_fleet_order WHERE origin_machine_id = ?")?
        .query_row([machine_id], |row| row.get(0))
        .optional()?;
    Ok(seen != ordered)
}

/// `?, ?, ?`
fn placeholders(count: usize) -> String {
    vec!["?"; count].join(", ")
}
