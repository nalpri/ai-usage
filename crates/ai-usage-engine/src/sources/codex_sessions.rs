//! The Sessions of Codex, from the histories that it keeps on this machine.
//!
//! What a history says of requests has no place in the store of this engine yet, so it is left out.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::instant::Instant;
use ai_usage_sources::codex_sessions::{self, Budget, CodexCollection, CodexPlaces};
use ai_usage_sources::input::HistoryError;
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::session_rows::{Collected, Memory, collect};
use super::{Detection, Host, Lane, Run, RunResult, Source};

const SOURCE: SourceId = SourceId::CodexSessions;

pub(super) struct CodexSessions {
    host: Arc<Host>,
    places: CodexPlaces,
    memory: Memory,
}

impl CodexSessions {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            places: CodexPlaces::below(&host.home),
            memory: Memory::default(),
            host,
        }
    }

    /// `None` when there is no history any more.
    fn read(
        &self,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Option<Collected<CodexCollection>>, HistoryError> {
        if !self.host.has_used_codex() {
            return Ok(None);
        }
        let mut collection = codex_sessions::collect(&self.places, &Budget::default(), now, cancellation)?;
        // They have no place in the store yet, and would stay in memory for as long as the rows are stored.
        drop(std::mem::take(&mut collection.work_observations));
        Ok(Some(Collected {
            row_count: collection.row_count(),
            harness_key: "codex",
            turns: None,
            reproduced: Vec::new(),
            retired_session_ids: std::mem::take(&mut collection.retired_session_ids),
            launches: Vec::new(),
            skills: Some(std::mem::take(&mut collection.skill_evidence)),
            warnings: std::mem::take(&mut collection.warnings),
            batches: collection,
        }))
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let source = Arc::clone(&self);
        let read = move |now, cancellation: &CancellationToken| source.read(now, cancellation);
        collect(SOURCE, &self.host, run, &self.memory, read).await
    }
}

impl Source for CodexSessions {
    fn id(&self) -> SourceId {
        SOURCE
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.host.has_used_codex())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use rusqlite::Connection;
    use serde_json::{Value, json};

    use super::*;
    use crate::sources::RunFailure;
    use crate::sources::fixture::{Fixture, run_of};

    #[tokio::test]
    async fn a_machine_without_a_history_has_nothing_to_collect() {
        let machine = Fixture::new().await;
        let source = Arc::new(CodexSessions::new(Arc::clone(&machine.host)));
        assert!(!source.detect().is_detected());
        // The histories went away since the source was detected.
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(Arc::clone(&source).run(run).await, Err(RunFailure::InputGone));
        // Codex was used here, though no history is left.
        fs::create_dir(machine.path(".codex")).unwrap();
        fs::write(machine.path(".codex/session_index.jsonl"), "").unwrap();
        assert!(source.detect().is_detected());
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(Arc::clone(&source).run(run).await.unwrap().output_count, 0);
        // Its place is taken by something else, which is no reason to say that there is no history.
        fs::write(machine.path(".codex/sessions"), "").unwrap();
        let (run, _progress) = run_of(SOURCE);
        let result = source.run(run).await;
        assert!(matches!(result, Err(RunFailure::Failed(_))), "{result:?}");
    }

    /// The history of one Session, with what `event` adds to it.
    fn write(machine: &Fixture, event: &Value) {
        let meta = json!({ "id": "one", "cwd": "/work/parser", "originator": "codex_cli_rs", "source": "cli" });
        let line = |kind: &str, payload: &Value| {
            let record = json!({ "timestamp": "2026-05-01T10:00:00.000Z", "type": kind, "payload": payload });
            format!("{record}\n")
        };
        let text = [line("session_meta", &meta), line("event_msg", event)].concat();
        let directory = machine.path(".codex/sessions/2026/05/01");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("rollout-2026-05-01T10-00-00-one.jsonl"), text).unwrap();
    }

    fn work() -> Value {
        let used = json!({
            "input_tokens": 100, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": 110,
        });
        json!({ "type": "token_count", "info": { "total_token_usage": used, "last_token_usage": used } })
    }

    #[tokio::test]
    async fn a_session_that_codex_only_copied_is_retired() {
        let machine = Fixture::new().await;
        let source = Arc::new(CodexSessions::new(Arc::clone(&machine.host)));
        let statuses = || {
            let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
            let mut statement = store
                .prepare("SELECT source_session_id, status FROM usage_rows")
                .unwrap();
            let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
            rows.collect::<Result<Vec<(String, String)>, _>>().unwrap()
        };
        write(&machine, &work());
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(Arc::clone(&source).run(run).await.unwrap().output_count, 1);
        assert_eq!(statuses(), [("one".to_owned(), "active".to_owned())]);
        write(
            &machine,
            &json!({ "type": "task_started", "turn_id": "external-import-turn-1" }),
        );
        let (run, _progress) = run_of(SOURCE);
        let report = source.run(run).await.unwrap();
        assert_eq!((report.output_count, report.has_changed), (0, true));
        assert_eq!(statuses(), [("one".to_owned(), "deleted".to_owned())]);
    }

    /// The scan waits for its cache. The one thread of this runtime has to give it back meanwhile.
    #[tokio::test]
    async fn a_scan_leaves_the_threads_of_the_engine_alone() {
        let machine = Fixture::new().await;
        write(&machine, &work());
        let source = Arc::new(CodexSessions::new(Arc::clone(&machine.host)));
        let (run, _progress) = run_of(SOURCE);
        Arc::clone(&source).run(run).await.unwrap();
        let holder = Connection::open(&source.places.cache).unwrap();
        holder.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let (run, _progress) = run_of(SOURCE);
        let releasing = async {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            holder.execute_batch("ROLLBACK").unwrap();
        };
        let (report, ()) = tokio::join!(source.run(run), releasing);
        // A cache that is not given back in time is a warning.
        assert_eq!(report.unwrap().warnings, []);
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_reads_no_further() {
        let machine = Fixture::new().await;
        write(&machine, &work());
        let source = Arc::new(CodexSessions::new(Arc::clone(&machine.host)));
        let readings = || {
            let cache = Connection::open(&source.places.cache).unwrap();
            let count = cache.query_row("SELECT count(*) FROM readings", (), |row| row.get::<_, u64>(0));
            // Not made yet, or empty.
            count.unwrap_or(0)
        };
        let (run, _progress) = run_of(SOURCE);
        run.cancellation.cancel();
        assert_eq!(Arc::clone(&source).run(run).await, Err(RunFailure::Stopped));
        assert_eq!(readings(), 0);
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(Arc::clone(&source).run(run).await.unwrap().output_count, 1);
        assert_eq!(readings(), 1);
    }
}
