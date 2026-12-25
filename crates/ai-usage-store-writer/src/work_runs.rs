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

#[cfg(test)]
mod tests {
    use ai_usage_platform::clock::Clock;
    use tempfile::TempDir;

    use super::*;

    /// Two runs of one second, and one of a clock that was set back: the last one that was kept is told.
    #[test]
    fn the_last_run_takes_the_place_of_the_one_before_whatever_the_clock_says() {
        let directory = TempDir::new().unwrap();
        let clock = Clock::from_environment().unwrap();
        let mut writer = StoreWriter::open(&directory.path().join("usage-store.sqlite"), &clock).unwrap();
        let run = |ran_at: &str, observed: u64| WorkFactRun {
            machine_id: format!("machine-{observed}"),
            ran_at: Instant::parse(ran_at).unwrap(),
            observed,
            failed: 10 - observed,
            is_disabled: observed == 2,
            message: (observed != 2).then(|| format!("Found {observed}.")),
            outcome_code: (observed == 2).then_some("unauthenticated"),
        };
        let kept = |writer: &mut StoreWriter| {
            writer
                .transaction("read a run", |store| {
                    let row = store.query_row(
                        "SELECT machine_id, ran_at, observed, failed, disabled, message, outcome_code FROM work_fact_run_state",
                        [],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                (row.get::<_, u64>(2)?, row.get::<_, u64>(3)?, row.get::<_, bool>(4)?),
                                row.get::<_, Option<String>>(5)?,
                                row.get::<_, Option<String>>(6)?,
                            ))
                        },
                    )?;
                    Ok(row)
                })
                .unwrap()
        };
        record_run(&mut writer, "github.pull-requests", &run("2026-07-15T10:30:00.900Z", 1)).unwrap();
        record_run(&mut writer, "github.pull-requests", &run("2026-07-15T10:30:00.100Z", 2)).unwrap();
        let second = (
            "machine-2".to_owned(),
            "2026-07-15T10:30:00.000Z".to_owned(),
            (2, 8, true),
            None,
            Some("unauthenticated".to_owned()),
        );
        assert_eq!(kept(&mut writer), second);
        record_run(&mut writer, "github.pull-requests", &run("2026-07-15T10:02:00.123Z", 3)).unwrap();
        let of_the_past = (
            "machine-3".to_owned(),
            "2026-07-15T10:02:00.000Z".to_owned(),
            (3, 7, false),
            Some("Found 3.".to_owned()),
            None,
        );
        assert_eq!(kept(&mut writer), of_the_past);
    }
}
