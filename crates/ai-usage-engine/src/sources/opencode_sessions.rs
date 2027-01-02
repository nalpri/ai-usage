//! The Sessions of OpenCode, from the databases that it keeps on this machine.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::instant::Instant;
use ai_usage_sources::input::HistoryError;
use ai_usage_sources::opencode_sessions::{self, OpencodeCollection, OpencodePlaces};
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::session_rows::{Collected, Memory, collect};
use super::{Detection, Host, Lane, Run, RunResult, Source};

const SOURCE: SourceId = SourceId::OpencodeSessions;

pub(super) struct OpencodeSessions {
    host: Arc<Host>,
    places: OpencodePlaces,
    memory: Memory,
}

impl OpencodeSessions {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            places: OpencodePlaces::below(&host.home),
            memory: Memory::default(),
            host,
        }
    }

    /// `None` when there is no database any more.
    fn read(
        &self,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Option<Collected<OpencodeCollection>>, HistoryError> {
        if !self.host.has_used_opencode() {
            return Ok(None);
        }
        let mut collection = opencode_sessions::collect(&self.places, now, cancellation)?;
        Ok(Some(Collected {
            row_count: collection.row_count(),
            harness_key: "opencode",
            turns: None,
            reproduced: Vec::new(),
            retired_session_ids: std::mem::take(&mut collection.retired_session_ids),
            launches: Vec::new(),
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

impl Source for OpencodeSessions {
    fn id(&self) -> SourceId {
        SOURCE
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.host.has_used_opencode())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};

    use rusqlite::Connection;
    use serde_json::json;

    use super::*;
    use crate::sources::RunFailure;
    use crate::sources::fixture::{Fixture, run_of};

    const TABLES: &str = "CREATE TABLE session (id, parent_id, title, directory, summary_additions, summary_deletions);
        CREATE TABLE message (id INTEGER PRIMARY KEY, session_id, time_created, data);
        CREATE TABLE part (id, message_id, session_id, time_created, data);";

    /// A machine that OpenCode is used on.
    struct Used {
        machine: Fixture,
        source: Arc<OpencodeSessions>,
    }

    impl Used {
        async fn new() -> Self {
            let machine = Fixture::new().await;
            let source = Arc::new(OpencodeSessions::new(Arc::clone(&machine.host)));
            Self { machine, source }
        }

        fn database(&self) -> PathBuf {
            self.machine.path(".local/share/opencode/opencode.db")
        }

        fn create(&self) -> Connection {
            Self::create_at(&self.database())
        }

        fn create_at(path: &Path) -> Connection {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let database = Connection::open(path).unwrap();
            database.execute_batch(TABLES).unwrap();
            database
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

        /// Each use of a Skill in the store, and of the last pass whether it missed some and how many it refused.
        fn skills(&self) -> (Vec<String>, (bool, u32)) {
            let store = Connection::open(self.machine.path("store/usage.sqlite")).unwrap();
            let query = "SELECT session_id || ' ' || skill_name || ' ' || tier FROM skill_observations
                         WHERE harness_key = 'opencode' ORDER BY id";
            let mut statement = store.prepare(query).unwrap();
            let uses = statement.query_map([], |row| row.get(0)).unwrap();
            let query = "SELECT invocation_truncated, invocation_rejected FROM skill_observation_collection_state
                         WHERE harness_key = 'opencode' AND exposure_truncated = 0 AND exposure_rejected = 0";
            let missed = store.query_row(query, [], |row| Ok((row.get(0)?, row.get(1)?)));
            (uses.collect::<Result<_, _>>().unwrap(), missed.unwrap())
        }
    }

    /// One call of a model.
    fn answer(database: &Connection, session: &str, provider: &str) {
        let data = json!({ "role": "assistant", "providerID": provider, "modelID": "gpt-5.5",
                           "time": { "created": 1_782_900_000_000_u64 }, "tokens": { "input": 100 } });
        let statement = "INSERT INTO message (session_id, time_created, data) VALUES (?, 0, ?)";
        database.execute(statement, (session, data.to_string())).unwrap();
    }

    /// One call of the tool that loads a Skill. It makes no sense when it does not say which one.
    fn load(database: &Connection, session: &str, call: &str, skill: Option<&str>) {
        let data = json!({ "type": "tool", "tool": "skill", "callID": call, "state": { "input": { "name": skill } } });
        let statement = "INSERT INTO part VALUES (?1, 'message', ?2, 1782900000000, ?3)";
        database.execute(statement, (call, session, data.to_string())).unwrap();
    }

    fn codes(result: RunResult) -> Vec<String> {
        let warnings = result.unwrap().warnings;
        warnings.into_iter().map(|warning| warning.code).collect()
    }

    #[tokio::test]
    async fn a_machine_without_a_database_has_nothing_to_collect() {
        let used = Used::new().await;
        assert!(!used.source.detect().is_detected());
        assert_eq!(used.run().await, Err(RunFailure::INPUT_GONE));
        answer(&used.create(), "one", "openai");
        assert!(used.source.detect().is_detected());
        assert_eq!(used.run().await.unwrap().output_count, 1);
        assert_eq!(used.stored(), [("one".to_owned(), true)]);
    }

    #[tokio::test]
    async fn the_database_of_the_stable_release_is_enough() {
        let used = Used::new().await;
        let database = Used::create_at(&used.database().with_file_name("opencode-stable.db"));
        answer(&database, "one", "openai");
        assert!(used.source.detect().is_detected());
        assert_eq!(used.run().await.unwrap().output_count, 1);
    }

    /// A database may take long to read, and quotas are asked for beside it.
    #[tokio::test]
    async fn no_provider_waits_for_a_database() {
        assert_ne!(Used::new().await.source.lane(), Lane::Provider);
    }

    /// OpenCode writes to one of them as the collection begins.
    #[tokio::test]
    async fn a_locked_database_is_not_decided_by_another_one() {
        let used = Used::new().await;
        let database = used.create();
        answer(&database, "one", "openai");
        answer(&database, "two", "openai");
        let older = Used::create_at(&used.database().with_file_name("opencode-stable.db"));
        answer(&older, "one", "claude-agent");
        assert_eq!(used.run().await.unwrap().output_count, 2);
        let stored = used.stored();
        database.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let report = used.run().await.unwrap();
        assert_eq!((report.has_changed, report.warnings), (false, Vec::new()));
        assert_eq!(used.stored(), stored);
    }

    #[tokio::test]
    async fn a_session_that_another_harness_counts_is_retired() {
        let used = Used::new().await;
        let database = used.create();
        answer(&database, "one", "openai");
        answer(&database, "two", "openai");
        assert_eq!(used.run().await.unwrap().output_count, 2);
        database
            .execute_batch("DELETE FROM message WHERE session_id = 'two'")
            .unwrap();
        answer(&database, "two", "claude-agent");
        let report = used.run().await.unwrap();
        assert_eq!((report.output_count, report.has_changed), (1, true));
        assert_eq!(used.stored(), [("one".to_owned(), true), ("two".to_owned(), false)]);
    }

    /// That none was used is known too, once it was looked for. A use stays known when OpenCode forgets it.
    #[tokio::test]
    async fn the_skills_that_were_used_are_stored_and_what_a_pass_missed() {
        let used = Used::new().await;
        let database = used.create();
        answer(&database, "one", "openai");
        used.run().await.unwrap();
        assert_eq!(used.skills(), (vec![], (false, 0)));

        load(&database, "one", "call-1", Some("deploy"));
        load(&database, "without a row", "call-1", Some("review"));
        for is_news in [true, false] {
            let report = used.run().await.unwrap();
            assert_eq!((report.has_changed, report.warnings), (is_news, Vec::new()));
        }
        let uses = vec![
            "one deploy declared".to_owned(),
            "without a row review declared".to_owned(),
        ];
        assert_eq!(used.skills(), (uses.clone(), (false, 0)));

        load(&database, "one", "call-2", None);
        assert_eq!(codes(used.run().await), ["skillObservationValidation"]);
        assert_eq!(used.skills(), (uses.clone(), (false, 1)));

        database.execute_batch("DELETE FROM part").unwrap();
        assert_eq!(codes(used.run().await), [""; 0]);
        assert_eq!(used.skills(), (uses.clone(), (false, 0)));

        load(&database, "one", "call-3", Some("deploy"));
        database.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(codes(used.run().await), ["openDatabase"]);
        assert_eq!(used.skills(), (uses, (true, 0)));
    }

    /// Whatever keeps it from being read, the Sessions that are known stay.
    #[tokio::test]
    async fn a_database_that_cannot_be_read_retires_nothing() {
        let used = Used::new().await;
        let database = used.create();
        answer(&database, "one", "openai");
        used.run().await.unwrap();
        answer(&database, "two", "openai");
        let stored = used.stored();

        database.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(codes(used.run().await), ["openDatabase"]);
        assert_eq!(used.stored(), stored);
        database.execute_batch("ROLLBACK").unwrap();

        let away = used.machine.path("elsewhere.db");
        fs::rename(used.database(), &away).unwrap();
        assert_eq!(used.run().await, Err(RunFailure::INPUT_GONE));
        fs::write(used.database(), "no database").unwrap();
        assert_eq!(codes(used.run().await), ["openDatabase"]);
        assert_eq!(used.stored(), stored);

        fs::rename(away, used.database()).unwrap();
        assert_eq!(used.run().await.unwrap().output_count, 2);
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_stores_nothing() {
        let used = Used::new().await;
        answer(&used.create(), "one", "openai");
        let (run, _progress) = run_of(SOURCE);
        run.cancellation.cancel();
        let stopped = Arc::clone(&used.source).run(run).await;
        assert_eq!(stopped, Err(RunFailure::Stopped));
        assert_eq!(used.stored(), []);
        // The database was not even read, or the cache would hold what it says.
        let cache = Connection::open(&used.source.places.cache).unwrap();
        let kept = cache.query_row("SELECT count(*) FROM readings", (), |row| row.get::<_, i64>(0));
        assert_eq!(kept, Ok(0));
        assert_eq!(used.run().await.unwrap().output_count, 1);
    }
}
