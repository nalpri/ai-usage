//! Functions of the candidate that no process, protocol or page exposes on its own, called directly by the verification
//! harness and by the browser suites: `ai-usage-seams <operation>`, input as JSON on standard input, answer as JSON on
//! standard output. What the function refuses is an answer too, `{"failure": "…"}`. Failing to reach the function ends
//! the program instead.
//!
//! It exists only with the `verification` feature, which no production build enables. No crate depends on it.
//!
//! An operation takes no writer lease, as in the reference: whoever runs it does so while nothing else writes.

mod write_store;

use std::io::{self, Read as _, Write as _};
use std::path::PathBuf;
use std::process::ExitCode;

use ai_usage_domain::json_input;
use ai_usage_platform::clock::{Clock, ClockError};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, import_batch};
use jiff::Timestamp;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use write_store::write_store;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const USAGE: u8 = 64;

#[derive(Debug, thiserror::Error)]
enum SeamError {
    #[error("the input cannot be read: {0}")]
    Input(#[from] serde_json::Error),
    #[error("the input cannot be read or the answer written: {0}")]
    Stream(#[from] io::Error),
    #[error("the clock cannot be read: {0}")]
    Clock(#[from] ClockError),
    #[error("a step cannot be done: {0}")]
    Step(String),
}

#[expect(
    clippy::print_stderr,
    reason = "whoever runs it sees why an operation cannot be reached"
)]
fn main() -> ExitCode {
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    let answer = match arguments.as_slice() {
        [operation] if operation == "import-quota" => answer(import_quota),
        [operation] if operation == "write-store" => answer(write_store),
        _ => {
            eprintln!("usage: ai-usage-seams import-quota|write-store < input.json");
            return ExitCode::from(USAGE);
        }
    };
    match answer {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ai-usage-seams: {error}");
            ExitCode::FAILURE
        }
    }
}

fn answer<Input: DeserializeOwned>(
    operation: impl FnOnce(Input, &Clock) -> Result<Value, SeamError>,
) -> Result<(), SeamError> {
    let mut text = String::new();
    io::stdin().lock().read_to_string(&mut text)?;
    let input = json_input::from_str(&text)?;
    let answer = operation(input, &Clock::from_environment()?)?;
    writeln!(io::stdout().lock(), "{answer}")?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportQuota {
    db_path: PathBuf,
    imported_at: Timestamp,
    items: Vec<ImportedItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportedItem {
    observation: Value,
    source_event_key: Option<String>,
}

fn batch_of(items: Vec<ImportedItem>, imported_at: Timestamp) -> QuotaBatch {
    QuotaBatch {
        items: items
            .into_iter()
            .map(|item| QuotaItem {
                observation: item.observation.into(),
                source_event_key: item.source_event_key,
            })
            .collect(),
        cursors: Vec::new(),
        imported_at,
    }
}

/// Imports readings with the keys that a replay is recognised by. No source takes such a key from outside.
fn import_quota(input: ImportQuota, clock: &Clock) -> Result<Value, SeamError> {
    let batch = batch_of(input.items, input.imported_at);
    let import = || -> Result<Value, StoreError> {
        let result = import_batch(&mut StoreWriter::open(&input.db_path, clock)?, &batch)?;
        Ok(json!({ "coalesced": result.coalesced, "inserted": result.inserted, "unchanged": result.unchanged }))
    };
    Ok(import().unwrap_or_else(|error| json!({ "failure": format!("UsageStoreError: {error}") })))
}
