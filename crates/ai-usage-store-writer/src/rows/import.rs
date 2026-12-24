//! The rows of a collector: new, changed, or seen again.

use std::ops::ControlFlow;

use ai_usage_domain::quota::instant::instant_ms;
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};

use super::savings::{self, Kept, Savings};
use super::{
    NAME_MACHINE, advance_fleet_generation, advance_generation, coverage, invalid_input, keep_fleet_order, name_of,
    text_of,
};
use crate::StoreWriter;

const IMPORT: &str = "importMergeRows";

/// A row that did not change is marked as seen once in each hour of the clock. The rows of a machine that fell quiet at
/// different minutes are then marked together, and not each at its own minute.
const HEARTBEAT_MS: i64 = 60 * 60 * 1000;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RowImport {
    pub inserted: usize,
    pub unchanged: usize,
    /// Rows that say something else than before, or that count again.
    pub updated: usize,
    /// Whether the readers of the machines have something new to read.
    pub is_fleet_changed: bool,
}

/// Stores the rows of a collection in one transaction: all of them, or nothing. A report would otherwise tell of a part
/// of the collection after an engine that was killed. A collection that is imported again changes nothing but when its
/// rows and savings were last seen.
///
/// The rows come in batches, so that they are never in memory at once. A batch that is a `Break` gives the collection up:
/// nothing of it is stored, and the answer is why.
///
/// A collector gives each Session one time. Of two rows of one Session the later one stays. A row without counters never
/// replaces one that has some.
pub fn import_collection<Reason>(
    writer: &mut StoreWriter,
    machine: &RowMachine,
    batches: impl IntoIterator<Item = ControlFlow<Reason, Vec<UsageRow>>>,
    imported_at: Timestamp,
) -> Result<ControlFlow<Reason, RowImport>, StoreError> {
    writer.transaction_unless_given_up(IMPORT, |transaction| {
        let mut import = Import::begin(transaction, machine, imported_at)?;
        for batch in batches {
            match batch {
                ControlFlow::Continue(rows) => import.write(rows)?,
                ControlFlow::Break(reason) => return Ok(ControlFlow::Break(reason)),
            }
        }
        import.finish().map(ControlFlow::Continue)
    })
}

/// Stores a collection of one batch.
pub fn import_batch(
    writer: &mut StoreWriter,
    machine: &RowMachine,
    rows: Vec<UsageRow>,
    imported_at: Timestamp,
) -> Result<RowImport, StoreError> {
    writer.transaction(IMPORT, |transaction| {
        let mut import = Import::begin(transaction, machine, imported_at)?;
        import.write(rows)?;
        import.finish()
    })
}

/// A row that this machine read, with what RTK saved in it.
struct Incoming {
    row: StoredRow,
    savings: Option<Savings>,
}

impl Incoming {
    fn of(row: UsageRow, machine: &RowMachine) -> Result<Self, StoreFailure> {
        Ok(Self {
            savings: row.rtk.as_ref().map(Savings::of).transpose()?,
            row: StoredRow::new(row, machine, RowStatus::Active).map_err(|error| unwritable(&error))?,
        })
    }
}

/// What the store has under the key of a row.
struct Known {
    /// Missing where the store holds no text. The row is then written again.
    content_hash: Option<String>,
    /// It counts, and this machine read it.
    is_current: bool,
    is_measured: bool,
    is_named: bool,
    is_same_day: bool,
    is_same_machine: bool,
    last_seen_at: Option<String>,
}

/// A collection on its way into the store.
struct Import<'a> {
    store: &'a Connection,
    machine: &'a RowMachine,
    now: String,
    /// Of the clock.
    hour: i64,
    done: RowImport,
    is_report_changed: bool,
}

impl<'a> Import<'a> {
    fn begin(store: &'a Connection, machine: &'a RowMachine, imported_at: Timestamp) -> Result<Self, StoreFailure> {
        if machine.id.is_empty() {
            return Err(invalid_input("Machine identity must be non-empty."));
        }
        Ok(Self {
            store,
            machine,
            now: format!("{imported_at:.3}"),
            hour: imported_at.as_millisecond().div_euclid(HEARTBEAT_MS),
            done: RowImport::default(),
            is_report_changed: false,
        })
    }

    fn write(&mut self, rows: Vec<UsageRow>) -> Result<(), StoreFailure> {
        rows.into_iter().try_for_each(|row| self.write_row(row))
    }

