//! The statements that write a row, with the name of its machine beside it.

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_store::usage_row::RowColumns;
use rusqlite::{Connection, params};

use super::name_of;

/// Writes the name of the machine beside a row. A trigger takes it off with every change of the row, so this comes after.
const NAME_MACHINE: &str = "UPDATE usage_rows SET machine_label = ?, fleet_metadata_valid = 1 WHERE row_key = ?";

/// Who saw what a row says.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Authority {
    /// The collectors of this machine.
    LocalObserved,
    /// Another machine, which said so in a file.
    PortableOpaque,
}

impl Authority {
    const fn as_str(self) -> &'static str {
        match self {
            Self::LocalObserved => "local-observed",
            Self::PortableOpaque => "portable-opaque",
        }
    }
}

/// A row on its way into the store.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Written<'a> {
    pub(crate) row: &'a RowColumns,
    pub(crate) machine: &'a RowMachine,
    pub(crate) authority: Authority,
    pub(crate) now: &'a str,
}

pub(crate) fn insert(store: &Connection, written: &Written<'_>) -> Result<(), rusqlite::Error> {
    write(
        store,
        "INSERT INTO usage_rows (
           row_key, origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority,
           content_hash, row_json, status, active_date, project, model, token_total,
           first_seen_at, last_seen_at, updated_at, superseded_by
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?14, NULL)",
        written,
    )
}

pub(crate) fn update(store: &Connection, written: &Written<'_>) -> Result<(), rusqlite::Error> {
    write(
        store,
        "UPDATE usage_rows
         SET origin_machine_id = ?2, harness_key = ?3, source_session_id = ?4, source_fingerprint = ?5,
           source_authority = ?6, content_hash = ?7, row_json = ?8, status = ?9, active_date = ?10,
           project = ?11, model = ?12, token_total = ?13, last_seen_at = ?14, updated_at = ?14, superseded_by = NULL
         WHERE row_key = ?1",
        written,
    )
}

/// Marks a row that did not change as seen. `updated_at` stays.
pub(crate) fn mark_seen(
    store: &Connection,
    row_key: &str,
    machine: &RowMachine,
    now: &str,
) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached("UPDATE usage_rows SET last_seen_at = ? WHERE row_key = ?")?
        .execute([now, row_key])?;
    name_machine(store, row_key, name_of(machine))
}

pub(super) fn name_machine(store: &Connection, row_key: &str, name: &str) -> Result<(), rusqlite::Error> {
    store.prepare_cached(NAME_MACHINE)?.execute([name, row_key]).map(drop)
}

/// Runs a statement that takes every column of a row.
fn write(store: &Connection, statement: &str, written: &Written<'_>) -> Result<(), rusqlite::Error> {
    let Written {
        row,
        machine,
        authority,
        now,
    } = written;
    store.prepare_cached(statement)?.execute(params![
        row.row_key,
        machine.id,
        row.harness_key,
        row.source_session_id,
        row.source_fingerprint,
        authority.as_str(),
        row.content_hash,
        row.json,
        row.status.as_str(),
        row.active_date,
        row.project,
        row.model,
        row.token_total,
        now,
    ])?;
    name_machine(store, &row.row_key, name_of(machine))
}
