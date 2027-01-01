//! The Sessions that Cursor left on this machine. The Rust counterpart of
//! `packages/local-collectors/src/collectors/cursor.ts`.
//!
//! Cursor keeps its conversations in one database, beside much else, and a small one for each folder that it opened says
//! which conversations were held there. Every collection gives every Session. What was read is kept in a cache, and a
//! database that did not change since is not opened, neither its own nor those of the folders.
//!
//! Until February 2026 Cursor kept the tokens of its answers. Of a later conversation it only says when it began, which
//! model was chosen, what it cost and what was asked. Such a Session is told with its usage unavailable.
//!
//! No Session is ever retired: a conversation that is gone may have been deleted, and what it used was used.
//!
//! An export of its usage, which a person asks Cursor for, has a line for each request to a model, with its tokens and its
//! price, and does not say which conversation it was of. Where there is one, its requests are given to the conversations by
//! their dates, and it has the last word on the usage of those.

mod conversation;
mod dates;
mod earlier;
mod exports;
mod folders;
mod reading;
mod reconcile;

use std::path::{Path, PathBuf};

use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::source_turn::{HeldRow, MAX_TURNS_OF_A_ROW, ReproducedRow, TurnRules};
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use self::conversation::Conversation;
use self::earlier::earlier_rows;
use self::exports::{ExportFile, Exports, merged};
use self::folders::Folders;
use self::reading::Reading;
use self::reconcile::{Session, Windows, reconcile};
use crate::foreign_database::{self, Unread};
use crate::input::{HistoryError, HistoryFault, go_on};
use crate::known_databases::KnownDatabases;
use crate::warning::CollectionWarning;

/// Of what [`Reading`] holds and of how it is read. Another number makes the next collection read the database. No price is
/// kept.
const CACHE_VERSION: u32 = 1;
/// Of the way in which the requests of the exports get their keys. The store compares no keys of two versions.
const KEY_VERSION: u32 = 1;
const MINUTE_MS: u64 = 60_000;
/// Little enough for one transaction of the store.
const ROWS_IN_A_BATCH: usize = 500;

/// Where Cursor keeps its databases, on this platform and on the others, and where what was read of them is kept.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CursorPlaces {
    pub conversations: Vec<PathBuf>,
    pub folders: Vec<PathBuf>,
    pub cache: PathBuf,
}

impl CursorPlaces {
    pub fn below(home: &Path) -> Self {
        Self {
            conversations: HarnessPaths::candidates(home, |paths| paths.cursor.state),
            folders: HarnessPaths::candidates(home, |paths| paths.cursor.workspace_storage),
            // Not the file of the TypeScript application, which holds something else.
            cache: home.join(".config/ai-usage/cursor-session-facts-cache.sqlite"),
        }
    }

    /// Whether Cursor was used here.
    pub fn exists(&self) -> bool {
        self.database().is_some()
    }

    /// Only the first one counts.
    fn database(&self) -> Option<&Path> {
        first_of(&self.conversations)
    }
}

/// The files that a person exported, and how their requests become Sessions.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CursorExports {
    /// In the order in which they are read. The first file that tells of a request is the one that counts.
    pub files: Vec<PathBuf>,
    /// Its files are read after them, as the system lists them.
    pub directory: Option<PathBuf>,
    /// Whose requests count, in the export of a team.
    pub user: Option<String>,
    pub rules: ReconcileRules,
}

impl CursorExports {
    /// Whether no export was asked for.
    pub const fn is_empty(&self) -> bool {
        self.files.is_empty() && self.directory.is_none()
    }
}

/// Which conversation a request belongs to.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ReconcileRules {
    /// Two requests of no conversation that are further apart than this belong to two Sessions.
    pub gap_ms: u64,
    /// How long after its beginning a conversation still takes a request.
    pub longest_session_ms: u64,
    /// How long before the beginning that Cursor wrote down it takes one already.
    pub lead_ms: u64,
}

impl Default for ReconcileRules {
    fn default() -> Self {
        Self {
            gap_ms: 5 * MINUTE_MS,
            longest_session_ms: 60 * MINUTE_MS,
            lead_ms: 3 * MINUTE_MS,
        }
    }
}

fn first_of(paths: &[PathBuf]) -> Option<&Path> {
    paths.iter().map(PathBuf::as_path).find(|path| path.exists())
}

