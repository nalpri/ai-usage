//! How the last run of a source of the Work view did, for the page that shows what the source found.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::cut;
use ai_usage_store::StoreError;
use rusqlite::params;

use crate::StoreWriter;

const RECORD: &str = "recordWorkFactRun";
/// UTF-16 units of a message.
const MAX_MESSAGE: usize = 512;

/// A run that ended.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkFactRun {
    pub machine_id: String,
    pub ran_at: Instant,
    /// The things of which it found out what it asked, and those of which it could not.
    pub observed: u64,
    pub failed: u64,
    /// Whether the configuration says not to ask.
    pub is_disabled: bool,
    /// What a person has to know of it.
    pub message: Option<String>,
    /// Why it found out less, in a word that the application knows.
    pub outcome_code: Option<&'static str>,
}

/// Keeps it in place of the one before. Its date has whole seconds: the TypeScript store reads the text of a `Date`, which
/// has no parts of one.
pub fn record_run(writer: &mut StoreWriter, source_id: &str, run: &WorkFactRun) -> Result<(), StoreError> {
    writer.transaction(RECORD, |store| {
        store.execute(
            "INSERT INTO work_fact_run_state (
               source_id, machine_id, ran_at, observed, failed, disabled, message, outcome_code
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
                run.is_disabled,
                run.message.as_deref().map(|message| cut(message, MAX_MESSAGE)),
                run.outcome_code
            ],
        )?;
        Ok(())
    })
}
