//! What Claude Desktop keeps of its Sessions on this machine, for the Work view. A report takes the titles of it.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::instant::Instant;
use ai_usage_sources::desktop_sessions::{self, DesktopPlaces};
use ai_usage_sources::warning::CollectionWarning;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::checkouts::desktop_checkouts;
use ai_usage_store_writer::desktop_sessions::{begin_sweep, import_sweep};
use futures_util::future::BoxFuture;

use super::checkouts::{self, LookedAt};
use super::session_rows::{Changes, Unpublished, count, read_beside};
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source, warnings};

const SOURCE: SourceId = SourceId::ClaudeDesktopSessions;
/// It is not known whether a Session names a directory that nobody looked at.
pub(super) const WAKE_READ_FAILED: &str = "claudeDesktopSessions.wakeReadFailed";

pub(super) struct DesktopSessions {
    host: Arc<Host>,
    looked_at: LookedAt,
    places: DesktopPlaces,
    unpublished: Unpublished,
}

impl DesktopSessions {
    pub(super) fn new(host: Arc<Host>, looked_at: LookedAt) -> Self {
        Self {
            looked_at,
            places: DesktopPlaces::below(&host.home),
            unpublished: Unpublished::default(),
            host,
        }
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let now = self.host.clock.now();
        let collected_at = Instant::from(now);
        let machine_id = self.host.machine.of_rows().id;
        let begin = {
            let machine_id = machine_id.clone();
            move |writer: &mut StoreWriter| begin_sweep(writer, &machine_id, collected_at)
        };
        self.host.write(begin).await?;
        let read = {
            let (source, machine_id) = (Arc::clone(&self), machine_id.clone());
            move |cancellation: &_| {
                source.places.registry().map_or(Ok(None), |_| {
                    desktop_sessions::collect(&source.places, &machine_id, collected_at, cancellation).map(Some)
                })
            }
        };
        let sweep = read_beside(SOURCE, &run, read).await?.ok_or(RunFailure::InputGone)?;
        let session_count = count(sweep.sessions.len());
        for (phase, completed) in [
            (ProgressPhase::Normalizing, session_count),
            (ProgressPhase::Importing, 0),
        ] {
            run.progress.tell(Progress {
                completed: Some(completed),
                message: None,
                phase,
                total: Some(session_count),
            });
        }
        let (sessions, coverage) = (sweep.sessions, sweep.coverage);
        let (noting, cancellation) = (self.unpublished.clone(), run.cancellation.clone());
        let import = move |writer: &mut StoreWriter| {
            // Asked where nothing comes between the answer and the import.
            if cancellation.is_cancelled() {
                return Ok(None);
            }
            let imported = import_sweep(writer, &machine_id, (&sessions, &coverage), collected_at)?;
            noting.note(Changes {
                has_other_facts: imported.has_other_titles,
                has_other_machine: false,
            });
            let named = imported
                .has_other_sessions
                .then(|| desktop_checkouts(writer, &machine_id, now));
            Ok(Some(named))
        };
        let named = self.host.write(import).await?.ok_or(RunFailure::Stopped)?;
        // Nobody listens to a run that was stopped, so what it changed has to be told by another one.
        run.go_on()?;
        let has_other_titles = self.unpublished.take().has_other_facts;
        let mut told = Vec::new();
        let has_other_checkouts = match named {
            None => false,
            Some(Ok(named)) => self.looked_at.lacks_any(&named),
            // The source reads them itself.
            Some(Err(_)) => {
                told.push(CollectionWarning {
                    operation: WAKE_READ_FAILED,
                    ..CollectionWarning::default()
                });
                true
            }
        };
        told.extend(sweep.warnings);
        Ok(RunReport {
            input_count: coverage.files_seen,
            output_count: session_count,
            warnings: warnings::told(SOURCE.definition().label, told, now),
            has_changed: has_other_titles,
            has_stored: has_other_titles,
            wakes: has_other_checkouts.then_some(checkouts::SOURCE).into_iter().collect(),
            ..RunReport::default()
        })
    }
}

impl Source for DesktopSessions {
    fn id(&self) -> SourceId {
        SOURCE
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.places.registry().is_some())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::Duration;

    use futures_util::poll;
    use rusqlite::Connection;
    use serde_json::json;
    use tokio::sync::mpsc;

    use super::*;
    use crate::sources::fixture::{Fixture, Turn, run_of};

    const REGISTRY: &str = ".config/Claude/claude-code-sessions";

    struct Registry {
        machine: Fixture,
        source: Arc<DesktopSessions>,
    }

    impl Registry {
        async fn new() -> Self {
            let machine = Fixture::new().await;
            let source = Arc::new(DesktopSessions::new(Arc::clone(&machine.host), LookedAt::default()));
            Self { machine, source }
        }

        fn holds(&self, name: &str, text: &str) {
            let directory = self.machine.path(REGISTRY).join("account/home");
            fs::create_dir_all(&directory).unwrap();
            fs::write(directory.join(name), text).unwrap();
        }

