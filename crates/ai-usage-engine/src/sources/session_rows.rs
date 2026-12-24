//! What a source of Sessions stores of a collection.
//!
//! Each batch is one transaction. A run that stops between two of them leaves what is stored, and the next one collects
//! everything again: a row that did not change is not written again.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_sources::warning::CollectionWarning;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_batch;
use ai_usage_store_writer::rows::retire::retire_sessions;
use jiff::Timestamp;

use super::{Host, Run, RunReport, RunResult, warnings};

/// Sessions that a collector gives a row to and wants to retire at once.
pub(super) const EMITTED_AND_RETIRED: &str = "rowRetirement.emittedAndRetired";
/// Sessions to retire whose row breaks a rule of the store.
pub(super) const NOT_RETIRED: &str = "rowRetirement.storeRefused";

/// Whether a source stored something that no publication was asked for yet. A run that fails after some of its batches
/// asks for none, so the next one that ends well does.
#[derive(Clone, Default)]
pub(super) struct Unpublished(Arc<AtomicBool>);

impl Unpublished {
    fn note(&self, is_changed: bool) {
        self.0.fetch_or(is_changed, Ordering::Relaxed);
    }

    fn take(&self) -> bool {
        self.0.swap(false, Ordering::Relaxed)
    }
}

/// What a collector read.
pub(super) struct Collected<Batches> {
    /// Each made when it is asked for, on the thread of the store.
    pub(super) batches: Batches,
    /// In all batches.
    pub(super) row_count: usize,
    pub(super) harness_key: &'static str,
    pub(super) retired_session_ids: Vec<String>,
    /// The worst ones first.
    pub(super) warnings: Vec<CollectionWarning>,
}

/// What is left to store.
struct Rest<Batches> {
    batches: Batches,
    to_retire: BTreeSet<String>,
    emitted_and_retired: u64,
}

impl<Batches: Iterator<Item = Vec<UsageRow>>> Rest<Batches> {
    /// How many rows the next batch had, or `None` after the last one.
    fn store_next(
        &mut self,
        writer: &mut StoreWriter,
        (host, unpublished): (&Host, &Unpublished),
        now: Timestamp,
    ) -> Result<Option<usize>, StoreError> {
        let Some(rows) = self.batches.next() else {
            return Ok(None);
        };
        for id in rows.iter().filter_map(|row| row.source.source_session_id.as_ref()) {
            // It was seen as work, so it stays.
            self.emitted_and_retired += u64::from(self.to_retire.remove(id));
        }
        let count = rows.len();
        let import = import_batch(writer, &host.machine.of_rows(), rows, now)?;
        unpublished.note(import.inserted > 0 || import.updated > 0 || import.is_fleet_changed);
        Ok(Some(count))
    }
}

