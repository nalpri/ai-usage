//! The limits that the rollouts of Codex hold, on their way to the store: what the provider said while Sessions ran, also
//! when no engine was there to ask.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::machine::Machine;
use ai_usage_domain::quota::codex::PROVIDER;
use ai_usage_domain::quota::codex_rollout::{RolloutLimits, SOURCE_KEY};
use ai_usage_platform::time_zone;
use ai_usage_sources::codex_sessions::limits::{FoundLimits, LimitsPass};
use ai_usage_sources::codex_sessions::{Budget, CodexPlaces};
use ai_usage_sources::input::HistoryError;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{
    QuotaBatch, QuotaCursorUpdate, QuotaItem, QuotaSourceKey, import_batch, read_cursors,
};
use jiff::{SignedDuration, Timestamp};

use super::{Host, Run, RunFailure, blocking};
use crate::events;

const SOURCE: SourceId = SourceId::CodexUsageLimits;
/// How old a reading may be.
const OLDEST: SignedDuration = SignedDuration::from_hours(35 * 24);

/// What a pass over the rollouts did. It goes on where the one before stopped, and reads only a little.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Backfill {
    /// It left nothing in the store: something could not be read or stored. The next one begins where it began.
    pub(super) has_failed: bool,
    /// How far a file was read could not be told any more, so it is read again.
    pub(super) has_forgotten: bool,
    /// That a file was read on is something new too, also when it says nothing of the limits.
    pub(super) has_stored: bool,
    /// The histories that were left out, because there are too many files.
    pub(super) unlisted: usize,
}

impl Backfill {
    /// Fails only when the run is stopped.
    pub(super) async fn go_on(
        host: &Arc<Host>,
        run: &Run,
        machine: Machine,
        now: Timestamp,
    ) -> Result<Self, RunFailure> {
        let mut backfill = Self::default();
        match backfill.pass(host, run, machine, now).await {
            Ok(()) => {}
            Err(RunFailure::Failed(_)) => backfill.has_failed = true,
            Err(ended) => return Err(ended),
        }
        Ok(backfill)
    }

    async fn pass(&mut self, host: &Arc<Host>, run: &Run, machine: Machine, now: Timestamp) -> Result<(), RunFailure> {
        let key = QuotaSourceKey {
            provider_key: PROVIDER.key.to_owned(),
            machine_id: machine.id.clone(),
            source_key: SOURCE_KEY.to_owned(),
        };
        let limits = RolloutLimits::new(machine.id, Some(machine.label), now - OLDEST, time_zone::of_host())
            .ok_or_else(|| RunFailure::Failed(events::observation_refused()))?;
        let failed = |error: HistoryError| RunFailure::Failed(events::of_history(&error));

        let (places, cancellation) = (CodexPlaces::below(&host.home), run.cancellation.clone());
        let begin = move || LimitsPass::begin(&places, Budget::default(), limits, &cancellation);
        let begun = blocking(SOURCE, begin).await?;
        run.go_on()?;
        let mut pass = begun.map_err(failed)?;
        loop {
            let files = pass.next_files();
            if files.is_empty() {
                break;
            }
            let of_rollouts = key.clone();
            let ask = move |writer: &mut StoreWriter| read_cursors(writer, &of_rollouts, &files, now);
            let cursors = write_unless_stopped(host, run, ask).await?;
            self.has_forgotten |= cursors.has_forgotten;
            let cancellation = run.cancellation.clone();
            let read = move || pass.read(&cursors.known, &cancellation).map(|()| pass);
            let read = blocking(SOURCE, read).await?;
            run.go_on()?;
            pass = read.map_err(failed)?;
        }
        let found = pass.finish();
        let unlisted = found.unlisted;
        let has_places = !found.places.is_empty();
        let store = move |writer: &mut StoreWriter| {
            let imported = import_batch(writer, &batch_of(found, &key, now))?;
            Ok(has_places || imported.inserted + imported.coalesced > 0)
        };
        self.has_stored = write_unless_stopped(host, run, store).await?;
        self.unlisted = unlisted;
        Ok(())
    }

    /// What the operator is told, the worst last.
    pub(super) fn warnings(&self) -> impl Iterator<Item = String> {
        let Self { unlisted, .. } = self;
        let label = PROVIDER.label;
        let is_incomplete = (*unlisted > 0).then(|| {
            format!(
                "{label} backfill read only the most recently changed history files; {unlisted} older file(s) it would \
                 have read were past the file budget."
            )
        });
        let has_failed = self.has_failed.then(|| {
            format!("{label} backfill could not advance; live and previously stored history remain available.")
        });
        [is_incomplete, has_failed].into_iter().flatten()
    }
}

