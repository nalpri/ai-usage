//! The Sessions of Cursor, from the databases that it keeps on this machine and from the exports of its usage: those that
//! the configuration names, and those that the application keeps.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::paths::resolve_from;
use ai_usage_control::source_control::Availability;
use ai_usage_domain::instant::Instant;
use ai_usage_platform::time_zone;
use ai_usage_sources::cursor_sessions::{self, CursorCollection, CursorExports, CursorPlaces, ReconcileRules};
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::session_rows::{Collected, Memory, collect};
use super::{Detection, Host, Lane, Run, RunFailure, RunResult, Source};
use crate::events;
use crate::kept_exports::KeptExports;

const SOURCE: SourceId = SourceId::CursorSessions;

pub(super) struct CursorSessions {
    host: Arc<Host>,
    places: CursorPlaces,
    memory: Memory,
}

impl CursorSessions {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            places: CursorPlaces::below(&host.home),
            memory: Memory::default(),
            host,
        }
    }

    /// The exports to read, whether they are there or not. It fails when nobody can tell: the configuration makes no sense,
    /// or the copies of the application are not as it made them.
    fn exports(&self) -> Result<CursorExports, RunFailure> {
        let files = &self.host.files;
        let settings = files.read_effective()?;
        let settings = settings.cursor.unwrap_or_default();
        let kept = KeptExports::of(files.installation()).paths();
        let kept = kept.map_err(|_| RunFailure::Failed(events::exports_refused()))?;
        let named = settings.usage_export_paths.into_iter().flatten();
        let named = named.map(|path| files.resolve(&path)).chain(kept);
        // A file with two names is read twice.
        let mut seen = HashSet::new();
        let once = named.filter(|path| seen.insert(path.clone().into_os_string()));
        let without_dots = |path: PathBuf| resolve_from(Path::new("/"), &path);
        let directory = settings.usage_export_dir.filter(|directory| !directory.is_empty());
        let usual = ReconcileRules::default();
        Ok(CursorExports {
            files: once.map(without_dots).collect(),
            directory: directory.map(|directory| without_dots(files.resolve(&directory))),
            user: settings.user,
            rules: ReconcileRules {
                gap_ms: settings.cluster_gap_ms.unwrap_or(usual.gap_ms),
                longest_session_ms: settings.max_session_span_ms.unwrap_or(usual.longest_session_ms),
                lead_ms: settings.reconcile_window_ms.unwrap_or(usual.lead_ms),
            },
        })
    }

    fn is_there(&self, exports: &CursorExports) -> bool {
        let mut exports = exports.files.iter().chain(&exports.directory);
        self.places.exists() || exports.any(|path| path.exists())
    }

    /// `None` when there is nothing to read any more.
    fn read(
        &self,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Option<Collected<CursorCollection>>, RunFailure> {
        let exports = self.exports()?;
        if !self.is_there(&exports) {
            return Ok(None);
        }
        let mut collection =
            cursor_sessions::collect(&self.places, &exports, &time_zone::of_host(), now, cancellation)?;
        Ok(Some(Collected {
            row_count: collection.row_count(),
            harness_key: "cursor",
            turns: collection.turns,
            reproduced: std::mem::take(&mut collection.reproduced),
            // One that is gone may have been deleted, and what it used was used.
            retired_session_ids: Vec::new(),
            launches: Vec::new(),
            skills: None,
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

impl Source for CursorSessions {
    fn id(&self) -> SourceId {
        SOURCE
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        match self.exports() {
            Ok(exports) => Detection::of(self.is_there(&exports)),
            Err(_) => Detection::with(Availability::Misconfigured),
        }
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt as _;

    use jiff::Timestamp;
    use rusqlite::Connection;
    use serde_json::{Value, json};

    use ai_usage_config::error::Operation;
    use ai_usage_platform::event_log::Cause;

    use super::*;
    use crate::private_directory::ensure;
    use crate::sources::fixture::{Fixture, run_of};

    const KEPT: &str = ".ai-usage/cursor-exports";
    const COLUMNS: &str =
        "Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost";

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// A request of so many tokens, at this minute.
    fn request(minute: u32, tokens: u64) -> String {
        format!("2026-07-14T08:{minute:02}:00.000Z,one@example.com,Included,gpt-5,0,{tokens},0,0,0.1")
    }

    fn export(requests: &[String]) -> String {
        format!("{COLUMNS}\n{}\n", requests.join("\n"))
    }

    /// A machine that Cursor is used on.
    struct Used {
        machine: Fixture,
        source: Arc<CursorSessions>,
    }

    impl Used {
        async fn new() -> Self {
            let machine = Fixture::new().await;
            let source = Arc::new(CursorSessions::new(Arc::clone(&machine.host)));
            Self { machine, source }
        }

        fn database(&self) -> PathBuf {
            self.machine.path(".config/Cursor/User/globalStorage/state.vscdb")
        }

        fn create(&self) -> Connection {
            let path = self.database();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let database = Connection::open(path).unwrap();
            database
                .execute_batch("CREATE TABLE cursorDiskKV (key, value)")
                .unwrap();
            database
        }

        fn configure(&self, settings: &Value) {
            let settings = json!({ "cursor": settings }).to_string();
            fs::write(self.machine.host.files.installation_config(), settings).unwrap();
        }

        /// The application keeps a copy of an export.
        fn keep(&self, name: &str, text: &str) {
            let directory = self.machine.host.files.resolve(KEPT);
            ensure(
                &directory
                    .parent()
                    .unwrap()
                    .parent()
                    .unwrap()
                    .canonicalize()
                    .unwrap()
                    .join(KEPT),
            )
            .unwrap();
            fs::write(directory.join(name), text).unwrap();
            fs::set_permissions(directory.join(name), Permissions::from_mode(0o600)).unwrap();
        }

        /// The tokens of each Session of the store that counts, with the start of the ones that no conversation has.
        fn tokens(&self) -> Vec<(String, u64)> {
            let store = Connection::open(self.machine.path("store/usage.sqlite")).unwrap();
            let query = "SELECT coalesce(source_session_id, json_extract(row_json, '$.date')),
                    json_extract(row_json, '$.tokenTotal')
                FROM usage_rows WHERE status = 'active' ORDER BY 1";
            let mut statement = store.prepare(query).unwrap();
            let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }

        fn availability(&self) -> Availability {
            self.source.detect().availability
        }

        async fn run(&self) -> RunResult {
            let (run, _progress) = run_of(SOURCE);
            Arc::clone(&self.source).run(run).await
        }

        /// The Sessions of the store that count, with their tokens.
        fn stored(&self) -> Vec<(String, u64)> {
            let store = Connection::open(self.machine.path("store/usage.sqlite")).unwrap();
            let query = "SELECT source_session_id, json_extract(row_json, '$.tokenTotal') FROM usage_rows
                WHERE status = 'active' ORDER BY 1";
            let mut statement = store.prepare(query).unwrap();
            let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }
    }

    /// One answer of a model.
    fn answer(database: &Connection, conversation: &str, tokens: u64) {
        let data = json!({ "type": 2, "tokenCount": { "inputTokens": tokens } }).to_string();
        let statement = "INSERT INTO cursorDiskKV VALUES ('bubbleId:' || ? || ':' || random(), ?)";
        database.execute(statement, (conversation, data)).unwrap();
    }

    fn codes(result: RunResult) -> Vec<String> {
        let warnings = result.unwrap().warnings;
        warnings.into_iter().map(|warning| warning.code).collect()
    }

    #[tokio::test]
    async fn a_machine_without_a_database_has_nothing_to_collect() {
        let used = Used::new().await;
        assert_eq!(used.availability(), Availability::NotDetected);
        assert_eq!(used.run().await, Err(RunFailure::INPUT_GONE));
        answer(&used.create(), "one", 5);
        assert_eq!(used.availability(), Availability::Detected);
        assert_eq!(used.run().await.unwrap().output_count, 1);
        assert_eq!(used.stored(), [("one".to_owned(), 5)]);
    }

    /// Two exports one after the other, and then the Sessions of the first one again, as a version left them that did not
    /// note their requests: they count beside the ones of both exports.
    async fn counted_twice(first: &[String], second: &[String]) -> Used {
        let used = Used::new().await;
        drop(used.create());
        let paths = ["a.csv", "b.csv"].map(|name| used.machine.path(name));
        write(&paths[0], &export(first));
        write(&paths[1], &export(second));
        used.configure(&json!({ "usageExportPaths": &paths[..1] }));
        used.run().await.unwrap();
        let store = Connection::open(used.machine.path("store/usage.sqlite")).unwrap();
        store
            .execute_batch("CREATE TEMP TABLE first AS SELECT * FROM usage_rows")
            .unwrap();
        used.configure(&json!({ "usageExportPaths": paths }));
        used.run().await.unwrap();
        assert_eq!(used.tokens().len(), 1);
        store
            .execute_batch("DELETE FROM usage_row_source_turns; REPLACE INTO usage_rows SELECT * FROM first")
            .unwrap();
        assert_eq!(used.tokens().len(), 2);
        used
    }

    /// Nothing is new then but that they no longer count.
    #[tokio::test]
    async fn a_session_that_no_longer_counts_asks_for_a_report() {
        let used = counted_twice(&[request(0, 5)], &[request(2, 7)]).await;
        assert!(used.run().await.unwrap().has_changed);
        assert_eq!(used.tokens(), [("2026-07-14T08:00:00.000Z".to_owned(), 12)]);
        assert!(!used.run().await.unwrap().has_changed);
    }

    /// Its tokens prove nothing here, since another request came between its own. It is made again of the first export.
    #[tokio::test]
    async fn a_session_that_is_made_again_no_longer_counts() {
        let used = counted_twice(&[request(0, 5), request(4, 6)], &[request(2, 7), request(6, 8)]).await;
        assert!(used.run().await.unwrap().has_changed);
        assert_eq!(used.tokens(), [("2026-07-14T08:00:00.000Z".to_owned(), 26)]);
        assert!(!used.run().await.unwrap().has_changed);
    }

    /// A database may take long to read, and quotas are asked for beside it.
    #[tokio::test]
    async fn no_provider_waits_for_a_database() {
        assert_eq!(Used::new().await.source.lane(), Lane::Heavy);
    }

    /// Whatever becomes of the database or of a conversation, the Sessions that are known stay.
    #[tokio::test]
    async fn nothing_that_was_counted_is_taken_back() {
        let used = Used::new().await;
        let database = used.create();
        answer(&database, "one", 5);
        answer(&database, "two", 7);
        used.run().await.unwrap();
        let stored = [("one".to_owned(), 5), ("two".to_owned(), 7)];
        assert_eq!(used.stored(), stored);
        database
            .execute_batch("DELETE FROM cursorDiskKV WHERE key LIKE '%two%'")
            .unwrap();
        assert_eq!(used.run().await.unwrap().output_count, 1);
        assert_eq!(used.stored(), stored);

        answer(&database, "one", 1);
        database.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(codes(used.run().await), ["openDatabase"]);
        assert_eq!(used.stored(), stored);
        database.execute_batch("ROLLBACK").unwrap();
        assert_eq!(codes(used.run().await), Vec::<String>::new());
        assert_eq!(used.stored(), [("one".to_owned(), 6), ("two".to_owned(), 7)]);

        fs::remove_file(used.database()).unwrap();
        assert_eq!(used.run().await, Err(RunFailure::INPUT_GONE));
        fs::write(used.database(), "no database").unwrap();
        assert_eq!(codes(used.run().await), ["openDatabase"]);
        assert_eq!(used.stored().len(), 2);
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_stores_nothing() {
        let used = Used::new().await;
        answer(&used.create(), "one", 5);
        let (run, _progress) = run_of(SOURCE);
        run.cancellation.cancel();
        let stopped = Arc::clone(&used.source).run(run).await;
        assert_eq!(stopped, Err(RunFailure::Stopped));
        assert_eq!(used.stored(), []);

        // The rows are made, and wait for the store.
        let (run, mut progress) = run_of(SOURCE);
        let cancellation = run.cancellation.clone();
        let mut running = Arc::clone(&used.source).run(run);
        let turn = used.machine.until_it_imports(&mut running, &mut progress).await;
        cancellation.cancel();
        turn.end().await;
        assert_eq!(running.await, Err(RunFailure::Stopped));
        assert_eq!(used.stored(), []);
        assert_eq!(used.run().await.unwrap().output_count, 1);
    }

    /// A conversation that began at this minute, of which Cursor counted nothing.
    fn begin(database: &Connection, conversation: &str, minute: i64) {
        let started: Timestamp = "2026-07-14T08:00:00Z".parse().unwrap();
        let started = started.as_millisecond() + minute * 60_000;
        let write = |kind: &str, value: Value| {
            let statement = "INSERT INTO cursorDiskKV VALUES (? || ?, ?)";
            let ending = if kind == "bubbleId:" { ":q" } else { "" };
            database
                .execute(statement, (kind, format!("{conversation}{ending}"), value.to_string()))
                .unwrap();
        };
        write("composerData:", json!({ "createdAt": started }));
        write("bubbleId:", json!({ "type": 1, "text": "Fix the login form" }));
    }

    fn at(minute: u32) -> String {
        format!("2026-07-14T08:{minute:02}:00.000Z")
    }

    /// Files that the configuration names, then the copies of the application, then the files of a directory. The first one
    /// that tells of a request is the one that a Session is from.
    #[tokio::test]
    async fn every_export_is_read_once_and_in_its_turn() {
        let used = Used::new().await;
        let resolve = |name: &str| used.machine.host.files.resolve(name);
        // The same place, and a third name for it that the application takes for another one. The directory that it goes
        // through is not there.
        let absolute = format!("{}/gone/../one.csv", resolve("").display());
        used.configure(&json!({
            "usageExportDir": "exports",
            "usageExportPaths": ["one.csv", "./one.csv", absolute, absolute],
        }));
        assert_eq!(used.availability(), Availability::NotDetected);
        write(
            &resolve("exports/usage.csv"),
            &export(&[request(0, 1), request(20, 2), request(40, 4)]),
        );
        write(&resolve("exports/usage.txt"), "none");
        assert_eq!(used.availability(), Availability::Detected);
        used.keep("0123456789ab-usage.csv", &export(&[request(20, 2), request(40, 4)]));
        let nonsense = "2026-07-14,one,Included,gpt-5,0,many,0,0,0".to_owned();
        write(&resolve("one.csv"), &export(&[request(40, 4), nonsense]));
        let done = used.run().await.unwrap();
        assert_eq!(done.output_count, 3);
        let told: Vec<_> = done
            .warnings
            .iter()
            .filter_map(|warning| warning.message.as_deref())
            .collect();
        assert_eq!(
            told,
            ["Cursor sessions rejected 2 local records as incomplete or malformed."]
        );

        let store = Connection::open(used.machine.path("store/usage.sqlite")).unwrap();
        let query = "SELECT json_extract(row_json, '$.source.artifactPath') FROM usage_rows
            ORDER BY json_extract(row_json, '$.date')";
        let mut statement = store.prepare(query).unwrap();
        let names = statement.query_map([], |row| row.get::<_, String>(0)).unwrap();
        let names: Vec<_> = names
            .map(|path| Path::new(&path.unwrap()).file_name().unwrap().to_owned())
            .collect();
        assert_eq!(names, ["usage.csv", "0123456789ab-usage.csv", "one.csv"]);
    }

    /// The counters of an export take the place of those that Cursor wrote down, and the requests of nobody go to the
    /// conversation that they were of once it is found.
    #[tokio::test]
    async fn requests_go_to_their_conversations() {
        let used = Used::new().await;
        used.keep("0123456789ab-usage.csv", &export(&[request(0, 5), request(30, 7)]));
        assert_eq!(used.run().await.unwrap().output_count, 2);
        assert_eq!(used.tokens(), [(at(0), 5), (at(30), 7)]);

        let database = used.create();
        begin(&database, "one", 0);
        begin(&database, "two", 30);
        let done = used.run().await.unwrap();
        assert_eq!((done.output_count, done.warnings), (2, Vec::new()));
        assert_eq!(used.tokens(), [("one".to_owned(), 5), ("two".to_owned(), 7)]);

        // Its requests are of nobody again, and count once.
        database
            .execute_batch("DELETE FROM cursorDiskKV WHERE key LIKE '%one%'")
            .unwrap();
        used.run().await.unwrap();
        assert_eq!(used.tokens(), [(at(0), 5), ("two".to_owned(), 7)]);
    }

    #[tokio::test]
    async fn an_export_that_makes_no_sense_changes_nothing() {
        let used = Used::new().await;
        begin(&used.create(), "one", 0);
        used.keep("0123456789ab-usage.csv", &export(&[request(0, 5), request(30, 7)]));
        used.run().await.unwrap();
        let stored = used.tokens();
        used.keep("0123456789ac-usage.csv", "Date,User,Kind,Model,Cost\n");
        assert_eq!(codes(used.run().await), ["parseCursorCsv"]);
        assert_eq!(used.tokens(), stored);
        // Without the database an export would say that nobody made these requests.
        fs::remove_file(used.machine.host.files.resolve(KEPT).join("0123456789ac-usage.csv")).unwrap();
        fs::write(used.database(), "no database").unwrap();
        assert_eq!(codes(used.run().await), ["openDatabase", "cursorCsv.deferred"]);
        assert_eq!(used.tokens(), stored);
    }

    /// Somebody writes the settings while the engine serves.
    #[tokio::test]
    async fn settings_that_make_no_sense_leave_the_source_as_it_was() {
        let used = Used::new().await;
        answer(&used.create(), "one", 5);
        used.run().await.unwrap();
        for (file, operation) in [
            (
                used.machine.host.files.installation_config(),
                Operation::ReadInstallation,
            ),
            (used.machine.path(".config/ai-usage/config.json"), Operation::ReadHome),
        ] {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            for (text, operation) in [
                (&b"{"[..], operation),
                (br#"{ "cursor": { "user": 5 } }"#, operation),
                (b"{ \"a\": \"\xff\" }", Operation::ReadText),
            ] {
                fs::write(&file, text).unwrap();
                assert_eq!(
                    used.run().await,
                    Err(RunFailure::Misconfigured(
                        Cause::new("LocalHistoryError").with_operation(operation.as_str())
                    )),
                    "{}",
                    text.escape_ascii()
                );
            }
            fs::write(&file, "{}").unwrap();
            assert_eq!(used.run().await.unwrap().output_count, 1);
        }
        assert_eq!(used.tokens(), [("one".to_owned(), 5)]);
        // An export that was not there before is read.
        write(&used.machine.path("usage.csv"), &export(&[request(0, 7)]));
        used.configure(&json!({ "usageExportPaths": ["usage.csv"] }));
        assert_eq!(used.run().await.unwrap().output_count, 2);
        assert_eq!(used.tokens(), [(at(0), 7), ("one".to_owned(), 5)]);
    }

    #[tokio::test]
    async fn exports_that_cannot_be_looked_for_are_not_said_to_be_missing() {
        type Hide = fn(&Used);
        let hidden: [(&str, Hide); 4] = [
            ("a file in place of the directory", |used| {
                write(&used.machine.host.files.resolve(KEPT), "");
            }),
            ("another name", |used| used.keep("usage.csv", "")),
            ("a copy that others may read", |used| {
                used.keep("0123456789ab-usage.csv", COLUMNS);
                let copy = used.machine.host.files.resolve(KEPT).join("0123456789ab-usage.csv");
                fs::set_permissions(copy, Permissions::from_mode(0o644)).unwrap();
            }),
            ("a directory that others may read", |used| {
                used.keep("0123456789ab-usage.csv", COLUMNS);
                let directory = used.machine.host.files.resolve(KEPT);
                fs::set_permissions(directory, Permissions::from_mode(0o755)).unwrap();
            }),
        ];
        for (what, hide) in hidden {
            let used = Used::new().await;
            answer(&used.create(), "one", 5);
            hide(&used);
            assert_eq!(used.availability(), Availability::Misconfigured, "{what}");
            let refused = RunFailure::Failed(events::exports_refused());
            assert_eq!(used.run().await, Err(refused), "{what}");
        }
    }

    /// The directory that the empty name stands for is there.
    #[tokio::test]
    async fn an_empty_name_is_no_directory_of_exports() {
        let used = Used::new().await;
        used.configure(&json!({ "usageExportDir": "" }));
        assert_eq!(used.availability(), Availability::NotDetected);
    }

    #[tokio::test]
    async fn the_rules_of_the_configuration_hold() {
        let used = Used::new().await;
        begin(&used.create(), "one", 10);
        used.configure(&json!({
            "clusterGapMs": 120_000,
            "maxSessionSpanMs": 240_000,
            "reconcileWindowMs": 60_000,
            "user": "one@example.com",
        }));
        let of_another = request(11, 1000).replace("one@", "two@");
        let requests = [
            request(8, 1),
            request(9, 2),
            request(14, 4),
            of_another,
            request(15, 8),
            request(17, 16),
            request(20, 32),
        ];
        used.keep("0123456789ab-usage.csv", &export(&requests));
        used.run().await.unwrap();
        let expected = [(at(8), 1), (at(15), 24), (at(20), 32), ("one".to_owned(), 6)];
        assert_eq!(used.tokens(), expected);
    }
}