impl<Batches: Iterator<Item = Vec<UsageRow>> + Send + 'static> Collected<Batches> {
    /// Stores the rows, then retires what the collector takes back.
    pub(super) async fn store(
        self,
        source: SourceId,
        host: &Arc<Host>,
        run: &Run,
        unpublished: &Unpublished,
    ) -> RunResult {
        let definition = source.definition();
        let row_count = count(self.row_count);
        let tell = |completed: u64, message: Option<String>| {
            run.progress.tell(Progress {
                completed: Some(completed),
                message,
                phase: ProgressPhase::Importing,
                total: Some(row_count),
            });
        };
        let now = host.clock.now();
        let mut rest = Rest {
            batches: self.batches,
            to_retire: self.retired_session_ids.into_iter().collect(),
            emitted_and_retired: 0,
        };
        let mut stored = 0;
        loop {
            tell(stored, None);
            run.go_on()?;
            let (sharing, noting) = (Arc::clone(host), unpublished.clone());
            let next = move |writer: &mut StoreWriter| {
                let batch = rest.store_next(writer, (&sharing, &noting), now)?;
                Ok((rest, batch))
            };
            let batch;
            (rest, batch) = host.write(source, next).await?;
            let Some(batch) = batch else {
                break;
            };
            stored += count(batch);
        }
        run.go_on()?;
        let to_retire: Vec<String> = rest.to_retire.into_iter().collect();
        let (sharing, noting) = (Arc::clone(host), unpublished.clone());
        let retire = move |writer: &mut StoreWriter| {
            let machine = sharing.machine.of_rows();
            let retired = retire_sessions(writer, &machine, self.harness_key, &to_retire, sharing.clock.now())?;
            noting.note(retired.retired > 0);
            Ok(retired)
        };
        let retired = host.write(source, retire).await?;
        if retired.retired > 0 {
            let sessions = if retired.retired == 1 { "session" } else { "sessions" };
            let message = format!(
                "Retired {} {sessions} the collector no longer counts as {}.",
                retired.retired, definition.label
            );
            tell(stored, Some(message));
        }
        let refused = |operation, sessions: u64| {
            (sessions > 0).then(|| CollectionWarning {
                operation,
                rejected_records: Some(sessions),
                ..CollectionWarning::default()
            })
        };
        // Before those of the collector, which may be as many as a source has room for.
        let own = [
            refused(EMITTED_AND_RETIRED, rest.emitted_and_retired),
            refused(NOT_RETIRED, count(retired.skipped)),
        ];
        let warnings = own.into_iter().flatten().chain(self.warnings);
        let warnings = warnings::told(definition.label, warnings, host.clock.now());
        // Nobody listens to a run that was stopped, so what it changed has to be told by another one.
        run.go_on()?;
        Ok(RunReport {
            input_count: row_count,
            output_count: row_count,
            warnings,
            has_changed: unpublished.take(),
            has_to_back_off: false,
        })
    }
}

