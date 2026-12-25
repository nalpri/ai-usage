//! The Sessions of Claude Code, from the transcripts that it keeps on this machine.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::instant::Instant;
use ai_usage_sources::claude_sessions::{self, Budget, ClaudeCollection, ClaudePlaces};
use ai_usage_sources::input::HistoryError;
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::session_rows::{Collected, Memory, collect};
use super::{Detection, Host, Lane, Run, RunResult, Source};

const SOURCE: SourceId = SourceId::ClaudeSessions;

pub(super) struct ClaudeSessions {
    host: Arc<Host>,
    places: ClaudePlaces,
    memory: Memory,
}

impl ClaudeSessions {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            places: ClaudePlaces::below(&host.home),
            memory: Memory::default(),
            host,
        }
    }

    /// `None` when there is no history any more.
    fn read(
        &self,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Option<Collected<ClaudeCollection>>, HistoryError> {
        if !self.host.has_used_claude() {
            return Ok(None);
        }
        let mut collection = claude_sessions::collect(&self.places, &Budget::default(), now, cancellation)?;
        Ok(Some(Collected {
            row_count: collection.row_count(),
            harness_key: "claude",
            turns: None,
            reproduced: Vec::new(),
            retired_session_ids: std::mem::take(&mut collection.retired_session_ids),
            launches: std::mem::take(&mut collection.launch_evidence),
            skills: Some(std::mem::take(&mut collection.skill_evidence)),
            work: None,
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

impl Source for ClaudeSessions {
    fn id(&self) -> SourceId {
        SOURCE
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.host.has_used_claude())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::time::Duration;

    use ai_usage_platform::event_log::Cause;
    use rusqlite::Connection;
    use serde_json::{Value, json};

    use super::*;
    use crate::sources::RunFailure;
    use crate::sources::fixture::{Fixture, run_of};

    /// A machine that Claude Code is used on.
    struct Used {
        machine: Fixture,
        source: Arc<ClaudeSessions>,
    }

    impl Used {
        async fn new() -> Self {
            let machine = Fixture::new().await;
            let source = Arc::new(ClaudeSessions::new(Arc::clone(&machine.host)));
            Self { machine, source }
        }

        fn transcript(&self, id: &str) -> PathBuf {
            self.machine.path(format!(".claude/projects/-work/{id}.jsonl"))
        }

        /// A Session of one request and its answer. Or one that was opened, and in which nothing was asked.
        fn write(&self, id: &str, input: Option<u64>) {
            let messages = input.map_or_else(
                || vec![("system", Value::Null)],
                |input| {
                    let usage = json!({ "input_tokens": input, "output_tokens": 10 });
                    let answer = json!({ "id": format!("{id}-1"), "role": "assistant", "model": "claude-sonnet-4-5",
                                         "content": [], "usage": usage });
                    let request = json!({ "role": "user", "content": "Fix the parser" });
                    vec![("user", request), ("assistant", answer)]
                },
            );
            let line = |(kind, message): (&str, Value)| {
                let record = json!({ "timestamp": "2026-07-01T10:00:00.000Z", "type": kind, "sessionId": id,
                                     "cwd": "/work", "message": message });
                format!("{record}\n")
            };
            let path = self.transcript(id);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, messages.into_iter().map(line).collect::<String>()).unwrap();
        }

        async fn run(&self) -> RunResult {
            let (run, _progress) = run_of(SOURCE);
            Arc::clone(&self.source).run(run).await
        }

        /// The Sessions of the store, with whether they count.
        fn stored(&self) -> Vec<(String, bool)> {
            let store = Connection::open(self.machine.path("store/usage.sqlite")).unwrap();
            let query = "SELECT source_session_id, status = 'active' FROM usage_rows ORDER BY 1";
            let mut statement = store.prepare(query).unwrap();
            let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }
    }

    fn codes(result: RunResult) -> Vec<String> {
        let warnings = result.unwrap().warnings;
        warnings.into_iter().map(|warning| warning.code).collect()
    }

    #[tokio::test]
    async fn a_machine_without_a_history_has_nothing_to_collect() {
        let used = Used::new().await;
        assert!(!used.source.detect().is_detected());
        assert_eq!(used.run().await, Err(RunFailure::INPUT_GONE));
        // The requests of Sessions whose transcripts are gone.
        fs::create_dir(used.machine.path(".claude")).unwrap();
        let request = json!({ "display": "Fix the parser", "project": "/work", "sessionId": "old",
                              "timestamp": 1_750_000_000_000_u64 });
        fs::write(used.machine.path(".claude/history.jsonl"), request.to_string()).unwrap();
        assert!(used.source.detect().is_detected());
        assert_eq!(used.run().await.unwrap().output_count, 1);
        assert_eq!(used.stored(), [("old".to_owned(), true)]);
    }

    /// Nobody says that Claude Code deletes its transcripts unless this does, so it comes before all else.
    #[tokio::test]
    async fn the_loss_of_old_transcripts_is_told_first() {
        let used = Used::new().await;
        used.write("one", Some(100));
        let (path, record) = (used.transcript("one"), "{\"cut\n");
        let text = fs::read_to_string(&path).unwrap();
        fs::write(&path, [record, &text].concat()).unwrap();
        assert_eq!(
            codes(used.run().await),
            ["claude.settings", "skillObservationValidation"]
        );
        let settings = used.machine.path(".claude/settings.json");
        fs::write(settings, json!({ "cleanupPeriodDays": 99_999 }).to_string()).unwrap();
        assert_eq!(codes(used.run().await), ["skillObservationValidation"]);
    }

    #[tokio::test]
    async fn which_session_started_which_one_is_stored() {
        let used = Used::new().await;
        used.write("one", Some(100));
        let call = json!({ "type": "tool_use", "id": "call-1", "name": "Agent", "input": {} });
        let answer = json!({ "id": "one-2", "role": "assistant", "model": "claude-sonnet-4-5", "content": [call],
                             "usage": { "input_tokens": 1, "output_tokens": 1 } });
        let result = json!({ "type": "tool_result", "tool_use_id": "call-1", "content": "done" });
        let path = used.transcript("one");
        let mut text = fs::read_to_string(&path).unwrap();
        for record in [
            json!({ "type": "assistant", "message": answer }),
            json!({ "type": "user", "message": { "role": "user", "content": [result] },
                    "toolUseResult": { "agentId": "two" } }),
        ] {
            let mut record = record;
            record["timestamp"] = "2026-07-01T10:00:01.000Z".into();
            record["sessionId"] = "one".into();
            text += &format!("{record}\n");
        }
        fs::write(path, text).unwrap();
        used.run().await.unwrap();
        let store = Connection::open(used.machine.path("store/usage.sqlite")).unwrap();
        let launch: (String, String, String, String) = store
            .query_row(
                "SELECT harness_key, parent_source_session_id, kind, child_source_session_id FROM session_launch_edges",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(
            launch,
            ["claude", "one", "spawn", "agent-two"].map(str::to_owned).into()
        );
    }

    /// It is news for a report, also when nothing else is.
    #[tokio::test]
    async fn a_skill_that_was_invoked_is_stored_and_published() {
        let used = Used::new().await;
        used.write("one", Some(100));
        assert!(used.run().await.unwrap().has_stored);
        let call = json!({ "type": "tool_use", "id": "call-1", "name": "Skill", "input": { "skill": "deploy" } });
        let record = json!({ "timestamp": "2026-07-01T10:00:00.000Z", "type": "attachment", "sessionId": "one",
                             "message": { "content": [call] } });
        let path = used.transcript("one");
        let text = fs::read_to_string(&path).unwrap();
        fs::write(path, format!("{text}{record}\n")).unwrap();
        for is_news in [true, false] {
            let report = used.run().await.unwrap();
            assert_eq!((report.has_changed, report.has_stored), (is_news, is_news));
        }
        let store = Connection::open(used.machine.path("store/usage.sqlite")).unwrap();
        let skill: (String, String, String, String) = store
            .query_row(
                "SELECT harness_key, session_id, tier, skill_name FROM skill_observations",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(skill, ["claude", "one", "declared", "deploy"].map(str::to_owned).into());
    }

    #[tokio::test]
    async fn a_session_in_which_nothing_was_asked_is_retired() {
        let used = Used::new().await;
        used.write("one", Some(100));
        used.write("two", Some(200));
        assert_eq!(used.run().await.unwrap().output_count, 2);
        used.write("two", None);
        let report = used.run().await.unwrap();
        assert_eq!((report.output_count, report.has_changed), (1, true));
        assert_eq!(used.stored(), [("one".to_owned(), true), ("two".to_owned(), false)]);
    }

    /// The transcripts go away while the collection waits for its cache, or right before or after that.
    #[tokio::test]
    async fn a_home_that_goes_away_during_a_run_retires_nothing() {
        let used = Used::new().await;
        used.write("one", Some(100));
        used.write("two", Some(200));
        used.run().await.unwrap();
        let stored = used.stored();
        for milliseconds in [0, 5, 50] {
            let holder = Connection::open(&used.source.places.cache).unwrap();
            holder.execute_batch("BEGIN EXCLUSIVE").unwrap();
            let leaving = async {
                tokio::time::sleep(Duration::from_millis(milliseconds)).await;
                fs::rename(used.machine.path(".claude"), used.machine.path("elsewhere")).unwrap();
                holder.execute_batch("ROLLBACK").unwrap();
            };
            let (result, ()) = tokio::join!(used.run(), leaving);
            // The home is gone, or it went away while it was listed. A report always has a warning, be it the one about the
            // settings alone.
            let unlisted = Cause::new("LocalHistoryError").with_operation("readDir");
            match result {
                Ok(report) => assert_ne!(report.warnings, []),
                Err(failure) => assert!(
                    [RunFailure::INPUT_GONE, RunFailure::Failed(unlisted)].contains(&failure),
                    "{failure:?}"
                ),
            }
            assert_eq!(used.stored(), stored);
            fs::rename(used.machine.path("elsewhere"), used.machine.path(".claude")).unwrap();
        }
        assert_eq!(used.run().await.unwrap().output_count, 2);
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_stores_nothing() {
        let used = Used::new().await;
        used.write("one", Some(100));
        let (run, _progress) = run_of(SOURCE);
        run.cancellation.cancel();
        let stopped = Arc::clone(&used.source).run(run).await;
        assert_eq!(stopped, Err(RunFailure::Stopped));
        assert_eq!(used.stored(), []);
        assert_eq!(used.run().await.unwrap().output_count, 1);
    }
}
