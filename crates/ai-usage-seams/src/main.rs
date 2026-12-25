//! Functions of the candidate that no process, protocol or page exposes on its own, called directly by the verification
//! harness: `ai-usage-seams <operation>`, input as JSON on standard input, answer as JSON on standard output. What the
//! function refuses is an answer too, `{"failure": "…"}`. Failing to reach the function ends the program instead.
//!
//! It exists only with the `verification` feature, which no production build enables. No crate depends on it.
//!
//! An operation takes no writer lease, as in the reference: the harness runs it while nothing else writes.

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
use serde_json::{Value, json};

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
}

#[expect(
    clippy::print_stderr,
    reason = "the harness shows it when an operation cannot be reached"
)]
fn main() -> ExitCode {
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    if arguments != ["import-quota"] {
        eprintln!("usage: ai-usage-seams import-quota < input.json");
        return ExitCode::from(USAGE);
    }
    match import_quota() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ai-usage-seams: {error}");
            ExitCode::FAILURE
        }
    }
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

/// Imports readings with the keys that a replay is recognised by. No source takes such a key from outside.
fn import_quota() -> Result<(), SeamError> {
    let mut text = String::new();
    io::stdin().lock().read_to_string(&mut text)?;
    let input: ImportQuota = json_input::from_str(&text)?;
    let batch = QuotaBatch {
        items: input
            .items
            .into_iter()
            .map(|item| QuotaItem {
                observation: item.observation.into(),
                source_event_key: item.source_event_key,
            })
            .collect(),
        cursors: Vec::new(),
        imported_at: input.imported_at,
    };
    let clock = Clock::from_environment()?;
    let import = || -> Result<Value, StoreError> {
        let result = import_batch(&mut StoreWriter::open(&input.db_path, &clock)?, &batch)?;
        Ok(json!({ "coalesced": result.coalesced, "inserted": result.inserted, "unchanged": result.unchanged }))
    };
    let answer = import().unwrap_or_else(|error| json!({ "failure": format!("UsageStoreError: {error}") }));
    writeln!(io::stdout().lock(), "{answer}")?;
    Ok(())
}