fn count(length: usize) -> u64 {
    u64::try_from(length).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use ai_usage_config::files::ConfigFiles;
    use ai_usage_platform::clock::Clock;
    use ai_usage_platform::process::environment::Environment;
    use ai_usage_sources::quota::QuotaHost;
    use serde_json::json;
    use tempfile::TempDir;
    use tokio::sync::mpsc;
    use tokio_util::sync::CancellationToken;

    use super::*;
    use crate::own_machine::OwnMachine;
    use crate::sources::{ProgressReport, RunFailure};
    use crate::store::Store;

    const SOURCE: SourceId = SourceId::CodexSessions;

    struct Fixture {
        host: Arc<Host>,
        place: TempDir,
        unpublished: Unpublished,
    }

    impl Fixture {
        async fn new() -> Self {
            let place = tempfile::tempdir().unwrap();
            let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
            let store = Store::open(place.path().join("store/usage.sqlite"), clock);
            let files = ConfigFiles::new(&place.path().join("home"), place.path());
            let host = Host {
                clock,
                home: place.path().join("home"),
                machine: OwnMachine::new(files.ensure_machine(&clock).unwrap()),
                quota: QuotaHost {
                    environment: Environment::default(),
                    empty_directory: place.path().to_owned(),
                },
                store: store.await.unwrap(),
            };
            Self {
                host: Arc::new(host),
                place,
                unpublished: Unpublished::default(),
            }
        }

        async fn store<Batches>(&self, batches: Batches, retired: &[&str], run: &Run) -> RunResult
        where
            Batches: Iterator<Item = Vec<UsageRow>> + Send + 'static,
        {
            let collected = Collected {
                batches,
                row_count: 2,
                harness_key: "codex",
                retired_session_ids: retired.iter().copied().map(str::to_owned).collect(),
                warnings: Vec::new(),
            };
            collected.store(SOURCE, &self.host, run, &self.unpublished).await
        }

        /// The Sessions that count.
        fn active(&self) -> Vec<String> {
            let store = rusqlite::Connection::open(self.place.path().join("store/usage.sqlite")).unwrap();
            let query = "SELECT source_session_id FROM usage_rows WHERE status = 'active' ORDER BY 1";
            let mut statement = store.prepare(query).unwrap();
            let rows = statement.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }
    }

    fn run() -> (Run, mpsc::Receiver<(SourceId, Progress)>) {
        let (told, progress) = mpsc::channel(16);
        let run = Run {
            cancellation: CancellationToken::new(),
            follows_a_stop: false,
            progress: ProgressReport { source: SOURCE, told },
        };
        (run, progress)
    }

    fn row(id: &str) -> UsageRow {
        serde_json::from_value(json!({
            "calls": 1, "costActual": null, "costApprox": 0.5, "costKnown": true, "date": "2026-06-01T09:00:00.000Z",
            "durationMs": 60_000, "endDate": "2026-06-01T09:01:00.000Z", "harness": "Codex", "linesAdded": null,
            "linesDeleted": null, "model": "gpt-5", "name": "Synthetic", "project": "ai-usage", "provider": "OpenAI",
            "source": { "harnessKey": "codex", "sourceSessionId": id }, "tokCr": 0, "tokCw": 0, "tokIn": 100,
            "tokOut": 10, "tools": 0, "turns": 1,
        }))
        .unwrap()
    }

    fn batches(ids: [&str; 2]) -> impl Iterator<Item = Vec<UsageRow>> + Send + 'static {
        ids.map(|id| vec![row(id)]).into_iter()
    }

    #[tokio::test]
    async fn a_session_is_retired_unless_it_was_collected_too() {
        let fixture = Fixture::new().await;
        let (first, _progress) = run();
        let report = fixture
            .store(batches(["one", "two"]), &["two", "unknown"], &first)
            .await
            .unwrap();
        assert_eq!(fixture.active(), ["one", "two"]);
        assert_eq!((report.input_count, report.output_count), (2, 2));
        let [warning] = report.warnings.as_slice() else {
            panic!("{report:?}");
        };
        assert_eq!(warning.code, EMITTED_AND_RETIRED);

        let (second, mut progress) = run();
        let report = fixture.store(batches(["one", "one"]), &["two"], &second).await.unwrap();
        assert_eq!(fixture.active(), ["one"]);
        assert_eq!((report.has_changed, report.warnings), (true, Vec::new()));
        let mut told = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            assert_eq!((progress.phase, progress.total), (ProgressPhase::Importing, Some(2)));
            told.push((progress.completed.unwrap(), progress.message));
        }
        let retired = "Retired 1 session the collector no longer counts as Codex sessions.".to_owned();
        assert_eq!(told, [(0, None), (1, None), (2, None), (2, Some(retired))]);
    }

    #[tokio::test]
    async fn what_a_stopped_run_stored_is_published_by_the_next_one() {
        let fixture = Fixture::new().await;
        let (stopped, _progress) = run();
        let cancellation = stopped.cancellation.clone();
        // The engine is told to stop while the first batch is stored.
        let stopping = batches(["one", "two"]).inspect(move |_| cancellation.cancel());
        let result = fixture.store(stopping, &["three"], &stopped).await;
        assert_eq!(result, Err(RunFailure::Stopped));
        assert_eq!(fixture.active(), ["one"]);

        for has_changed in [true, false] {
            let (next, _progress) = run();
            let report = fixture.store(batches(["one", "one"]), &[], &next).await.unwrap();
            assert_eq!(report.has_changed, has_changed);
        }
    }

    #[tokio::test]
    async fn a_store_that_refuses_a_batch_fails_the_run() {
        let fixture = Fixture::new().await;
        let store = rusqlite::Connection::open(fixture.place.path().join("store/usage.sqlite")).unwrap();
        let refuse = "CREATE TRIGGER refused BEFORE INSERT ON usage_rows WHEN NEW.source_session_id = 'two'
                      BEGIN SELECT RAISE(ABORT, 'refused'); END";
        store.execute_batch(refuse).unwrap();
        let (failing, _progress) = run();
        let result = fixture.store(batches(["one", "two"]), &["one"], &failing).await;
        assert_eq!(result, Err(RunFailure::Failed));
        assert_eq!(fixture.active(), ["one"]);
    }
}