/// The rows come in batches, each made when it is asked for.
pub struct CursorCollection {
    /// The worst ones first, since a source shows only some of them.
    pub warnings: Vec<CollectionWarning>,
    /// `None` when no export was used. Then nothing is known of the turns of any row.
    pub turns: Option<TurnRules>,
    /// Rows that a collection before this one gave, and whose requests are in others now.
    pub reproduced: Vec<ReproducedRow>,
    sessions: std::vec::IntoIter<Session>,
    folders: Vec<String>,
    read_at: Instant,
}

impl CursorCollection {
    /// How many rows are still to come.
    pub fn row_count(&self) -> usize {
        self.sessions.len()
    }
}

impl Iterator for CursorCollection {
    type Item = Vec<HeldRow>;

    fn next(&mut self) -> Option<Vec<HeldRow>> {
        let sessions = self.sessions.by_ref().take(ROWS_IN_A_BATCH);
        let rows: Vec<HeldRow> = sessions
            .map(|session| session.held_row(&self.folders, self.read_at))
            .collect();
        (!rows.is_empty()).then_some(rows)
    }
}

impl CursorCollection {
    /// Of which nothing is known but what the database says.
    fn of(conversations: Vec<Conversation>, read_at: Instant) -> Self {
        let sessions: Vec<Session> = conversations.into_iter().map(Session::Conversation).collect();
        Self {
            warnings: Vec::new(),
            turns: None,
            reproduced: Vec::new(),
            sessions: sessions.into_iter(),
            folders: Vec::new(),
            read_at,
        }
    }

