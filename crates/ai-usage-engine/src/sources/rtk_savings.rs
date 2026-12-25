//! What the RTK tool saved in the Sessions of this machine. It adds to the rows that the sources of Sessions stored, so
//! those are read first, and then the history of RTK.

use std::collections::HashMap;
use std::ops::ControlFlow;
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::usage_row::RtkSavings;
use ai_usage_sources::rtk_savings::{Window, collect};
use ai_usage_store::usage_row::UsageRow;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::local::{list_local_rows, read_local_rows};
use ai_usage_store_writer::rows::savings::store_savings;
use futures_util::future::BoxFuture;

use super::session_rows::{Changes, Unpublished, count};
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source, blocking, warnings};

const SOURCE: SourceId = SourceId::RtkSavings;
/// How many rows the store reads at once, before it serves somebody else.
const ROWS_IN_A_BATCH: usize = 500;

pub(super) struct RtkSource {
    host: Arc<Host>,
    /// The rows as the last run read them, by their key. Reading one takes far longer than finding that it is the same.
    known: Mutex<HashMap<String, KnownRow>>,
    unpublished: Unpublished,
}

struct KnownRow {
    content_hash: String,
    /// `None` for a row that breaks a rule. The inner `None` is a Session of which no place or time is known.
    window: Option<Option<Window>>,
}

/// The rows that may have savings, each with its window at the same place.
#[derive(Default)]
struct Rows {
    row_keys: Vec<String>,
    windows: Vec<Option<Window>>,
}

fn window_of(row: &UsageRow) -> Option<Window> {
    Window::of(row.source_path()?, row.date(), row.end_date())
}