    fn write_row(&mut self, row: UsageRow) -> Result<(), StoreFailure> {
        let Incoming { row, savings } = &Incoming::of(row, self.machine)?;
        let Self {
            store,
            machine,
            now,
            hour,
            done,
            is_report_changed,
        } = self;
        let known = find(store, row, machine)?;
        let is_unmeasured = row.row().usage_unavailable == Some(true);
        match known {
            None => {
                insert(store, row, machine, now)?;
                done.inserted += 1;
                done.is_fleet_changed = true;
                *is_report_changed = true;
            }
            Some(known) if is_unmeasured && known.is_measured => {
                done.unchanged += 1;
                return Ok(());
            }
            Some(known) => {
                let is_same = known.is_current && known.content_hash.as_deref() == Some(row.content_hash());
                let seen_at = known.last_seen_at.as_deref();
                let is_due = seen_at
                    .and_then(instant_ms)
                    .is_none_or(|seen| *hour > seen.div_euclid(HEARTBEAT_MS));
                let is_fleet_changed = is_due
                    || !(known.is_current && known.is_named && known.is_same_day && known.is_same_machine)
                    || !(is_same || seen_at == Some(now));
                if !(is_same && known.is_named) {
                    update(store, row, machine, now)?;
                } else if is_fleet_changed {
                    touch(store, row, machine, now)?;
                }
                if is_same {
                    done.unchanged += 1;
                } else {
                    done.updated += 1;
                    if let Some(replaced) = &known.content_hash {
                        coverage::keep(store, row, replaced, now)?;
                    }
                }
                done.is_fleet_changed |= is_fleet_changed;
                *is_report_changed |= !is_same;
            }
        }
        if let Some(savings) = savings {
            *is_report_changed |= savings::keep(store, row.row_key(), savings, now)? != Kept::Unchanged;
        }
        Ok(())
    }

    fn finish(self) -> Result<RowImport, StoreFailure> {
        if self.is_report_changed {
            advance_generation(self.store)?;
        }
        if self.done.is_fleet_changed {
            keep_fleet_order(self.store, &self.machine.id)?;
            advance_fleet_generation(self.store)?;
        }
        Ok(self.done)
    }
}

fn find(store: &Connection, row: &StoredRow, machine: &RowMachine) -> Result<Option<Known>, rusqlite::Error> {
    store
        .prepare_cached(
            "SELECT content_hash, status = 'active' AND source_authority = 'local-observed',
               NOT COALESCE(CASE WHEN json_valid(row_json) THEN json_extract(row_json, '$.usageUnavailable') = 1 END, 0),
               fleet_metadata_valid = 1, active_date IS ?2, origin_machine_id = ?3 AND machine_label = ?4, last_seen_at
             FROM usage_rows
             WHERE row_key = ?1",
        )?
        .query_row(
            params![row.row_key(), active_date(row), machine.id, name_of(machine)],
            |columns| {
                Ok(Known {
                    content_hash: text_of(columns, 0)?,
                    is_current: columns.get(1)?,
                    is_measured: columns.get(2)?,
                    is_named: columns.get(3)?,
                    is_same_day: columns.get(4)?,
                    is_same_machine: columns.get(5)?,
                    last_seen_at: text_of(columns, 6)?,
                })
            },
        )
        .optional()
}

fn insert(store: &Connection, row: &StoredRow, machine: &RowMachine, now: &str) -> Result<(), StoreFailure> {
    write(
        store,
        "INSERT INTO usage_rows (
           row_key, origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority,
           content_hash, row_json, status, active_date, project, model, token_total,
           first_seen_at, last_seen_at, updated_at, superseded_by
         ) VALUES (?1, ?2, ?3, ?4, ?5, 'local-observed', ?6, ?7, 'active', ?8, ?9, ?10, ?11, ?12, ?12, ?12, NULL)",
        (row, machine, now),
    )
}

fn update(store: &Connection, row: &StoredRow, machine: &RowMachine, now: &str) -> Result<(), StoreFailure> {
    write(
        store,
        "UPDATE usage_rows
         SET origin_machine_id = ?2, harness_key = ?3, source_session_id = ?4, source_fingerprint = ?5,
           source_authority = 'local-observed', content_hash = ?6, row_json = ?7, status = 'active', active_date = ?8,
           project = ?9, model = ?10, token_total = ?11, last_seen_at = ?12, updated_at = ?12, superseded_by = NULL
         WHERE row_key = ?1",
        (row, machine, now),
    )
}

/// Runs a statement that takes every column of a row.
fn write(
    store: &Connection,
    statement: &str,
    (stored, machine, now): (&StoredRow, &RowMachine, &str),
) -> Result<(), StoreFailure> {
    let row = stored.row();
    let json = stored.to_json().map_err(|error| unwritable(&error))?;
    let token_total = i64::try_from(row.token_total()).map_err(|error| unwritable(&error))?;
    store.prepare_cached(statement)?.execute(params![
        stored.row_key(),
        machine.id,
        row.source.harness_key,
        row.source.source_session_id,
        stored.source_fingerprint(),
        stored.content_hash(),
        json,
        active_date(stored),
        row.project,
        row.model,
        token_total,
        now,
    ])?;
    Ok(name_machine(store, stored, machine)?)
}

/// Marks a row that did not change as seen. `updated_at` stays.
fn touch(store: &Connection, row: &StoredRow, machine: &RowMachine, now: &str) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached("UPDATE usage_rows SET last_seen_at = ? WHERE row_key = ?")?
        .execute([now, row.row_key()])?;
    name_machine(store, row, machine)
}

fn name_machine(store: &Connection, row: &StoredRow, machine: &RowMachine) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(NAME_MACHINE)?
        .execute([name_of(machine), row.row_key()])
        .map(drop)
}

fn active_date(row: &StoredRow) -> Option<String> {
    row.row().active_at().map(|instant| instant.to_string())
}

fn unwritable(error: &dyn std::error::Error) -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::StorageFailure,
        format!("The usage row cannot be stored: {error}"),
    )
}
