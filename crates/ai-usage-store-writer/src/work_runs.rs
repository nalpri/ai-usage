//! How the last run of a source of the Work view did, for the page that shows what the source found.

use ai_usage_domain::instant::Instant;
use ai_usage_store::StoreError;
use rusqlite::params;

use crate::StoreWriter;

const RECORD: &str = "recordWorkFactRun";

/// A run that ended.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkFactRun {
    pub machine_id: String,
    pub ran_at: Instant,
    /// The things of which it found out what it asked, and those of which it could not.
    pub observed: u64,
    pub failed: u64,
    /// What a person has to know of it.
    pub message: Option<String>,
}

/// Keeps it in place of the one before. Its date has whole seconds: the TypeScript store reads the text of a `Date`, which
/// has no parts of one.
pub fn record_run(writer: &mut StoreWriter, source_id: &str, run: &WorkFactRun) -> Result<(), StoreError> {
    writer.transaction(RECORD, |store| {
        store.execute(
            "INSERT INTO work_fact_run_state (
               source_id, machine_id, ran_at, observed, failed, disabled, message, outcome_code
             ) VALUES (?, ?, ?, ?, ?, 0, ?, NULL)
             ON CONFLICT(source_id) DO UPDATE SET
               machine_id = excluded.machine_id,
               ran_at = excluded.ran_at,
               observed = excluded.observed,
               failed = excluded.failed,
               disabled = excluded.disabled,
               message = excluded.message,
               outcome_code = excluded.outcome_code",
            params![
                source_id,
                run.machine_id,
                run.ran_at.whole_second().to_string(),
                run.observed,
                run.failed,
                run.message
            ],
        )?;
        Ok(())
    })
}