    /// Gives them the requests of these exports, and makes Sessions of the others.
    fn with_requests(
        conversations: Vec<Conversation>,
        files: &[ExportFile],
        rules: ReconcileRules,
        read_at: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryFault> {
        let windows = Windows::of(&conversations, rules);
        let requests = merged(files.iter().map(|file| file.turns.as_slice()));
        let sessions = reconcile(conversations, requests, &windows, rules, cancellation)?;
        let mut warnings = Vec::new();
        let of_nobody = sessions.iter().filter_map(Session::of_nobody);
        let reproduced = earlier_rows(files, of_nobody, &windows, rules, read_at, cancellation);
        let reproduced = reproduced.unwrap_or_else(|skipped| {
            warnings.push(skipped);
            Vec::new()
        });
        let without_turns = sessions.iter().filter(|session| session.has_too_many_turns()).count();
        warnings.extend((without_turns > 0).then(|| CollectionWarning {
            operation: "cursorCsv.sourceTurnsSkipped",
            rejected_records: u64::try_from(without_turns).ok(),
            detail: format!("Sessions of more than {MAX_TURNS_OF_A_ROW} requests"),
            ..CollectionWarning::default()
        }));
        Ok(Self {
            warnings,
            turns: Some(TurnRules {
                key_version: KEY_VERSION,
                lead_ms: rules.lead_ms,
            }),
            reproduced,
            sessions: sessions.into_iter(),
            folders: Vec::new(),
            read_at,
        })
    }
}

/// What the exports of a collection tell.
#[derive(Default)]
struct Requests {
    /// `None` when nothing is to be done with them: no export was asked for, or it has to wait.
    files: Option<Vec<ExportFile>>,
    refused_lines: u64,
    warnings: Vec<CollectionWarning>,
}

fn requests_of(
    exports: &CursorExports,
    zone: &TimeZone,
    is_database_read: bool,
    cancellation: &CancellationToken,
) -> Requests {
    if exports.is_empty() {
        return Requests::default();
    }
    let Exports {
        files,
        missing,
        refused_lines,
    } = match Exports::read(exports, zone, cancellation) {
        Ok(found) => found,
        Err(unusable) => {
            return Requests {
                warnings: vec![unusable],
                ..Requests::default()
            };
        }
    };
    let missing = missing.iter().map(|path| CollectionWarning {
        operation: "cursorCsv.input",
        detail: format!("the exports of Cursor: {} does not exist", path.display()),
        ..CollectionWarning::default()
    });
    let mut warnings: Vec<CollectionWarning> = missing.collect();
    // Each request would become a Session of nobody, beside the one in the store that has it.
    warnings.extend((!is_database_read).then(|| CollectionWarning {
        operation: "cursorCsv.deferred",
        detail: "the exports of Cursor wait for its database".to_owned(),
        ..CollectionWarning::default()
    }));
    Requests {
        files: is_database_read.then_some(files),
        refused_lines,
        warnings,
    }
}

/// Collects every Session of Cursor. A date of an export that names no zone is one of `zone`. It works for as long as it
/// takes, so it belongs on a thread that may wait.
///
/// It fails when it is cancelled, and never otherwise: a database or an export that cannot be read is a warning.
pub fn collect(
    places: &CursorPlaces,
    exports: &CursorExports,
    zone: &TimeZone,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<CursorCollection, HistoryError> {
    let database = places.database();
    // Nothing that is kept depends on the zone of a date, as Cursor writes none.
    let mut known = KnownDatabases::open(&places.cache, CACHE_VERSION, &TimeZone::UTC, database.is_some());
    let mut warnings = Vec::new();
    let mut reading = Some(Reading::of_nothing(now));
    if let Some(database) = database {
        // What failed there may not fail the next time, and nothing of the database tells.
        let is_whole = |reading: &Reading| reading.unread_folders.is_empty();
        reading = match known.reading_of(database, now, is_whole, |path| read(path, places, now, cancellation)) {
            Ok(found) => Some(found),
            Err(unread) => {
                warnings.push(CollectionWarning {
                    operation: unread.operation(),
                    detail: format!("the database {}: {unread}", database.display()),
                    ..CollectionWarning::default()
                });
                None
            }
        };
    }
    let is_database_read = reading.is_some();
    // A database that cannot be read says nothing of the one before it, which may be the one to read again.
    known.finish(|path| is_database_read && database != Some(path));
    let Reading {
        at: read_at,
        conversations,
        folders,
        mut refused_records,
        folders_beyond,
        unread_folders,
    } = reading.unwrap_or_else(|| Reading::of_nothing(now));
    warnings.extend(folders_beyond.map(|detail| CollectionWarning {
        operation: "cursor.workspaceStorage",
        detail,
        ..CollectionWarning::default()
    }));
    warnings.extend(unread_folders);
    let requests = requests_of(exports, zone, is_database_read, cancellation);
    refused_records += requests.refused_lines;
    warnings.extend(requests.warnings);
    let collection = match requests.files {
        None => CursorCollection::of(conversations, read_at),
        Some(files) => CursorCollection::with_requests(conversations, &files, exports.rules, read_at, cancellation)
            .map_err(|fault| fault.at(&places.cache))?,
    };
    warnings.extend(collection.warnings);
    warnings.extend((refused_records > 0).then(|| CollectionWarning {
        operation: "metricValidation",
        rejected_records: Some(refused_records),
        detail: "records whose counters make no sense".to_owned(),
        ..CollectionWarning::default()
    }));
    // It costs nothing but time.
    warnings.extend(known.warning().filter(|_| is_database_read));
    // Whatever failed, it may have failed for that.
    go_on(cancellation).map_err(|fault| fault.at(&places.cache))?;
    Ok(CursorCollection {
        warnings,
        folders,
        ..collection
    })
}

fn read(
    database: &Path,
    places: &CursorPlaces,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<Reading, Unread> {
    let look = |connection: &_| reading::read(connection, cancellation);
    let records = foreign_database::read(database, cancellation, look)?;
    let folders = match first_of(&places.folders) {
        Some(storage) => Folders::below(storage, &|id| records.has(id), cancellation)?,
        None => Folders::default(),
    };
    Ok(records.reading(folders, now))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use rusqlite::Connection;
    use tempfile::TempDir;

    use super::*;

    /// The databases of the tests are written now, and what was read of them is to be kept.
    fn long_after() -> Instant {
        Instant::from_ms(4_102_444_800_000).unwrap()
    }

    struct Home {
        _directory: TempDir,
        places: CursorPlaces,
    }

    impl Home {
        fn with_sessions(count: usize) -> Self {
            let directory = TempDir::new().unwrap();
            let places = CursorPlaces::below(directory.path());
            let home = Self {
                _directory: directory,
                places,
            };
            home.write(&format!(
                r#"CREATE TABLE cursorDiskKV (key, value);
                WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {count})
                INSERT INTO cursorDiskKV SELECT printf('bubbleId:s%05d:a', i), '{{"tokenCount":{{"inputTokens":1}}}}'
                FROM n;"#
            ));
            home
        }

        fn database(&self) -> &Path {
            &self.places.conversations[0]
        }

        fn write(&self, statements: &str) {
            Self::write_to(self.database(), statements);
        }

        fn write_to(path: &Path, statements: &str) {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            Connection::open(path).unwrap().execute_batch(statements).unwrap();
        }

        /// A folder of this name, in which this conversation was held.
        fn open_folder(&self, name: &str, conversation: &str) -> PathBuf {
            let folder = self.places.folders[0].join(name);
            let list = format!(r#"{{"allComposers":[{{"composerId":"{conversation}"}}]}}"#);
            Self::write_to(
                &folder.join("state.vscdb"),
                &format!(
                    "CREATE TABLE ItemTable (key, value);
                    INSERT INTO ItemTable VALUES ('composer.composerData', '{list}');"
                ),
            );
            fs::write(
                folder.join("workspace.json"),
                format!(r#"{{"folder":"file:///work/{name}"}}"#),
            )
            .unwrap();
            folder
        }

        fn collect(&self, cancellation: &CancellationToken) -> Result<CursorCollection, HistoryError> {
            let exports = CursorExports::default();
            collect(&self.places, &exports, &TimeZone::UTC, long_after(), cancellation)
        }

        /// The price of its only Session, collected so many hours after the moment of the other tests.
        fn price_after(&self, hours: i64) -> f64 {
            let now = Instant::from_ms(long_after().ms() + hours * 3_600_000).unwrap();
            let exports = CursorExports::default();
            let found = collect(&self.places, &exports, &TimeZone::UTC, now, &CancellationToken::new());
            found.unwrap().flatten().next().unwrap().row.cost_approx
        }

        /// With an export of so many requests of one token, a millisecond after each other.
        fn collected_with_export(&self, requests: usize, note: &str) -> CursorCollection {
            let path = self.database().with_file_name("a.csv");
            let columns = "Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost,Note";
            let mut text = format!("{columns}\n");
            for index in 0..requests {
                let (minute, second, millisecond) = (index / 60_000, index / 1000 % 60, index % 1000);
                let date = format!("2026-07-14T08:{minute:02}:{second:02}.{millisecond:03}Z");
                text.push_str(&format!("{date},u,Included,gpt-5,0,1,0,0,0,{note}\n"));
            }
            fs::write(&path, text).unwrap();
            let exports = CursorExports {
                files: vec![path],
                ..CursorExports::default()
            };
            collect(
                &self.places,
                &exports,
                &TimeZone::UTC,
                long_after(),
                &CancellationToken::new(),
            )
            .unwrap()
        }

        fn collected(&self) -> CursorCollection {
            self.collect(&CancellationToken::new()).unwrap()
        }

        fn operations(&self) -> Vec<&'static str> {
            let warnings = self.collected().warnings.into_iter();
            warnings.map(|warning| warning.operation).collect()
        }

        fn projects(&self) -> Vec<String> {
            self.collected().flatten().map(|held| held.row.project).collect()
        }
    }

    #[test]
    fn rows_come_in_batches() {
        let mut found = Home::with_sessions(ROWS_IN_A_BATCH + 1).collected();
        assert_eq!(found.row_count(), ROWS_IN_A_BATCH + 1);
        assert_eq!(found.next().unwrap().len(), ROWS_IN_A_BATCH);
        assert_eq!(found.row_count(), 1);
        assert_eq!(found.next().unwrap().len(), 1);
        assert!(found.next().is_none());
    }

    /// The application takes in 64 MiB, and a line of it may have 32.
    #[test]
    fn a_large_export_of_long_lines_is_read_whole() {
        const LINES: usize = 33;
        let home = Home::with_sessions(1);
        let found = home.collected_with_export(LINES, &"a".repeat(1 << 20));
        assert!(found.warnings.is_empty());
        let tokens = found.flatten().map(|held| held.row.tok_in);
        // One of them is of the conversation.
        assert_eq!(tokens.sum::<u64>(), 1 + LINES as u64);
    }

    #[test]
    fn as_many_requests_as_the_store_remembers_of_a_row_are_told() {
        for (count, told, warnings) in [
            (MAX_TURNS_OF_A_ROW, MAX_TURNS_OF_A_ROW, 0),
            (MAX_TURNS_OF_A_ROW + 1, 0, 1),
        ] {
            let found = Home::with_sessions(1).collected_with_export(count, "");
            assert_eq!(found.warnings.len(), warnings);
            // The one of the conversation comes first.
            let HeldRow { row, turns } = found.flatten().last().unwrap();
            assert_eq!((row.calls, turns.len()), (count as u64, told));
        }
    }

    #[test]
    fn whoever_cancels_gets_nothing() {
        let home = Home::with_sessions(1);
        home.open_folder("one", "s00001");
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        let stopped = |home: &Home| {
            let error = home.collect(&cancellation).err();
            error.is_some_and(|error| matches!(error.fault, HistoryFault::Cancelled))
        };
        assert!(stopped(&home));
        // Also when nothing has to be read, and when there is nothing.
        assert_eq!(home.collected().row_count(), 1);
        assert!(stopped(&home));
        fs::remove_file(home.database()).unwrap();
        assert!(stopped(&home));

        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE cursorDiskKV (key, value); INSERT INTO cursorDiskKV VALUES ('bubbleId:a', '');",
            )
            .unwrap();
        assert!(matches!(
            reading::read(&connection, &cancellation),
            Err(Unread::Cancelled)
        ));
        let folders = Folders::below(&home.places.folders[0], &|_| true, &cancellation);
        assert!(matches!(folders, Err(Unread::Cancelled)));
    }

    /// An exclusive lock is one that no reader gets past.
    #[test]
    fn a_database_that_did_not_change_is_not_opened() {
        let home = Home::with_sessions(2);
        let folder = home.open_folder("one", "s00001");
        let writer = Connection::open(home.database()).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(home.operations(), ["openDatabase"]);
        writer.execute_batch("ROLLBACK").unwrap();
        assert_eq!(home.projects(), ["one", ""]);
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        // Those of the folders are not looked at either.
        fs::write(folder.join("state.vscdb"), "no database").unwrap();
        let found = home.collected();
        assert_eq!((found.row_count(), found.warnings.as_slice()), (2, [].as_slice()));
        assert_eq!(home.projects(), ["one", ""]);
    }

    /// A database that somebody copied from another platform may be broken, and be gone again.
    #[test]
    fn a_database_that_cannot_be_read_does_not_push_out_the_other_one() {
        let home = Home::with_sessions(2);
        let [first, second, ..] = home.places.conversations.as_slice() else {
            unreachable!("Cursor is looked for on each platform");
        };
        fs::create_dir_all(second.parent().unwrap()).unwrap();
        fs::rename(first, second).unwrap();
        assert_eq!(home.collected().row_count(), 2);
        fs::write(first, "no database").unwrap();
        assert_eq!(home.operations(), ["openDatabase"]);
        fs::remove_file(first).unwrap();
        let writer = Connection::open(second).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let found = home.collected();
        assert_eq!((found.row_count(), found.warnings.as_slice()), (2, [].as_slice()));
        // One that was read takes its place.
        writer.execute_batch("ROLLBACK").unwrap();
        home.write("CREATE TABLE cursorDiskKV (key, value);");
        assert_eq!(home.collected().row_count(), 0);
        fs::remove_file(first).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(home.operations(), ["openDatabase"]);
    }

    /// Nobody knows when it was held, and this model costs twice as much at some hours.
    #[test]
    fn a_conversation_without_a_date_keeps_its_first_price() {
        let undated = || {
            let home = Home::with_sessions(1);
            home.write(
                r#"INSERT INTO cursorDiskKV VALUES
                ('composerData:s00001', '{"modelConfig":{"modelName":"deepseek-flash"}}'),
                ('bubbleId:s00001:b', '{"tokenCount":{"inputTokens":999999}}');"#,
            );
            home
        };
        let (at_the_peak, later) = (undated(), undated());
        let (peak_price, price) = (at_the_peak.price_after(6), later.price_after(10));
        assert!(peak_price > price, "{peak_price} {price}");
        assert_eq!(at_the_peak.price_after(10).to_bits(), peak_price.to_bits());
        assert_eq!(later.price_after(6).to_bits(), price.to_bits());
        // It is read again, and priced as of now.
        at_the_peak.write("CREATE TABLE other (value)");
        assert_eq!(at_the_peak.price_after(10).to_bits(), price.to_bits());
    }

    /// The path of a folder can be long, and its list can name every conversation that there ever was.
    #[test]
    fn a_folder_is_kept_once_and_only_for_known_conversations() {
        let home = Home::with_sessions(3);
        home.open_folder("a", "none");
        home.open_folder("b", "s00001");
        let list = r#"{"allComposers":[{"composerId":"s00001"},{"composerId":"s00002"},{"composerId":"s00003"}]}"#;
        Home::write_to(
            &home.open_folder("c", "s00002").join("state.vscdb"),
            &format!("UPDATE ItemTable SET value = '{list}';"),
        );
        let found = home.collected();
        assert_eq!(found.folders, ["/work/b", "/work/c"]);
        let projects: Vec<_> = found.flatten().map(|held| held.row.project).collect();
        assert_eq!(projects, ["b", "c", "c"]);
    }

    #[test]
    fn a_folder_that_could_not_be_read_is_tried_again() {
        let home = Home::with_sessions(1);
        let folder = home.open_folder("one", "s00001");
        let (list, away) = (folder.join("state.vscdb"), folder.join("away"));
        fs::rename(&list, &away).unwrap();
        fs::write(&list, "no database").unwrap();
        assert_eq!(home.operations(), ["openDatabase"]);
        assert_eq!(home.projects(), [""]);
        fs::rename(&away, &list).unwrap();
        assert_eq!(home.operations(), Vec::<&str>::new());
        assert_eq!(home.projects(), ["one"]);
    }

    #[test]
    fn no_more_than_512_folders_are_looked_at() {
        let home = Home::with_sessions(1);
        home.open_folder("x", "s00001");
        for index in 0..511 {
            fs::create_dir(home.places.folders[0].join(format!("{index:03}"))).unwrap();
        }
        // They are no folders.
        fs::write(home.places.folders[0].join("000 file"), "").unwrap();
        symlink("x", home.places.folders[0].join("000 link")).unwrap();
        assert_eq!((home.operations(), home.projects()), (vec![], vec!["x".to_owned()]));
        fs::create_dir(home.places.folders[0].join("more")).unwrap();
        home.write("CREATE TABLE other (value)");
        let expected = (vec!["cursor.workspaceStorage"], vec![String::new()]);
        assert_eq!((home.operations(), home.projects()), expected);
        // It is told again when nothing is read.
        assert_eq!((home.operations(), home.projects()), expected);
    }

    /// The TypeScript application fails when it stores such a row, and does not find it in its cache the next time.
    #[test]
    fn a_moment_past_the_last_date_is_none() {
        let home = Home::with_sessions(1);
        let record = |id, start: u64| {
            format!(
                r#"INSERT INTO cursorDiskKV VALUES ('composerData:{id}', '{{"createdAt":{start}}}'),
                ('bubbleId:{id}:q', '{{"type":1}}');"#
            )
        };
        home.write(&record("last", 8_640_000_000_000_000));
        home.write(&record("later", 8_640_000_000_000_001));
        let dates: Vec<_> = home.collected().flatten().map(|held| held.row.date).collect();
        assert_eq!(dates, [None, Instant::from_ms(8_640_000_000_000_000), None]);
    }

    #[test]
    fn a_cache_that_cannot_be_used_is_told_when_there_was_something_to_read() {
        let home = Home::with_sessions(1);
        fs::create_dir_all(&home.places.cache).unwrap();
        assert_eq!(home.operations(), ["collectionCache.unreadable"]);
        // It has nothing to do with a database that cannot be read.
        fs::write(home.database(), "no database").unwrap();
        assert_eq!(home.operations(), ["openDatabase"]);
        fs::remove_file(home.database()).unwrap();
        assert!(!home.places.exists());
        assert!(home.operations().is_empty());
    }

    #[test]
    fn a_home_without_cursor_stays_as_it_is() {
        let directory = TempDir::new().unwrap();
        let places = CursorPlaces::below(directory.path());
        let exports = CursorExports::default();
        let found = collect(
            &places,
            &exports,
            &TimeZone::UTC,
            long_after(),
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!((found.row_count(), found.warnings), (0, Vec::new()));
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    }
}