impl RtkSource {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            host,
            known: Mutex::default(),
            unpublished: Unpublished::default(),
        }
    }

    fn is_there(&self) -> bool {
        self.host.has_any([|paths| paths.rtk_history])
    }

    /// Reads the rows that changed since the last run, and lists all.
    async fn rows(&self, run: &Run) -> Result<Rows, RunFailure> {
        let machine = self.host.machine.of_rows().id;
        let id = machine.clone();
        let list = move |writer: &mut StoreWriter| list_local_rows(writer, &id);
        let listed = self.host.write(list).await?;
        let mut known = std::mem::take(&mut *self.known.lock().unwrap_or_else(PoisonError::into_inner));
        let is_known = |row_key: &str, content_hash: &str| {
            let known = known.get(row_key).map(|row| &row.content_hash);
            known.is_some_and(|known| !known.is_empty() && known == content_hash)
        };
        let changed: Vec<String> = listed
            .iter()
            .filter(|row| !is_known(&row.row_key, &row.content_hash))
            .map(|row| row.row_key.clone())
            .collect();
        let mut changed_rows = HashMap::with_capacity(changed.len());
        for batch in changed.chunks(ROWS_IN_A_BATCH) {
            run.go_on()?;
            let (id, batch) = (machine.clone(), batch.to_vec());
            let read = move |writer: &mut StoreWriter| read_local_rows(writer, &id, &batch, window_of);
            for (version, window) in self.host.write(read).await? {
                let content_hash = version.content_hash;
                changed_rows.insert(version.row_key, KnownRow { content_hash, window });
            }
        }
        let mut rows = Rows::default();
        let mut next = HashMap::with_capacity(listed.len());
        for version in listed {
            // A row that stopped to count since it was listed is in neither.
            let row = changed_rows.remove(&version.row_key).or_else(|| {
                let row = known.remove(&version.row_key)?;
                (row.content_hash == version.content_hash).then_some(row)
            });
            let Some(row) = row else {
                continue;
            };
            if let Some(window) = &row.window {
                rows.row_keys.push(version.row_key.clone());
                rows.windows.push(window.clone());
            }
            next.insert(version.row_key, row);
        }
        *self.known.lock().unwrap_or_else(PoisonError::into_inner) = next;
        Ok(rows)
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let tell = |phase, progress: Option<(u64, u64)>| {
            run.progress.tell(Progress {
                completed: progress.map(|(completed, _)| completed),
                message: None,
                phase,
                total: progress.map(|(_, total)| total),
            });
        };
        tell(ProgressPhase::Reading, None);
        let source = Arc::clone(&self);
        if !blocking(SOURCE, move || source.is_there()).await? {
            return Err(RunFailure::InputGone);
        }
        let Rows { row_keys, windows } = self.rows(&run).await?;
        let total = count(row_keys.len());
        tell(ProgressPhase::Normalizing, Some((total, total)));
        let databases = HarnessPaths::candidates(&self.host.home, |paths| paths.rtk_history);
        let cancellation = run.cancellation.clone();
        let collection = blocking(SOURCE, move || collect(&databases, &windows, &cancellation)).await?;
        run.go_on()?;
        tell(ProgressPhase::Importing, Some((0, total)));
        let savings: Vec<(String, RtkSavings)> = collection
            .savings
            .into_iter()
            .filter_map(|(place, savings)| Some((row_keys.get(place)?.clone(), savings)))
            .collect();
        let output_count = count(savings.len());
        let (cancellation, noting) = (run.cancellation.clone(), self.unpublished.clone());
        let now = self.host.clock.now();
        let store = move |writer: &mut StoreWriter| {
            let go_on = || {
                if cancellation.is_cancelled() {
                    return ControlFlow::Break(RunFailure::Stopped);
                }
                ControlFlow::Continue(())
            };
            let stored = store_savings(writer, &savings, now, go_on)?;
            if let ControlFlow::Continue(import) = stored {
                noting.note(Changes {
                    has_other_facts: import.is_report_changed,
                    has_other_machine: false,
                });
            }
            Ok(stored)
        };
        if let ControlFlow::Break(stopped) = self.host.write(store).await? {
            return Err(stopped);
        }
        let label = SOURCE.definition().label;
        let warnings = warnings::told(label, collection.warning, self.host.clock.now());
        // Nobody listens to a run that was stopped, so what it changed has to be told by another one.
        run.go_on()?;
        let Changes {
            has_other_facts: has_changed,
            has_other_machine: _,
        } = self.unpublished.take();
        Ok(RunReport {
            input_count: total,
            output_count,
            warnings,
            has_changed,
            has_stored: has_changed,
            ..RunReport::default()
        })
    }
}

impl Source for RtkSource {
    fn id(&self) -> SourceId {
        SOURCE
    }