        fn holds_a_session(&self, title: &str) {
            let session = json!({
                "cliSessionId": "one", "createdAt": 0, "cwd": "/work/allotment", "isArchived": false, "lastActivityAt": 1,
                "sessionId": "local_a", "title": title,
            });
            self.holds("local_a.json", &session.to_string());
        }

        async fn run(&self) -> RunResult {
            let (run, _progress) = run_of(SOURCE);
            Arc::clone(&self.source).run(run).await
        }

        /// How many files the last look saw, and whether it is known to be whole.
        fn coverage(&self) -> (u64, bool) {
            let store = Connection::open(self.machine.path("store/usage.sqlite")).unwrap();
            let query = "SELECT files_seen, truncated = 0 FROM claude_desktop_collection_state";
            store
                .query_row(query, [], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
        }
    }

    #[tokio::test]
    async fn a_run_stores_the_sessions_and_says_what_it_left_out() {
        let registry = Registry::new().await;
        registry.holds_a_session("Beans");
        registry.holds("local_b.json", "{");
        let (run, mut progress) = run_of(SOURCE);
        let report = Arc::clone(&registry.source).run(run).await.unwrap();
        assert_eq!((report.input_count, report.output_count), (2, 1));
        let told = report
            .warnings
            .iter()
            .map(|warning| warning.message.as_deref().unwrap());
        assert_eq!(
            told.collect::<Vec<_>>(),
            ["Claude Desktop sessions rejected 1 session file(s) that are not valid JSON."]
        );
        let mut told = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            told.push((progress.phase, progress.completed, progress.total));
        }
        let expected = [
            (ProgressPhase::Reading, None, None),
            (ProgressPhase::Normalizing, Some(1), Some(1)),
            (ProgressPhase::Importing, Some(0), Some(1)),
        ];
        assert_eq!(told, expected);
        assert_eq!(registry.coverage(), (2, true));
    }

    /// The rest of what a Session says is in no report.
    #[tokio::test]
    async fn only_another_title_makes_another_report() {
        let registry = Registry::new().await;
        for (title, has_changed) in [("Beans", true), ("Beans", false), ("Beans ", false), ("Peas", true)] {
            registry.holds_a_session(title);
            let report = registry.run().await.unwrap();
            assert_eq!(
                (report.has_changed, report.has_stored),
                (has_changed, has_changed),
                "{title:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_look_that_fails_does_not_leave_the_one_before_as_the_latest() {
        let registry = Registry::new().await;
        registry.holds_a_session("Beans");
        registry.run().await.unwrap();
        assert_eq!(registry.coverage(), (1, true));
        let path = registry.machine.path(REGISTRY);
        fs::remove_dir_all(&path).unwrap();
        assert_eq!(registry.run().await, Err(RunFailure::InputGone));
        assert_eq!(registry.coverage(), (0, false));

        fs::write(path, "no directory").unwrap();
        assert!(registry.source.detect().is_detected());
        assert!(matches!(registry.run().await, Err(RunFailure::Failed(_))));
        assert_eq!(registry.coverage(), (0, false));
    }

    /// Goes on with a run until it has asked the store for the import, which waits for the end of the turn.
    async fn until_it_imports<'a>(
        registry: &'a Registry,
        running: &mut BoxFuture<'static, RunResult>,
        progress: &mut mpsc::Receiver<(SourceId, Progress)>,
    ) -> Turn<'a> {
        // The run asks for the beginning of the sweep between the two turns, and for the import behind the second.
        let first = registry.machine.turn().await;
        assert!(poll!(&mut *running).is_pending());
        let mut turn = registry.machine.turn().await;
        first.end().await;
        turn.begin().await;
        let mut phase = ProgressPhase::Reading;
        while phase != ProgressPhase::Importing {
            assert!(poll!(&mut *running).is_pending());
            while let Ok((_, progress)) = progress.try_recv() {
                phase = progress.phase;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        turn
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_while_the_import_waits_stores_no_session() {
        let registry = Registry::new().await;
        registry.holds_a_session("Beans");
        let (run, mut progress) = run_of(SOURCE);
        let cancellation = run.cancellation.clone();
        let mut running = Arc::clone(&registry.source).run(run);
        let turn = until_it_imports(&registry, &mut running, &mut progress).await;
        cancellation.cancel();
        turn.end().await;
        assert_eq!(running.await, Err(RunFailure::Stopped));
        assert_eq!(registry.coverage(), (0, false));
    }

    #[tokio::test]
    async fn what_a_stopped_run_stored_is_told_by_the_next_one() {
        let registry = Registry::new().await;
        registry.holds_a_session("Beans");
        let (run, mut progress) = run_of(SOURCE);
        let cancellation = run.cancellation.clone();
        let mut running = Arc::clone(&registry.source).run(run);
        let turn = until_it_imports(&registry, &mut running, &mut progress).await;
        turn.end().await;
        // The store does one thing after the other. The run is not polled until this one is done.
        registry.machine.host.store.write(|_| Ok(())).await.unwrap();
        cancellation.cancel();
        assert_eq!(running.await, Err(RunFailure::Stopped));
        assert_eq!(registry.coverage(), (1, true));
        for has_changed in [true, false] {
            assert_eq!(registry.run().await.unwrap().has_changed, has_changed);
        }
    }
}
