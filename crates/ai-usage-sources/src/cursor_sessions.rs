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
//! The exports of its usage that a person can import are not read yet.

mod conversation;
mod folders;
mod reading;

use std::path::{Path, PathBuf};

use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::usage_row::UsageRow;
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use self::conversation::Conversation;
use self::folders::Folders;
use self::reading::Reading;
use crate::foreign_database::{self, Unread};
use crate::input::{HistoryError, go_on};
use crate::known_databases::KnownDatabases;
use crate::warning::CollectionWarning;

/// Of what [`Reading`] holds and of how it is read. Another number makes the next collection read the database. No price is
/// kept.
const CACHE_VERSION: u32 = 1;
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

fn first_of(paths: &[PathBuf]) -> Option<&Path> {
    paths.iter().map(PathBuf::as_path).find(|path| path.exists())
}

/// The rows come in batches, each made when it is asked for.
pub struct CursorCollection {
    /// The worst ones first, since a source shows only some of them.
    pub warnings: Vec<CollectionWarning>,
    conversations: std::vec::IntoIter<Conversation>,
    now: Instant,
}

impl CursorCollection {
    /// How many rows are still to come.
    pub fn row_count(&self) -> usize {
        self.conversations.len()
    }
}

impl Iterator for CursorCollection {
    type Item = Vec<UsageRow>;

    fn next(&mut self) -> Option<Vec<UsageRow>> {
        let conversations = self.conversations.by_ref().take(ROWS_IN_A_BATCH);
        let rows: Vec<UsageRow> = conversations.map(|conversation| conversation.row(self.now)).collect();
        (!rows.is_empty()).then_some(rows)
    }
}

/// Collects every Session of Cursor. It works for as long as it takes, so it belongs on a thread that may wait.
///
/// It fails when it is cancelled, and never otherwise: a database that cannot be read is a warning.
pub fn collect(
    places: &CursorPlaces,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<CursorCollection, HistoryError> {
    let database = places.database();
    // Nothing that is kept depends on the zone of a date, as Cursor writes none.
    let mut known = KnownDatabases::open(&places.cache, CACHE_VERSION, &TimeZone::UTC, database.is_some());
    let mut warnings = Vec::new();
    let mut reading = Reading::default();
    if let Some(database) = database {
        // What failed there may not fail the next time, and nothing of the database tells.
        let is_whole = |reading: &Reading| reading.unread_folders.is_empty();
        match known.reading_of(database, now, is_whole, |path| read(path, places, cancellation)) {
            Ok(found) => reading = found,
            Err(unread) => warnings.push(CollectionWarning {
                operation: unread.operation(),
                detail: format!("the database {}: {unread}", database.display()),
                ..CollectionWarning::default()
            }),
        }
    }
    known.finish(|path| database != Some(path));
    let Reading {
        conversations,
        refused_records,
        folders_beyond,
        unread_folders,
    } = reading;
    warnings.extend(folders_beyond.map(|detail| CollectionWarning {
        operation: "cursor.workspaceStorage",
        detail,
        ..CollectionWarning::default()
    }));
    warnings.extend(unread_folders);
    warnings.extend((refused_records > 0).then(|| CollectionWarning {
        operation: "metricValidation",
        rejected_records: Some(refused_records),
        detail: "records whose counters make no sense".to_owned(),
        ..CollectionWarning::default()
    }));
    // It costs nothing but time.
    warnings.extend(known.warning());
    // Whatever failed, it may have failed for that.
    go_on(cancellation).map_err(|fault| fault.at(&places.cache))?;
    Ok(CursorCollection {
        warnings,
        conversations: conversations.into_iter(),
        now,
    })
}

fn read(database: &Path, places: &CursorPlaces, cancellation: &CancellationToken) -> Result<Reading, Unread> {
    let look = |connection: &_| reading::read(connection, cancellation);
    let records = foreign_database::read(database, cancellation, look)?;
    let folders = match first_of(&places.folders) {
        Some(storage) => Folders::below(storage, cancellation)?,
        None => Folders::default(),
    };
    Ok(records.reading(folders))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use rusqlite::Connection;
    use tempfile::TempDir;

    use super::*;
    use crate::input::HistoryFault;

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
            collect(&self.places, long_after(), cancellation)
        }

        fn collected(&self) -> CursorCollection {
            self.collect(&CancellationToken::new()).unwrap()
        }

        fn operations(&self) -> Vec<&'static str> {
            let warnings = self.collected().warnings.into_iter();
            warnings.map(|warning| warning.operation).collect()
        }

        fn projects(&self) -> Vec<String> {
            self.collected().flatten().map(|row| row.project).collect()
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
        let folders = Folders::below(&home.places.folders[0], &cancellation);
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
        let dates: Vec<_> = home.collected().flatten().map(|row| row.date).collect();
        assert_eq!(dates, [None, Instant::from_ms(8_640_000_000_000_000), None]);
    }

    #[test]
    fn a_cache_that_cannot_be_used_is_told_when_there_was_something_to_read() {
        let home = Home::with_sessions(1);
        fs::create_dir_all(&home.places.cache).unwrap();
        assert_eq!(home.operations(), ["collectionCache.unreadable"]);
        fs::remove_file(home.database()).unwrap();
        assert!(!home.places.exists());
        assert!(home.operations().is_empty());
    }

    #[test]
    fn a_home_without_cursor_stays_as_it_is() {
        let directory = TempDir::new().unwrap();
        let places = CursorPlaces::below(directory.path());
        let found = collect(&places, long_after(), &CancellationToken::new()).unwrap();
        assert_eq!((found.row_count(), found.warnings), (0, Vec::new()));
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    }
}
