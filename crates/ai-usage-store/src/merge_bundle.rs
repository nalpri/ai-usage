//! The file in which this machine gives its Sessions to another one. The counterpart of `queryLocalMergeBundle` and of
//! `serializeUsageMergeBundle` of the TypeScript application, byte for byte.

use rusqlite::Connection;
use serde_json::{Value, json};

use ai_usage_domain::json_output::{pretty_within, stringify};

use crate::local_machine::{LocalMachine, local_machine};
use crate::row_savings::savings_of;
use crate::text_order::TextOrder;
use crate::usage_row::UsageRow;
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

const VERSION: u32 = 3;
/// No machine takes a file with more Sessions, or a larger one.
pub(crate) const MAX_ROWS: usize = 50_000;
const MAX_BYTES: usize = 64 * 1024 * 1024;
/// About how large a piece of the text is.
const PIECE_BYTES: usize = 256 * 1024;

#[derive(Debug)]
pub struct MergeBundle {
    pub machine: LocalMachine,
    /// The text of the file. Whoever sends it can let go of each piece.
    pub pieces: Vec<String>,
    pub bytes: usize,
}

/// Every Session that this machine read, those that no longer count with them, so that the other machine learns of it. What
/// came in a file is not given on, and a row that breaks a rule is left out.
///
/// The rows are read one by one, and the text is whole before any of it is sent: the store is free again then, however
/// slowly the other side reads.
pub fn local_merge_bundle(snapshot: &StoreSnapshot, generated_at: &str) -> Result<MergeBundle, StoreError> {
    let machine = local_machine(snapshot)?;
    snapshot.read("queryLocalMergeBundle", |connection| {
        let order = TextOrder::new()?;
        let rows = local_rows(connection, &machine)?;
        let mut text = Text::default();
        text.push(&head_of(&machine, generated_at))?;
        let mut is_first = true;
        for rowid in rows {
            let Some(row) = read_row(connection, rowid, &order)? else {
                continue;
            };
            let given = row.given_by(&machine, savings_of(connection, rowid)?);
            text.push(if is_first { "\n    " } else { ",\n    " })?;
            text.push(&given.to_pretty_json(2))?;
            is_first = false;
        }
        text.push(if is_first { "],\n" } else { "\n  ],\n" })?;
        text.push("  \"warnings\": []\n}\n")?;
        let (pieces, bytes) = text.finish();
        Ok(MergeBundle { machine, pieces, bytes })
    })
}

/// The numbers SQLite gives the rows, the last active one first. They are counted before they are sorted, so a store with
/// too many takes no memory for them.
fn local_rows(connection: &Connection, machine: &LocalMachine) -> Result<Vec<i64>, StoreFailure> {
    const OF_THIS_MACHINE: &str = "FROM usage_rows
         WHERE origin_machine_id = ? AND source_authority = 'local-observed'
           AND status IN ('active', 'superseded', 'deleted')";
    let count: usize = connection.query_row(&format!("SELECT COUNT(*) {OF_THIS_MACHINE}"), [&machine.id], |row| {
        row.get(0)
    })?;
    if count > MAX_ROWS {
        return Err(StoreFailure::stated(
            StoreErrorReason::InvalidInput,
            format!("Usage merge bundle contains {count} rows; maximum is {MAX_ROWS}"),
        ));
    }
    let mut statement = connection.prepare(&format!(
        "SELECT rowid {OF_THIS_MACHINE}
         ORDER BY COALESCE(active_date, '') DESC, row_key ASC"
    ))?;
    let rows = statement
        .query_map([&machine.id], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

/// `None` for a row that no version can have written.
fn read_row(connection: &Connection, rowid: i64, order: &TextOrder) -> Result<Option<UsageRow>, StoreFailure> {
    let mut statement = connection.prepare_cached("SELECT row_json FROM usage_rows WHERE rowid = ?")?;
    let row = statement.query_row([rowid], |row| {
        Ok(row
            .get_ref(0)?
            .as_str()
            .ok()
            .and_then(|json| UsageRow::parse(json, order)))
    })?;
    Ok(row)
}

/// The text up to the first row.
fn head_of(LocalMachine { id, label }: &LocalMachine, generated_at: &str) -> String {
    let machine = json!({ "id": id, "label": label });
    let machine = machine.as_object().map(|machine| pretty_within(machine, 1));
    let machine = machine.unwrap_or_default();
    let generated_at = stringify(&Value::from(generated_at));
    format!(
        "{{\n  \"version\": {VERSION},\n  \"machine\": {machine},\n  \"generatedAt\": {generated_at},\n  \"rows\": ["
    )
}

/// A text of limited size in pieces, so that it is never moved as a whole to a larger place while it grows.
#[derive(Default)]
struct Text {
    pieces: Vec<String>,
    last: String,
    bytes: usize,
}

impl Text {
    fn push(&mut self, part: &str) -> Result<(), StoreFailure> {
        self.bytes += part.len();
        if self.bytes > MAX_BYTES {
            return Err(StoreFailure::stated(
                StoreErrorReason::InvalidInput,
                format!("Usage merge bundle is larger than {MAX_BYTES} bytes"),
            ));
        }
        self.last.push_str(part);
        if self.last.len() >= PIECE_BYTES {
            self.pieces.push(std::mem::take(&mut self.last));
        }
        Ok(())
    }

    fn finish(mut self) -> (Vec<String>, usize) {
        self.pieces.push(self.last);
        (self.pieces, self.bytes)
    }
}
