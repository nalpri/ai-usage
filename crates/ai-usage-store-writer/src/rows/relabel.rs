//! The machine that writes the store, and its name on the rows that it read before it was renamed.

use ai_usage_domain::stored_row::{RowMachine, StoredJson};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row::UsageRow;
use ai_usage_store::{StoreError, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};

use super::{NAME_MACHINE, advance_fleet_generation, advance_generation, coverage, invalid_input, text_of};
use crate::{StoreWriter, fleet_order};

const RELABEL: &str = "updateUsageMachineLabel";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Relabelled {
    /// Whether the machine or one of its rows had another name.
    pub is_changed: bool,
    pub updated_rows: usize,
    /// Rows that break a rule. They keep the name they had.
    pub skipped_rows: usize,
}

/// Records the machine that writes the store, and gives its name to every row that was read on it. The readers show
/// nothing that was read on this machine before it is recorded.
pub fn update_machine_label(
    writer: &mut StoreWriter,
    machine: &RowMachine,
    updated_at: Timestamp,
) -> Result<Relabelled, StoreError> {
    if machine.id.is_empty() {
        let failure = invalid_input("Machine identity must be non-empty.");
        return Err(StoreError::writing(RELABEL, writer.path(), failure));
    }
    let now = format!("{updated_at:.3}");
    writer.transaction(RELABEL, |transaction| {
        let mut result = Relabelled {
            is_changed: record(transaction, machine, &now)?,
            ..Relabelled::default()
        };
        let order = TextOrder::new()?;
        let rows: Vec<i64> = transaction
            .prepare(
                "SELECT rowid FROM usage_rows
                 WHERE origin_machine_id = ? AND source_authority = 'local-observed' ORDER BY rowid",
            )?
            .query_map([&machine.id], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        // One at a time: a store holds tens of thousands, and some are large.
        for row in rows {
            match rename(transaction, machine, row, &order, &now)? {
                Renamed::Already => {}
                Renamed::Now => result.updated_rows += 1,
                Renamed::Refused => result.skipped_rows += 1,
            }
        }
        if result.updated_rows > 0 {
            result.is_changed = true;
            fleet_order::rebuild(transaction)?;
        }
        if result.is_changed {
            advance_generation(transaction)?;
            advance_fleet_generation(transaction)?;
        }
        Ok(result)
    })
}

/// Writes whose store it is, and tells whether it had another owner or its owner another name.
fn record(store: &Connection, machine: &RowMachine, now: &str) -> Result<bool, rusqlite::Error> {
    let written = store.execute(
        "INSERT INTO usage_local_machine (singleton, machine_id, machine_label, updated_at) VALUES (1, ?, ?, ?)
         ON CONFLICT (singleton) DO UPDATE SET
           machine_id = excluded.machine_id,
           machine_label = excluded.machine_label,
           updated_at = excluded.updated_at
         WHERE machine_id <> excluded.machine_id OR machine_label <> excluded.machine_label",
        [&machine.id, &machine.label, now],
    )?;
    Ok(written > 0)
}

enum Renamed {
    Already,
    Now,
    /// The row breaks a rule.
    Refused,
}

fn rename(
    store: &Connection,
    machine: &RowMachine,
    row: i64,
    order: &TextOrder,
    now: &str,
) -> Result<Renamed, StoreFailure> {
    let found = store
        .prepare_cached(
            "SELECT row_key, row_json,
               machine_label = ?1 AND fleet_metadata_valid = 1
                 AND CASE WHEN json_valid(row_json) THEN json_extract(row_json, '$.source.machineLabel') IS ?1 END,
               EXISTS (SELECT 1 FROM usage_row_source_turns AS record WHERE record.row_key = usage_rows.row_key)
             FROM usage_rows WHERE rowid = ?2",
        )?
        .query_row(params![machine.label, row], |columns| {
            let Ok(json) = columns.get_ref(1)?.as_str() else {
                return Ok(None);
            };
            if UsageRow::parse(json, order).is_none_or(|row| row.machine_id() != machine.id) {
                return Ok(None);
            }
            let is_named: Option<bool> = columns.get(2)?;
            let named = (is_named != Some(true)).then(|| StoredJson::read(json));
            Ok(text_of(columns, 0)?.zip(Some((named, columns.get(3)?))))
        })
        .optional()?
        .flatten();
    let (row_key, mut stored, has_record): (String, _, bool) = match found {
        None | Some((_, (Some(Err(_)), _))) => return Ok(Renamed::Refused),
        Some((_, (None, _))) => return Ok(Renamed::Already),
        Some((row_key, (Some(Ok(stored)), has_record))) => (row_key, stored, has_record),
    };
    // Few rows have a record, and each digest takes as long as the rest.
    let recorded = has_record.then(|| stored.active_content_hash());
    stored.set_machine_label(&machine.label);
    store
        .prepare_cached("UPDATE usage_rows SET content_hash = ?, row_json = ?, updated_at = ? WHERE rowid = ?")?
        .execute(params![stored.content_hash(), stored.to_json(), now, row])?;
    if let Some(recorded) = recorded {
        coverage::rename(store, &row_key, &recorded, &stored.active_content_hash())?;
    }
    store
        .prepare_cached(NAME_MACHINE)?
        .execute([&machine.label, &row_key])?;
    Ok(Renamed::Now)
}