    /// The one of the sources whose rows it adds to: none changes them meanwhile.
    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.is_there())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use ai_usage_store_writer::rows::import::import_batch;
    use rusqlite::Connection;
    use serde_json::json;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};

    /// A machine with Sessions in the store, and a history of RTK that holds no command.
    struct Worked {
        machine: Fixture,
        source: Arc<RtkSource>,
    }

    impl Worked {
        async fn new(sessions: &[String]) -> Self {
            let machine = Fixture::new().await;
            fs::create_dir_all(machine.path(".local/share/rtk")).unwrap();
            let source = Arc::new(RtkSource::new(Arc::clone(&machine.host)));
            let worked = Self { machine, source };
            worked.rtk(
                "CREATE TABLE commands (timestamp TEXT NOT NULL, project_path TEXT, input_tokens INTEGER NOT NULL,
                                        output_tokens INTEGER NOT NULL, saved_tokens INTEGER NOT NULL)",
            );
            worked.store(sessions, 10).await;
            worked
        }

        /// Each Session has a directory of its name.
        async fn store(&self, sessions: &[String], hour: u8) {
            let row = |id: &String| {
                serde_json::from_value(json!({
                    "calls": 1, "costActual": null, "costApprox": 0.5, "costKnown": true,
                    "date": format!("2026-06-01T{hour}:00:00.000Z"), "durationMs": 60_000,
                    "endDate": format!("2026-06-01T{hour}:30:00.000Z"), "harness": "Codex", "linesAdded": null,
                    "linesDeleted": null, "model": "gpt-5", "name": "Synthetic", "project": "ai-usage",
                    "provider": "OpenAI", "source": {
                        "harnessKey": "codex", "sourcePath": format!("/work/{id}"), "sourceSessionId": id,
                    }, "tokCr": 0, "tokCw": 0, "tokIn": 100, "tokOut": 10, "tools": 0, "turns": 1,
                }))
                .unwrap()
            };
            let host = &self.machine.host;
            let (rows, machine, now) = (
                sessions.iter().map(row).collect(),
                host.machine.of_rows(),
                host.clock.now(),
            );
            let import = move |writer: &mut StoreWriter| import_batch(writer, &machine, rows, now);
            host.store.write(import).await.unwrap();
        }

        fn rtk(&self, script: &str) {
            let history = Connection::open(self.machine.path(".local/share/rtk/history.db")).unwrap();
            history.execute_batch(script).unwrap();
        }

        fn command(&self, directory: &str, time: &str, saved: u64) {
            self.rtk(&format!(
                "INSERT INTO commands VALUES ('2026-06-01T{time}:00.123456789+00:00', '{directory}', 90, 20, {saved})"
            ));
        }

        fn store_directly(&self) -> Connection {
            Connection::open(self.machine.path("store/usage.sqlite")).unwrap()
        }

        /// The Sessions that saved something, and how much.
        fn saved(&self) -> Vec<(String, u64)> {
            let store = self.store_directly();
            let query = "SELECT source_session_id, payload_json ->> '$.rtkSavedTokens'
                         FROM usage_row_enrichments JOIN usage_rows USING (row_key) ORDER BY 1";
            let mut statement = store.prepare(query).unwrap();
            let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }

        async fn run(&self) -> RunResult {
            let (run, _progress) = run_of(SOURCE);
            Arc::clone(&self.source).run(run).await
        }

        /// How many rows and savings a run that succeeds counts, and whether it asks for a publication.
        async fn counts(&self) -> (u64, u64, bool) {
            let report = self.run().await.unwrap();
            assert_eq!(report.warnings, []);
            (report.input_count, report.output_count, report.has_changed)
        }
    }

    fn sessions(names: &[&str]) -> Vec<String> {
        names.iter().copied().map(str::to_owned).collect()
    }

    fn saved(session: &str, tokens: u64) -> (String, u64) {
        (session.to_owned(), tokens)
    }

    #[tokio::test]
    async fn a_machine_without_rtk_has_nothing_to_collect() {
        let machine = Fixture::new().await;
        let source = Arc::new(RtkSource::new(Arc::clone(&machine.host)));
        assert!(!source.detect().is_detected());
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(source.run(run).await, Err(RunFailure::InputGone));
    }

    #[tokio::test]
    async fn savings_go_to_the_sessions_as_they_are_now() {
        let worked = Worked::new(&sessions(&["one", "two", "three"])).await;
        assert!(worked.source.detect().is_detected());
        assert_eq!(worked.counts().await, (3, 0, false));
        worked.command("/work/one/src", "10:15", 70);
        worked.command("/work/one", "10:20", 7);
        worked.command("/work/two", "12:15", 5);
        let (run, mut progress) = run_of(SOURCE);
        let report = Arc::clone(&worked.source).run(run).await.unwrap();
        assert_eq!(
            (report.input_count, report.output_count, report.has_changed),
            (3, 1, true)
        );
        assert_eq!(worked.saved(), [saved("one", 77)]);
        let mut told = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            told.push((progress.phase, progress.completed, progress.total));
        }
        let expected = [
            (ProgressPhase::Reading, None, None),
            (ProgressPhase::Normalizing, Some(3), Some(3)),
            (ProgressPhase::Importing, Some(0), Some(3)),
        ];
        assert_eq!(told, expected);
        assert_eq!(worked.counts().await, (3, 1, false));

        // This Session went on at noon, so the command there is its own.
        worked.store(&sessions(&["two"]), 12).await;
        assert_eq!(worked.counts().await, (3, 2, true));
        assert_eq!(worked.saved(), [saved("one", 77), saved("two", 5)]);

        // A row that breaks a rule has no savings and is not counted. One that is known is not read again.
        let damage = "UPDATE usage_rows SET row_json = '{}';
                      UPDATE usage_rows SET content_hash = 'another' WHERE source_session_id = 'three'";
        worked.store_directly().execute_batch(damage).unwrap();
        assert_eq!(worked.counts().await, (2, 2, false));
        let source = Arc::new(RtkSource::new(Arc::clone(&worked.machine.host)));
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(source.run(run).await.unwrap().input_count, 0);
    }

    #[tokio::test]
    async fn a_history_that_cannot_be_read_leaves_what_is_stored() {
        let worked = Worked::new(&sessions(&["one"])).await;
        worked.command("/work/one", "10:15", 70);
        worked.command("/work/one", "10:16", 0);
        assert_eq!(worked.counts().await, (1, 1, true));
        let told = |report: &RunReport| {
            let warnings = report.warnings.iter();
            let told: Vec<_> = warnings
                .map(|warning| (warning.code.clone(), warning.message.clone().unwrap()))
                .collect();
            (report.output_count, report.has_changed, told)
        };
        let expected = |output, code: &str| {
            let message = "RTK savings completed with an incomplete or rejected local record.";
            (output, false, vec![(code.to_owned(), message.to_owned())])
        };
        worked.rtk("INSERT INTO commands VALUES ('2026-06-01T10:15:00Z', '/work/one', -1, 0, 5)");
        assert_eq!(told(&worked.run().await.unwrap()), expected(1, "metricValidation"));
        worked.rtk("DROP TABLE commands");
        assert_eq!(told(&worked.run().await.unwrap()), expected(0, "sqlite.all"));
        fs::write(worked.machine.path(".local/share/rtk/history.db"), "x".repeat(4096)).unwrap();
        assert_eq!(told(&worked.run().await.unwrap()), expected(0, "openDatabase"));
        assert_eq!(worked.saved(), [saved("one", 70)]);
    }

    /// More rows than are read at once.
    #[tokio::test]
    async fn the_savings_are_stored_together_or_not_at_all() {
        let many: Vec<String> = (0..=ROWS_IN_A_BATCH).map(|number| format!("{number:04}")).collect();
        let worked = Worked::new(&many).await;
        let commands = many
            .iter()
            .map(|id| format!("('2026-06-01T10:15:00Z', '/work/{id}', 90, 20, 70)"));
        let commands: Vec<String> = commands.collect();
        worked.rtk(&format!("INSERT INTO commands VALUES {}", commands.join(", ")));
        let refuse = "CREATE TRIGGER refused BEFORE INSERT ON usage_row_enrichments WHEN NEW.row_key LIKE '%:0500'
                      BEGIN SELECT RAISE(ABORT, 'refused'); END";
        worked.store_directly().execute_batch(refuse).unwrap();
        assert!(matches!(worked.run().await, Err(RunFailure::Failed(_))));
        assert_eq!(worked.saved(), []);
        worked.rtk("DELETE FROM commands WHERE project_path = '/work/0500'");
        assert_eq!(worked.counts().await, (501, 500, true));
        assert_eq!(worked.counts().await, (501, 500, false));
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_stores_the_savings_or_none_and_the_next_one_tells() {
        // The engine is told to stop before the savings have their turn in the store, or right after it.
        for is_stored in [false, true] {
            let worked = Worked::new(&sessions(&["one"])).await;
            worked.command("/work/one", "10:15", 70);
            let (run, mut progress) = run_of(SOURCE);
            let cancellation = run.cancellation.clone();
            let store = &worked.machine.host.store;
            // The savings are not read before this ends, so the run is at none of its next steps when it says the first one.
            let rtk = Connection::open(worked.machine.path(".local/share/rtk/history.db")).unwrap();
            rtk.execute_batch("BEGIN EXCLUSIVE").unwrap();
            let stopping = async {
                let mut reach = async |phase| while progress.recv().await.unwrap().1.phase != phase {};
                reach(ProgressPhase::Normalizing).await;
                // It has its turn before the savings, and keeps them waiting.
                let (go_on, may_go_on) = std::sync::mpsc::channel();
                let before = store.write(move |_| {
                    may_go_on.recv().unwrap();
                    Ok(())
                });
                let mut before = Box::pin(before);
                assert!(futures_util::poll!(&mut before).is_pending());
                rtk.execute_batch("ROLLBACK").unwrap();
                reach(ProgressPhase::Importing).await;
                if !is_stored {
                    cancellation.cancel();
                }
                let (end, has_ended) = std::sync::mpsc::channel();
                let after = store.write(move |_| {
                    cancellation.cancel();
                    end.send(()).unwrap();
                    Ok(())
                });
                let mut after = Box::pin(after);
                assert!(futures_util::poll!(&mut after).is_pending());
                go_on.send(()).unwrap();
                // The run has the same thread, so it hears of its savings when it is stopped already.
                has_ended.recv().unwrap();
                before.await.unwrap();
                after.await.unwrap();
            };
            let (result, ()) = tokio::join!(Arc::clone(&worked.source).run(run), stopping);
            assert_eq!(result, Err(RunFailure::Stopped));
            assert_eq!(worked.saved().len(), usize::from(is_stored));
            assert_eq!(worked.counts().await, (1, 1, true));
            assert_eq!(worked.counts().await, (1, 1, false));
        }
    }

    /// None of the sources whose rows it adds to may change them meanwhile.
    #[tokio::test]
    async fn it_has_its_turn_among_the_sources_of_sessions() {
        let machine = Fixture::new().await;
        assert_eq!(RtkSource::new(Arc::clone(&machine.host)).lane(), Lane::Heavy);
    }

    #[tokio::test]
    async fn rtk_goes_on_with_its_history_while_it_is_read() {
        let worked = Worked::new(&sessions(&["one"])).await;
        let rtk = Connection::open(worked.machine.path(".local/share/rtk/history.db")).unwrap();
        rtk.execute_batch("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;")
            .unwrap();
        let add = "INSERT INTO commands VALUES ('2026-06-01T10:15:00Z', '/work/one', 90, 20, 70)";
        rtk.execute_batch(add).unwrap();
        assert_eq!(worked.counts().await, (1, 1, true));

        // Nobody waits for ever, and what is known stays.
        rtk.execute_batch(&format!("PRAGMA locking_mode = EXCLUSIVE; {add}"))
            .unwrap();
        rtk.close().unwrap();
        let rtk = Connection::open(worked.machine.path(".local/share/rtk/history.db")).unwrap();
        rtk.execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE")
            .unwrap();
        let report = worked.run().await.unwrap();
        assert_eq!(
            (report.warnings.len(), report.output_count, report.has_changed),
            (1, 0, false)
        );
        assert_eq!(worked.saved(), [saved("one", 70)]);
        rtk.execute_batch("ROLLBACK; PRAGMA journal_mode = WAL").unwrap();
        rtk.close().unwrap();
        assert_eq!(worked.counts().await, (1, 1, true));
        assert_eq!(worked.saved(), [saved("one", 140)]);

        // Nothing is left beside a history that RTK closed.
        let files = fs::read_dir(worked.machine.path(".local/share/rtk")).unwrap();
        assert_eq!(
            files.map(|file| file.unwrap().file_name()).collect::<Vec<_>>(),
            ["history.db"]
        );
    }
}
