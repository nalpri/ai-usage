//! The operations that `typescript/rows.js` makes, done by the Rust store. Shared by the tests of this crate.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]
#![allow(dead_code, unreachable_pub, reason = "each test program uses a part of it")]

use std::convert::Infallible;
use std::ops::ControlFlow;

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::{RtkSavings, UsageRow};
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_batch;
use ai_usage_store_writer::rows::relabel::update_machine_label;
use ai_usage_store_writer::rows::retire::retire_sessions;
use ai_usage_store_writer::rows::savings::store_savings;
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct Machine {
    id: String,
    label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    rtk_command_count: u64,
    rtk_input_tokens: u64,
    rtk_output_tokens: u64,
    rtk_saved_tokens: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedIn {
    row_key: String,
    #[serde(flatten)]
    saved: Saved,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Step {
    Label {
        at: String,
        machine: Machine,
    },
    #[serde(rename_all = "camelCase")]
    Retire {
        at: String,
        machine: Machine,
        harness_key: String,
        session_ids: Vec<String>,
    },
    Rows {
        at: String,
        machine: Machine,
        rows: Vec<Value>,
    },
    Savings {
        at: String,
        savings: Vec<SavedIn>,
    },
    Sql {
        sql: String,
    },
}

impl Machine {
    fn row_machine(&self) -> RowMachine {
        RowMachine {
            id: self.id.clone(),
            label: self.label.clone(),
        }
    }
}

impl From<&Saved> for RtkSavings {
    fn from(saved: &Saved) -> Self {
        Self {
            command_count: saved.rtk_command_count,
            input_tokens: saved.rtk_input_tokens,
            output_tokens: saved.rtk_output_tokens,
            saved_tokens: saved.rtk_saved_tokens,
        }
    }
}

/// The clock of this process.
pub fn clock() -> Clock {
    Clock::from_environment().unwrap()
}

/// A row as a collector gives it.
pub fn collected(row: &Value) -> UsageRow {
    let mut collected = UsageRow::from_stored(&row.to_string()).unwrap();
    if row.get("rtkSavedTokens").is_some() {
        collected.rtk = Some((&Saved::deserialize(row).unwrap()).into());
    }
    collected
}

fn instant(text: &str) -> Timestamp {
    text.parse().unwrap()
}

impl Step {
    /// Does the operation, and answers as the TypeScript store does.
    pub fn run(&self, writer: &mut StoreWriter) -> Value {
        let store = writer.path().to_path_buf();
        if let Self::Sql { sql } = self {
            Connection::open(&store).unwrap().execute_batch(sql).unwrap();
            return Value::Null;
        }
        match self.answer(writer) {
            Ok(answer) => answer,
            Err(error) => json!({
                "message": error.to_string().replace(store.to_str().unwrap(), "<store>"),
                "reason": error.reason().as_str(),
            }),
        }
    }

    fn answer(&self, writer: &mut StoreWriter) -> Result<Value, StoreError> {
        match self {
            Self::Label { at, machine } => {
                let done = update_machine_label(writer, &machine.row_machine(), instant(at))?;
                Ok(json!({
                    "changed": done.is_changed,
                    "skippedRows": done.skipped_rows,
                    "updatedRows": done.updated_rows,
                }))
            }
            Self::Retire {
                at,
                machine,
                harness_key,
                session_ids,
            } => {
                let done = retire_sessions(writer, &machine.row_machine(), harness_key, session_ids, instant(at))?;
                Ok(json!({
                    "alreadyRetired": done.already_retired,
                    "retired": done.retired,
                    "skipped": done.skipped,
                    "unmatched": done.unmatched,
                }))
            }
            Self::Rows { at, machine, rows } => {
                let rows = rows.iter().map(collected).collect();
                let done = import_batch(writer, &machine.row_machine(), rows, instant(at))?;
                Ok(json!({
                    "deleted": 0,
                    "fleetChanged": done.is_fleet_changed,
                    "inserted": done.inserted,
                    "superseded": 0,
                    "unchanged": done.unchanged,
                    "updated": done.updated,
                    "warnings": 0,
                }))
            }
            Self::Savings { at, savings } => {
                let savings: Vec<(String, RtkSavings)> = savings
                    .iter()
                    .map(|row| (row.row_key.clone(), (&row.saved).into()))
                    .collect();
                let ControlFlow::Continue(done) =
                    store_savings(
                        writer,
                        &savings,
                        instant(at),
                        || ControlFlow::<Infallible>::Continue(()),
                    )?;
                Ok(json!({
                    "inserted": done.inserted,
                    "unchanged": done.unchanged,
                    "updated": done.updated,
                }))
            }
            Self::Sql { .. } => panic!("a statement needs no writer"),
        }
    }
}