/// Does something in the store, unless the run was stopped by the time that the store has the time for it.
async fn write_unless_stopped<T: Send + 'static>(
    host: &Host,
    run: &Run,
    work: impl FnOnce(&mut StoreWriter) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, RunFailure> {
    let cancellation = run.cancellation.clone();
    let asked = move |writer: &mut StoreWriter| {
        if cancellation.is_cancelled() {
            return Ok(None);
        }
        work(writer).map(Some)
    };
    host.write(asked).await?.ok_or(RunFailure::Stopped)
}

/// The readings and how far the files were read, which the store takes together or not at all.
fn batch_of(found: FoundLimits, source: &QuotaSourceKey, now: Timestamp) -> QuotaBatch {
    let items = found.readings.into_iter().map(|reading| QuotaItem {
        observation: reading.observation,
        source_event_key: Some(reading.key),
    });
    let cursors = found.places.into_iter().map(|(cursor_key, cursor)| QuotaCursorUpdate {
        source: source.clone(),
        cursor_key,
        cursor,
    });
    QuotaBatch {
        items: items.collect(),
        cursors: cursors.collect(),
        imported_at: now,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::Duration;

    use ai_usage_sources::quota::LiveQuota;
    use tokio::time::timeout;
    use tokio_util::sync::CancellationToken;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};
    use crate::sources::usage_limits::UsageLimits;
    use crate::sources::{RunReport, Source as _};

    const NOW: &str = "2026-07-15T10:00:00Z";
    const ROLLOUT: &str = ".codex/sessions/2026/07/15/rollout-one.jsonl";
    const LIVE: &str = "The Codex CLI is unavailable, so stored quota history may be stale.";
    const FAILED: &str = "Codex backfill could not advance; live and previously stored history remain available.";
    const FORGOTTEN: &str = "Codex quota cursor could not be read and was reset.";

    fn reading(minute: u32) -> String {
        let window = r#"{"used_percent":10,"window_minutes":300,"resets_at":1784116800}"#;
        format!(
            r#"{{"timestamp":"2026-07-15T09:{minute:02}:00.000Z","payload":{{"rate_limits":{{"primary":{window}}}}}}}"#
        ) + "\n"
    }

    /// A machine whose client is gone, so that all there is to read are its histories.
    async fn machine_with(rollout: impl AsRef<[u8]>) -> Fixture {
        let machine = Fixture::new().await;
        fs::create_dir_all(machine.path(".codex/sessions/2026/07/15")).unwrap();
        fs::write(machine.path(ROLLOUT), rollout).unwrap();
        machine
    }

    async fn run_at(machine: &Fixture, now: &str) -> RunReport {
        let (run, _progress) = run_of(SOURCE);
        let source = Arc::new(UsageLimits::new(LiveQuota::Codex, machine.at(now)));
        source.run(run).await.unwrap()
    }

    fn told(report: &RunReport) -> Vec<&str> {
        let messages = report.warnings.iter().filter_map(|warning| warning.message.as_deref());
        messages.collect()
    }

    async fn count(machine: &Fixture, query: &'static str) -> i64 {
        let count = move |writer: &mut StoreWriter| {
            writer.transaction("count", |transaction| {
                Ok(transaction.query_row(query, [], |row| row.get(0))?)
            })
        };
        machine.host.store.write(count).await.unwrap()
    }

    /// The readings out of rollouts, and the rollouts with a place.
    async fn stored(machine: &Fixture) -> (i64, i64) {
        let of_rollouts = "SELECT count(*) FROM provider_quota_source_events WHERE source_key = 'codex-rollout'";
        let places = "SELECT count(*) FROM provider_quota_source_state
                      WHERE source_key = 'codex-rollout' AND cursor_json IS NOT NULL";
        (count(machine, of_rollouts).await, count(machine, places).await)
    }

    async fn change(machine: &Fixture, sql: &'static str) {
        let change = move |writer: &mut StoreWriter| {
            writer.transaction("change", |transaction| Ok(transaction.execute_batch(sql)?))
        };
        machine.host.store.write(change).await.unwrap();
    }

    #[tokio::test]
    async fn a_rollout_is_read_on_from_where_the_last_run_stopped() {
        let first = reading(1) + &reading(2);
        let machine = machine_with(&first).await;
        let report = run_at(&machine, NOW).await;
        assert_eq!(told(&report), [LIVE]);
        assert_eq!(
            (report.has_stored, report.has_changed, report.input_count),
            (true, false, 1)
        );
        assert_eq!(stored(&machine).await, (2, 1));
        let with_label = "SELECT count(*) FROM provider_quota_observations WHERE machine_label <> ''";
        assert_eq!(count(&machine, with_label).await, 1);
        let read_now = "SELECT count(*) FROM provider_quota_source_state
                        WHERE source_key = 'codex-rollout' AND updated_at = '2026-07-15T10:00:00.000Z'";
        assert_eq!(count(&machine, read_now).await, 1);

        assert!(!run_at(&machine, NOW).await.has_stored);

        // What was read is not looked at again: it would be another reading now.
        fs::write(machine.path(ROLLOUT), reading(3) + &reading(4) + &reading(5)).unwrap();
        assert!(run_at(&machine, NOW).await.has_stored);
        assert_eq!(stored(&machine).await, (3, 1));
    }

    /// The event of the run says that something changed, as the store does. No report depends on it.
    #[tokio::test]
    async fn a_rollout_without_a_reading_is_news_once() {
        let machine = machine_with("{\"type\":\"session_meta\",\"payload\":{}}\n").await;
        let report = run_at(&machine, NOW).await;
        assert_eq!((report.has_stored, report.has_changed), (true, false));
        assert_eq!(stored(&machine).await, (0, 1));
        assert!(!run_at(&machine, NOW).await.has_stored);
    }

    #[tokio::test]
    async fn a_run_goes_on_past_the_rollouts_that_it_knows() {
        let machine = machine_with(reading(0)).await;
        for minute in 1..25 {
            let rollout = format!(".codex/sessions/2026/07/15/rollout-{minute}.jsonl");
            fs::write(machine.path(rollout), reading(minute)).unwrap();
        }
        for count in [20, 25] {
            run_at(&machine, NOW).await;
            assert_eq!(stored(&machine).await, (count, count));
        }

        // The place of the first one is asked for before that of the last one.
        change(
            &machine,
            "UPDATE provider_quota_source_state SET cursor_json = '{' WHERE cursor_key LIKE '%/rollout-1.jsonl'",
        )
        .await;
        assert_eq!(told(&run_at(&machine, NOW).await), [LIVE, FORGOTTEN]);
    }

    #[tokio::test]
    async fn a_place_that_nobody_can_read_is_told_once_and_the_rollout_read_again() {
        let machine = machine_with(reading(1)).await;
        run_at(&machine, NOW).await;
        change(&machine, "UPDATE provider_quota_source_state SET cursor_json = '{'").await;
        // The place of the live reading is one of them, though nothing is read from it.
        let report = run_at(&machine, NOW).await;
        assert_eq!(told(&report), [LIVE, FORGOTTEN]);
        assert_eq!(stored(&machine).await, (1, 1));
        assert_eq!(told(&run_at(&machine, NOW).await), [LIVE]);

        for damage in [
            "UPDATE provider_quota_source_state SET cursor_json = '{' WHERE source_key = 'codex-app-server'",
            "UPDATE provider_quota_source_state SET cursor_json = '{' WHERE source_key = 'codex-rollout'",
        ] {
            change(&machine, damage).await;
            assert_eq!(told(&run_at(&machine, NOW).await), [LIVE, FORGOTTEN], "{damage}");
        }
    }

    #[tokio::test]
    async fn a_rollout_that_cannot_be_read_leaves_the_store_as_it_was() {
        let machine = machine_with(reading(1)).await;
        run_at(&machine, NOW).await;
        let mut damaged = (reading(1) + &reading(2)).into_bytes();
        damaged.extend(b"\xff\n");
        fs::write(machine.path(ROLLOUT), damaged).unwrap();
        fs::write(machine.path(".codex/sessions/2026/07/15/rollout-two.jsonl"), reading(3)).unwrap();
        let report = run_at(&machine, NOW).await;
        assert_eq!(told(&report), [LIVE, FAILED]);
        // There is still something to show.
        assert_eq!((report.has_stored, report.input_count), (false, 1));
        assert_eq!(stored(&machine).await, (1, 1));

        fs::write(machine.path(ROLLOUT), reading(1) + &reading(2)).unwrap();
        assert_eq!(told(&run_at(&machine, NOW).await), [LIVE]);
        assert_eq!(stored(&machine).await, (3, 2));
    }

    #[tokio::test]
    async fn a_store_that_refuses_the_readings_keeps_no_place_either() {
        let machine = machine_with(reading(1)).await;
        change(
            &machine,
            "CREATE TRIGGER refuse BEFORE INSERT ON provider_quota_source_state WHEN NEW.source_key = 'codex-rollout'
             BEGIN SELECT RAISE(ABORT, 'refused'); END",
        )
        .await;
        assert_eq!(told(&run_at(&machine, NOW).await), [LIVE, FAILED]);
        assert_eq!(stored(&machine).await, (0, 0));
        change(&machine, "DROP TRIGGER refuse").await;
        assert_eq!(told(&run_at(&machine, NOW).await), [LIVE]);
        assert_eq!(stored(&machine).await, (1, 1));
    }

    /// The clock tells when the provider can be asked, and not what is in a file.
    #[tokio::test]
    async fn the_rollouts_are_read_while_the_provider_is_not_asked() {
        let machine = machine_with(reading(1)).await;
        run_at(&machine, NOW).await;
        change(
            &machine,
            "UPDATE provider_quota_source_state SET last_success_at = '2026-07-15T10:00:00.000Z'
             WHERE source_key = 'codex-app-server'",
        )
        .await;
        fs::write(machine.path(ROLLOUT), reading(1) + &reading(2)).unwrap();
        let report = run_at(&machine, "2026-07-15T09:30:00Z").await;
        assert_eq!(told(&report), [""; 0]);
        assert!(report.has_stored && !report.has_to_back_off);
        assert_eq!(stored(&machine).await, (2, 1));

        // The provider is not to be asked any later because of a file.
        fs::write(machine.path(ROLLOUT), b"\xff\n".repeat(200)).unwrap();
        let report = run_at(&machine, "2026-07-15T09:31:00Z").await;
        assert_eq!(told(&report), [FAILED]);
        assert!(!report.has_to_back_off);
    }

    #[tokio::test]
    async fn a_reading_older_than_35_days_is_left_out() {
        let machine = machine_with(reading(1) + &reading(2)).await;
        run_at(&machine, "2026-08-19T09:02:00Z").await;
        assert_eq!(stored(&machine).await, (1, 1));
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_stores_nothing() {
        let machine = machine_with(reading(1)).await;
        let (mut run, _progress) = run_of(SOURCE);
        run.cancellation = CancellationToken::new();
        run.cancellation.cancel();
        let own = machine.host.machine.current();
        let ended = Backfill::go_on(&machine.host, &run, own, NOW.parse().unwrap()).await;
        assert!(matches!(ended, Err(RunFailure::Stopped)));
        assert_eq!(stored(&machine).await, (0, 0));
    }

    /// Others may have the store for long.
    #[tokio::test]
    async fn a_run_that_is_stopped_while_it_waits_for_the_store_changes_nothing_there() {
        /// What the run has not done yet when it is stopped.
        #[derive(Clone, Copy, Debug, PartialEq)]
        enum Before {
            Places,
            Rollouts,
            Readings,
        }

        let patience = Duration::from_millis(200);
        let machine = machine_with(reading(1)).await;
        run_at(&machine, NOW).await;
        // A place that nobody can read is cleared when it is looked up.
        let damage = "UPDATE provider_quota_source_state SET cursor_json = '{' WHERE source_key = 'codex-rollout'";
        change(&machine, damage).await;
        fs::write(machine.path(ROLLOUT), reading(1) + &reading(2)).unwrap();
        for (stopped, places) in [(Before::Places, 1), (Before::Rollouts, 0), (Before::Readings, 0)] {
            let (run, _progress) = run_of(SOURCE);
            let own = machine.host.machine.current();
            let mut running = Box::pin(Backfill::go_on(&machine.host, &run, own, NOW.parse().unwrap()));
            let mut turn = machine.turn().await;
            // The rollouts are listed meanwhile.
            timeout(patience, &mut running).await.unwrap_err();
            if stopped != Before::Places {
                let next = machine.turn().await;
                turn.end().await;
                turn = next;
                turn.begin().await;
            }
            if stopped == Before::Readings {
                timeout(patience, &mut running).await.unwrap_err();
            }
            run.cancellation.cancel();
            turn.end().await;
            assert!(matches!(running.await, Err(RunFailure::Stopped)), "{stopped:?}");
            assert_eq!(stored(&machine).await, (1, places), "{stopped:?}");
        }
    }

    #[test]
    fn what_was_not_listed_is_told_before_what_failed() {
        let backfill = Backfill {
            has_failed: true,
            has_forgotten: true,
            has_stored: false,
            unlisted: 3,
        };
        let unlisted = "Codex backfill read only the most recently changed history files; 3 older file(s) it would have \
                        read were past the file budget.";
        assert_eq!(backfill.warnings().collect::<Vec<_>>(), [unlisted, FAILED]);
    }
}
