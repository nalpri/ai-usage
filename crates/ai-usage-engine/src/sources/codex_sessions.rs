//! The Sessions of Codex, from the histories that it keeps on this machine.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::instant::Instant;
use ai_usage_sources::codex_sessions::{self, Budget, CodexCollection, CodexPlaces};
use ai_usage_sources::input::HistoryError;
use ai_usage_store_writer::codex_work::CodexWorkPass;
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::codex_work::{self, CodexWork};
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
        pass: CodexWorkPass,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Option<Collected<CodexCollection>>, HistoryError> {
        if !self.host.has_used_codex() {
            return Ok(None);
        }
        let mut collection = codex_sessions::collect(&self.places, &Budget::default(), now, cancellation)?;
        Ok(Some(Collected {
            row_count: collection.row_count(),
            harness_key: "codex",
            turns: None,
            reproduced: Vec::new(),
            retired_session_ids: std::mem::take(&mut collection.retired_session_ids),
            launches: Vec::new(),
            skills: Some(std::mem::take(&mut collection.skill_evidence)),
            work: Some(CodexWork {
                pass,
                sessions: std::mem::take(&mut collection.work_observations),
            }),
            warnings: std::mem::take(&mut collection.warnings),
            batches: collection,
        }))
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let pass = codex_work::begin(&self.host, &run).await?;
        let source = Arc::clone(&self);
        let read = move |now, cancellation: &CancellationToken| source.read(pass, now, cancellation);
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
        assert_eq!(Arc::clone(&source).run(run).await, Err(RunFailure::INPUT_GONE));
        // Codex was used here, though no history is left.
        fs::create_dir(machine.path(".codex")).unwrap();
        fs::write(machine.path(".codex/session_index.jsonl"), "").unwrap();
        assert!(source.detect().is_detected());
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(Arc::clone(&source).run(run).await.unwrap().output_count, 0);
        assert_eq!(asked(&machine), [(String::new(), true, None)]);
        // Its place is taken by something else, which is no reason to say that there is no history.
        fs::write(machine.path(".codex/sessions"), "").unwrap();
        let (run, _progress) = run_of(SOURCE);
        let result = source.run(run).await;
        assert!(matches!(result, Err(RunFailure::Failed(_))), "{result:?}");
    }

    /// The history of one Session, with what `event` adds to it.
    fn write(machine: &Fixture, event: &Value) {
        write_at(machine, "2026-05-01T10:00:00.000Z", "event_msg", event);
    }

    fn write_at(machine: &Fixture, at: &str, kind: &str, event: &Value) {
        let meta = json!({ "id": "one", "cwd": "/work/parser", "originator": "codex_cli_rs", "source": "cli" });
        let line = |kind: &str, payload: &Value| {
            let record = json!({ "timestamp": at, "type": kind, "payload": payload });
            format!("{record}\n")
        };
        let text = [line("session_meta", &meta), line(kind, event)].concat();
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

    /// What is stored of the questions of each Session, and whether the last pass over it, or over all of them, is complete.
    fn asked(machine: &Fixture) -> Vec<(String, bool, Option<Value>)> {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let query = "SELECT covered.source_session_id, covered.complete AND last.complete, observation_json
                     FROM codex_work_collection_coverage covered
                     JOIN codex_work_collection_coverage last USING (machine_id, collection_id)
                     LEFT JOIN codex_work_observations stored
                       ON (stored.machine_id, stored.source_session_id) = (covered.machine_id, covered.source_session_id)
                     WHERE last.source_session_id = '' ORDER BY 1";
        let mut statement = store.prepare(query).unwrap();
        let rows = statement.query_map([], |row| {
            let stored: Option<String> = row.get(2)?;
            let requests = stored.map(|stored| serde_json::from_str::<Value>(&stored).unwrap()["requests"].clone());
            Ok((row.get(0)?, row.get(1)?, requests))
        });
        rows.unwrap().collect::<Result<_, _>>().unwrap()
    }

    #[tokio::test]
    async fn what_a_session_asked_is_stored_and_makes_no_other_report() {
        let machine = Fixture::new().await;
        let source = Arc::new(CodexSessions::new(Arc::clone(&machine.host)));
        write(&machine, &work());
        let (run, _progress) = run_of(SOURCE);
        assert!(Arc::clone(&source).run(run).await.unwrap().has_changed);
        let nothing = [(String::new(), true, None), ("one".to_owned(), true, Some(json!([])))];
        assert_eq!(asked(&machine), nothing);

        let arguments = json!({ "questions": [{ "id": "limit", "question": "Which limit?" }] }).to_string();
        let call = json!({
            "type": "function_call", "name": "request_user_input", "call_id": "call-1", "arguments": arguments,
        });
        write_at(&machine, "2026-05-01T10:00:00.000Z", "response_item", &call);
        let (run, _progress) = run_of(SOURCE);
        let report = Arc::clone(&source).run(run).await.unwrap();
        assert_eq!((report.has_changed, report.warnings), (false, Vec::new()));
        let request = json!([{
            "callId": "call-1", "tool": "request_user_input", "askedAt": "2026-05-01T10:00:00.000Z",
            "acknowledgedAt": null, "rejectedAt": null,
            "questions": [{ "id": "limit", "text": "Which limit?", "textTruncated": false, "answeredAt": null }],
        }]);
        let asking = [
            (String::new(), true, None),
            ("one".to_owned(), true, Some(request.clone())),
        ];
        assert_eq!(asked(&machine), asking);

        // The histories went away since the source was detected. The question stays, and nobody knows whether it was answered.
        fs::rename(machine.path(".codex"), machine.path("elsewhere")).unwrap();
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(source.run(run).await, Err(RunFailure::INPUT_GONE));
        assert_eq!(asked(&machine), [(String::new(), false, None)]);
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let kept = store.query_row("SELECT observation_json FROM codex_work_observations", [], |row| {
            row.get::<_, String>(0)
        });
        assert_eq!(
            serde_json::from_str::<Value>(&kept.unwrap()).unwrap()["requests"],
            request
        );
    }

    /// The clock of the machine was put back, or a file was brought here from one that goes ahead.
    #[tokio::test]
    async fn a_session_that_goes_on_in_the_future_fails_the_run_after_its_rows_are_stored() {
        let machine = Fixture::new().await;
        // Both moments are in one hour, for a row that is seen in another one is a change of its own.
        let source = Arc::new(CodexSessions::new(machine.at("2026-05-01T10:29:59.999Z")));
        let later = Arc::new(CodexSessions {
            memory: source.memory.clone(),
            ..CodexSessions::new(machine.at("2026-05-01T10:30:00.000Z"))
        });
        // The first look at the Skills is a change too.
        fs::create_dir_all(machine.path(".codex/sessions")).unwrap();
        for is_first in [true, false] {
            let (run, _progress) = run_of(SOURCE);
            assert_eq!(Arc::clone(&source).run(run).await.unwrap().has_changed, is_first);
        }
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        // How often the rows and the machines changed, and how many rows there are.
        let stored = || {
            let query = "SELECT (SELECT value FROM usage_store_metadata WHERE key = 'generation'),
                                (SELECT value FROM usage_store_metadata WHERE key = 'machine_fleet_generation'),
                                (SELECT count(*) FROM usage_rows)";
            let stored = store.query_row(query, [], |row| <(usize, usize, usize)>::try_from(row));
            stored.unwrap()
        };
        let before = stored();
        write_at(&machine, "2026-05-01T10:30:00.000Z", "event_msg", &work());
        let (run, _progress) = run_of(SOURCE);
        assert!(matches!(source.run(run).await, Err(RunFailure::Failed(_))));
        assert_eq!(asked(&machine), [(String::new(), false, None)]);
        let committed = stored();
        assert!(committed.0 > before.0 && committed.2 == 1, "{before:?} {committed:?}");
        // Nothing changes but the time, and no row is written again. The next run that ends well tells once of the row that
        // this one stored.
        for is_due in [true, false] {
            let (run, _progress) = run_of(SOURCE);
            let report = Arc::clone(&later).run(run).await.unwrap();
            assert_eq!((report.has_changed, report.has_stored), (is_due, is_due));
            assert_eq!(stored(), committed);
        }
        let known = [("".to_owned(), true, None), ("one".to_owned(), true, Some(json!([])))];
        assert_eq!(asked(&machine), known);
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
