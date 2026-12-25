//! The Sessions of Cursor, from the databases that it keeps on this machine.
//!
//! An export of its usage says more than they do, and is not read yet. Where there is one, the source says that it leaves
//! Cursor out, as a Session without it would be another one.

use std::io;
use std::path::Path;
use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::paths::resolve_from;
use ai_usage_control::source_control::Availability;
use ai_usage_domain::instant::Instant;
use ai_usage_sources::cursor_sessions::{self, CursorCollection, CursorPlaces};
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::session_rows::{Collected, Memory, collect};
use super::{Detection, Host, Lane, Run, RunFailure, RunResult, Source};
use crate::events;

const SOURCE: SourceId = SourceId::CursorSessions;
/// Entries of the directory in which the application keeps exports of Cursor.
const MOST_EXPORTS: usize = 4096;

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

    /// Whether an export is there: where the configuration says, or one that the application keeps. It fails when that cannot
    /// be told.
    fn has_export(&self) -> Result<bool, RunFailure> {
        let files = &self.host.files;
        let settings = files.read_effective()?;
        let has_kept_one = has_export(&files.resolve(".ai-usage/cursor-exports"))
            .map_err(|_| RunFailure::Failed(events::exports_refused()))?;
        let settings = settings.cursor.unwrap_or_default();
        let directory = settings.usage_export_dir.filter(|directory| !directory.is_empty());
        let mut configured = settings.usage_export_paths.into_iter().flatten().chain(directory);
        // As it is written: a directory before a `..` need not be there.
        let is_there = |path: String| resolve_from(Path::new("/"), &files.resolve(&path)).exists();
        Ok(has_kept_one || configured.any(is_there))
    }

    /// `None` when there is nothing to read any more, or an export.
    fn read(
        &self,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Option<Collected<CursorCollection>>, RunFailure> {
        if self.has_export()? || !self.places.exists() {
            return Ok(None);
        }
        let mut collection = cursor_sessions::collect(&self.places, now, cancellation)?;
        Ok(Some(Collected {
            row_count: collection.row_count(),
            harness_key: "cursor",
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
        match self.has_export() {
            Err(_) => Detection::with(Availability::Misconfigured),
            Ok(true) => Detection::with(Availability::Unsupported),
            Ok(false) => Detection::of(self.places.exists()),
        }
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

/// Whether the application keeps an export in its `directory`, which it makes for the first one. An import that was killed
/// leaves another file there. An export with a name that the application did not give is not one to leave out in silence.
fn has_export(directory: &Path) -> io::Result<bool> {
    let kept = match directory.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        kept => kept?,
    };
    // The application makes no link.
    if !kept.is_dir() {
        return Err(io::ErrorKind::NotADirectory.into());
    }
    let mut has_export = false;
    for (index, entry) in directory.read_dir()?.enumerate() {
        let name = entry?.file_name();
        if index == MOST_EXPORTS {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if let Some((name, extension)) = name.as_encoded_bytes().split_last_chunk::<4>()
            && extension.eq_ignore_ascii_case(b".csv")
        {
            if !is_name_of_export(name) {
                return Err(io::ErrorKind::InvalidFilename.into());
            }
            has_export = true;
        }
    }
    Ok(has_export)
}

/// The digest of an export, or the start of it and the name that the file had.
fn is_name_of_export(name: &[u8]) -> bool {
    let is_digest = |digest: &[u8]| digest.iter().all(u8::is_ascii_hexdigit);
    let is_plain = |byte: &u8| byte.is_ascii_alphanumeric() || b"._-".contains(byte);
    match name.split_at_checked(12) {
        Some((digest, [b'-', name @ ..])) => is_digest(digest) && !name.is_empty() && name.iter().all(is_plain),
        _ => name.len() == 64 && is_digest(name),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::PathBuf;

    use rusqlite::Connection;
    use serde_json::json;

    use ai_usage_config::error::Operation;
    use ai_usage_platform::event_log::Cause;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};

    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789ABCDEF";

    fn write(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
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

    /// The Sessions of the database would be stored with less than the export says of them.
    #[tokio::test]
    async fn cursor_is_left_out_where_an_export_is() {
        for input in [
            ".ai-usage/cursor-exports/0123456789aB-usage_2.of-May.CSV",
            &format!(".ai-usage/cursor-exports/{DIGEST}.csv"),
            "exports/usage.csv",
            "one.csv",
            "two.csv",
        ] {
            let used = Used::new().await;
            answer(&used.create(), "one", 5);
            // The directory that this one goes through is not there.
            let roundabout = used.machine.path("gone/../two.csv");
            let paths = json!(["one.csv", roundabout]);
            let exports = json!({ "cursor": { "usageExportDir": "exports", "usageExportPaths": paths } });
            fs::write(used.machine.host.files.installation_config(), exports.to_string()).unwrap();
            // An import was killed.
            write(&used.machine.path(".ai-usage/cursor-exports/.cursor-1-one.tmp"));
            assert_eq!(used.availability(), Availability::Detected);
            write(&used.machine.path(input));
            assert_eq!(used.availability(), Availability::Unsupported, "{input}");
            assert_eq!(used.run().await, Err(RunFailure::INPUT_GONE));
            assert_eq!(used.stored(), []);
        }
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
        let kept = used.machine.path(".ai-usage/cursor-exports");
        write(&kept);
        assert_eq!(used.run().await, Err(RunFailure::Failed(events::exports_refused())));
        fs::remove_file(kept).unwrap();
        assert_eq!(used.run().await.unwrap().output_count, 1);
        assert_eq!(used.stored(), [("one".to_owned(), 5)]);
    }

    #[tokio::test]
    async fn exports_that_cannot_be_looked_for_are_not_said_to_be_missing() {
        type Hide = fn(&Path);
        let hidden: [(&str, Hide); 8] = [
            ("ai-usage.config.json", |path| fs::write(path, "{").unwrap()),
            (".ai-usage/cursor-exports", |path| {
                write(&path.join(format!("{DIGEST}.csv")));
                write(&path.join("usage.csv"));
            }),
            (".ai-usage/cursor-exports", |path| {
                write(&path.join("0123456789ab-.csv"));
            }),
            (".ai-usage/cursor-exports", |path| {
                for index in 0..=MOST_EXPORTS {
                    write(&path.join(format!(".cursor-{index}.tmp")));
                }
            }),
            (".ai-usage/cursor-exports", |path| {
                write(&path.join(format!("{DIGEST}.csv")));
                fs::set_permissions(path, fs::Permissions::from_mode(0o000)).unwrap();
            }),
            (".ai-usage/cursor-exports", |path| symlink("nowhere", path).unwrap()),
            (".ai-usage/cursor-exports", write),
            (".ai-usage", write),
        ];
        for (name, hide) in hidden {
            let used = Used::new().await;
            answer(&used.create(), "one", 5);
            let path = used.machine.host.files.resolve(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            hide(&path);
            let found = used.availability();
            if path.is_dir() {
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            }
            assert_eq!(found, Availability::Misconfigured, "{name}");
        }
    }

    #[test]
    fn an_export_has_the_name_that_the_application_gave_it() {
        for (name, is_one) in [
            (DIGEST, true),
            (DIGEST.trim_start_matches('0'), false),
            (&format!("{DIGEST}0"), false),
            (&DIGEST.replace('f', "g"), false),
            ("0123456789ab-a", true),
            ("0123456789ab-A.b_c-0", true),
            ("0123456789ab-", false),
            ("0123456789ab-a b", false),
            ("0123456789ab-é", false),
            ("0123456789ag-a", false),
            ("0123456789a-ab", false),
            ("0123456789ab", false),
            ("", false),
        ] {
            assert_eq!(is_name_of_export(name.as_bytes()), is_one, "{name}");
        }
    }

    /// The directory that the empty name stands for is there.
    #[tokio::test]
    async fn an_empty_name_is_no_directory_of_exports() {
        let used = Used::new().await;
        fs::write(
            used.machine.host.files.installation_config(),
            json!({ "cursor": { "usageExportDir": "" } }).to_string(),
        )
        .unwrap();
        assert_eq!(used.availability(), Availability::NotDetected);
    }
}
