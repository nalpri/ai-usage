//! What the collectors read, kept as one row for each Session: the counterpart of `local-rows.ts` in
//! `packages/usage-store`.
//!
//! A row changes only by what a collector says of it. A Session that its source no longer holds stays as it is, so a pass
//! that was cancelled, or that read only a part of its files, takes nothing away. Only [`retire`] takes a row out of the
//! reports, and the row keeps its place in the store.
//!
//! These functions write the rows that were read on this machine. A row that a merge brought from another one is left
//! alone, until this machine reads the same Session itself.

mod coverage;
pub mod import;
pub mod local;
pub mod relabel;
pub mod retire;
pub mod savings;

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use rusqlite::{Connection, OptionalExtension as _, Row};

use crate::fleet_order;

/// Writes the name of the machine beside a row. A trigger takes it off with every change of the row, so this comes after.
const NAME_MACHINE: &str = "UPDATE usage_rows SET machine_label = ?, fleet_metadata_valid = 1 WHERE row_key = ?";

/// A text of a stored row. SQLite also keeps bytes in a column of texts: they are read as no text, and one such row stops
/// nothing.
pub(crate) fn text_of(row: &Row<'_>, column: usize) -> Result<Option<String>, rusqlite::Error> {
    Ok(row.get_ref(column)?.as_str().ok().map(str::to_owned))
}

fn invalid_input(message: &str) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::InvalidInput, message)
}

/// The name that a machine has beside its rows: its identity when it has no other.
fn name_of(machine: &RowMachine) -> &str {
    if machine.label.is_empty() {
        &machine.id
    } else {
        &machine.label
    }
}

/// Tells the readers that a report made now differs from the last one.
pub(crate) fn advance_generation(store: &Connection) -> Result<(), rusqlite::Error> {
    advance(store, "generation")
}

/// Tells the readers that the machines changed: their names, or when they were last seen.
fn advance_fleet_generation(store: &Connection) -> Result<(), rusqlite::Error> {
    advance(store, "machine_fleet_generation")
}

fn advance(store: &Connection, counter: &str) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached("UPDATE usage_store_metadata SET value = value + 1 WHERE key = ?")?
        .execute([counter])
        .map(drop)
}

/// Writes the order of the machines again when this one has another name there than in its row that was seen last.
fn keep_fleet_order(store: &Connection, machine_id: &str) -> Result<(), StoreFailure> {
    let seen = store
        .prepare_cached(
            "SELECT COALESCE(NULLIF(machine_label, ''), origin_machine_id)
             FROM usage_rows
             WHERE fleet_metadata_valid = 1 AND origin_machine_id = ?
             ORDER BY last_seen_at DESC, row_key ASC
             LIMIT 1",
        )?
        .query_row([machine_id], |row| text_of(row, 0))
        .optional()?;
    let ordered = store
        .prepare_cached("SELECT machine_label FROM usage_machine_fleet_order WHERE origin_machine_id = ?")?
        .query_row([machine_id], |row| text_of(row, 0))
        .optional()?;
    if seen != ordered {
        fleet_order::rebuild(store)?;
    }
    Ok(())
}
