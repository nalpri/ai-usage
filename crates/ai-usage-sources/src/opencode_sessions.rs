//! The Sessions that OpenCode left on this machine. The Rust counterpart of
//! `packages/local-collectors/src/collectors/opencode.ts` and of what it reads with.
//!
//! OpenCode keeps all its Sessions in one database, and those of its stable release may be in a second one. Every
//! collection gives every Session. What was read of a database is kept in a cache, and one that did not change since is not
//! opened, unless it was read within a minute of its last writing: a commit may be missing then, so it is read again.
//!
//! One that cannot be read is told, unless it is as it was when it was read: what is kept of it counts then. The Sessions
//! that no other database has keep the rows they have. Another one that has them decides alone, and can retire them.
//!
//! What it says of Skills has no place in the store yet, so it is not read.

mod fields;
mod layout;
mod reading;
mod repository;
mod session;
mod work;

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::usage_row::UsageRow;
use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use self::reading::{Reading, UnknownTypes};
use self::repository::versions_of;
use self::session::Session;
use crate::cache::{CacheTrouble, FileCache, Method};
use crate::foreign_database::{self, Files, Unread};
use crate::input::{HistoryError, Stamp, go_on};
use crate::jsonl::ReadLimits;
use crate::local_git::Repositories;
use crate::warning::CollectionWarning;

/// Of what [`CachedDatabase`] holds and of how it is read. Another number makes the next collection read every database.
///
/// What is kept has its price, so another price needs another number too.
const CACHE_VERSION: u32 = 2;
/// Little enough for one transaction of the store.
const ROWS_IN_A_BATCH: usize = 500;

/// Where OpenCode keeps its databases, on this platform and on the others, and where what was read of them is kept.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpencodePlaces {
    pub live: Vec<PathBuf>,
    pub stable: Vec<PathBuf>,
    pub cache: PathBuf,
}

impl OpencodePlaces {
    pub fn below(home: &Path) -> Self {
        Self {
            live: HarnessPaths::candidates(home, |paths| paths.opencode.live),
            stable: HarnessPaths::candidates(home, |paths| paths.opencode.stable),
            // Not the file of the TypeScript application, which holds something else.
            cache: home.join(".config/ai-usage/opencode-session-facts-cache.sqlite"),
        }
    }

    /// Whether OpenCode was used here.
    pub fn exists(&self) -> bool {
        self.databases().any(|(_, path)| path.exists())
    }

    /// A Session that is in several of them is taken from the first one that has it.
    fn databases(&self) -> impl Iterator<Item = (&'static str, &Path)> {
        let live = self.live.iter().map(|path| ("live", path.as_path()));
        live.chain(self.stable.iter().map(|path| ("stable", path.as_path())))
    }
}

/// The rows come in batches, each made when it is asked for.
pub struct OpencodeCollection {
    /// The Sessions whose work another harness counts. Their rows are to be retired.
    pub retired_session_ids: Vec<String>,
    /// The worst ones first, since a source shows only some of them.
    pub warnings: Vec<CollectionWarning>,
    sessions: std::vec::IntoIter<Session>,
    repositories: Repositories,
    now: Instant,
}

impl OpencodeCollection {
    /// How many rows are still to come.
    pub fn row_count(&self) -> usize {
        self.sessions.len()
    }
}

impl Iterator for OpencodeCollection {
    type Item = Vec<UsageRow>;

    fn next(&mut self) -> Option<Vec<UsageRow>> {
        let sessions = self.sessions.by_ref().take(ROWS_IN_A_BATCH);
        let rows = sessions.map(|session| {
            let repository = session.folder().and_then(|folder| self.repositories.of(folder));
            let versions = repository.map(|repository| versions_of(&repository));
            session.row(versions, self.now)
        });
        let rows: Vec<UsageRow> = rows.collect();
        (!rows.is_empty()).then_some(rows)
    }
}

/// What is kept of a database until it changes.
#[derive(Deserialize, Serialize)]
struct CachedDatabase {
    /// The log beside it, which changes without it.
    log: Option<(u64, i64, i64, u64)>,
    /// Whether nobody had written to it lately. Otherwise the last thing that was written may be missing in the reading,
    /// which counts only while the database cannot be read then.
    is_settled: bool,
    reading: Reading,
}

/// Collects every Session of OpenCode. It works for as long as it takes, so it belongs on a thread that may wait.
///
/// It fails when it is cancelled, and never otherwise: a database that cannot be read is a warning. What it read until then
/// is kept for the next time.
pub fn collect(
    places: &OpencodePlaces,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<OpencodeCollection, HistoryError> {
    let zone = TimeZone::system();
    let pass = Pass::over(places, now, &zone, cancellation)?;
    pass.collection(places, now, cancellation)
}

/// All that was read of the databases, before anything is made of it.
#[derive(Default)]
struct Pass {
    ids: HashSet<String>,
    sessions: Vec<Session>,
    of_another_harness: HashSet<String>,
    unread: Vec<CollectionWarning>,
    refused_records: u64,
    unknown: UnknownTypes,
    cache_trouble: Option<CacheTrouble>,
}

impl Pass {
    fn over(
        places: &OpencodePlaces,
        now: Instant,
        zone: &TimeZone,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryError> {
        let mut pass = Self::default();
        let databases: Vec<(&str, &Path)> = places.databases().filter(|(_, path)| path.exists()).collect();
        // A database has none of these limits.
        let limits = ReadLimits {
            file_bytes: 0,
            archive_content_bytes: 0,
            record_bytes: 0,
        };
        let method = Method::new(CACHE_VERSION, limits, zone);
        let mut cache = if databases.is_empty() {
            FileCache::unused(method)
        } else {
            FileCache::open(&places.cache, method)
        };
        for (kind, path) in &databases {
            go_on(cancellation).map_err(|fault| fault.at(path))?;
            let reading = reading_of(path, &mut cache, now, |path| {
                let records = foreign_database::read(path, cancellation, |connection| reading::read(connection, zone))?;
                records.reading(now, cancellation)
            });
            // Whatever failed, it may have failed for that.
            go_on(cancellation).map_err(|fault| {
                cache.save();
                fault.at(path)
            })?;
            match reading {
                Ok(reading) => pass.add(reading),
                Err(unread) => pass.unread.push(CollectionWarning {
                    operation: unread.operation(),
                    detail: format!("the {kind} database {}: {unread}", path.display()),
                    ..CollectionWarning::default()
                }),
            }
        }
        cache.finish(|path| databases.iter().all(|(_, database)| *database != path));
        pass.cache_trouble = cache.trouble();
        Ok(pass)
    }

    fn add(&mut self, reading: Reading) {
        let Reading {
            sessions,
            of_another_harness,
            refused_records,
            unknown,
        } = reading;
        let of_no_other = |session: &Session| session.id.is_empty() || self.ids.insert(session.id.clone());
        self.sessions.extend(sessions.into_iter().filter(of_no_other));
        self.of_another_harness.extend(of_another_harness);
        self.refused_records = self.refused_records.saturating_add(refused_records);
        self.unknown.add(unknown);
    }

    /// Whoever cancels it gets nothing, however far it came: the Sessions to retire are not to be retired then.
    fn collection(
        self,
        places: &OpencodePlaces,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<OpencodeCollection, HistoryError> {
        let warnings = self.warnings();
        let Self {
            ids,
            sessions,
            of_another_harness,
            ..
        } = self;
        let is_wanted = || go_on(cancellation).map_err(|fault| fault.at(&places.cache));
        let mut repositories = Repositories::default();
        for folder in sessions.iter().filter_map(Session::folder) {
            // A folder may be slow to look at.
            is_wanted()?;
            repositories.of(folder);
        }
        // One database may have work of a Session that is all of another harness in the other.
        let mut retired_session_ids: Vec<String> =
            of_another_harness.into_iter().filter(|id| !ids.contains(id)).collect();
        retired_session_ids.sort_unstable_by(|left, right| utf16_order(left, right));
        is_wanted()?;
        Ok(OpencodeCollection {
            retired_session_ids,
            warnings,
            sessions: sessions.into_iter(),
            repositories,
            now,
        })
    }

    /// What is missing comes first, then what was dropped, and last what costs nothing but time.
    fn warnings(&self) -> Vec<CollectionWarning> {
        let rejected = |operation, records: u64, detail: String| {
            (records > 0).then(|| CollectionWarning {
                operation,
                rejected_records: Some(records),
                detail,
                ..CollectionWarning::default()
            })
        };
        let refused = "records that cannot be read, or whose counters make no sense";
        let cache = self.cache_trouble.map(|trouble| CollectionWarning {
            operation: if trouble == CacheTrouble::Unreadable {
                "collectionCache.unreadable"
            } else {
                "collectionCache.unwritable"
            },
            detail: "every database may be read again".to_owned(),
            ..CollectionWarning::default()
        });
        let unknown = format!("of types that are not known: {}", self.unknown.names.join(", "));
        let others = [
            rejected("metricValidation", self.refused_records, refused.to_owned()),
            cache,
            rejected("unrecognizedRecordType", self.unknown.records, unknown),
        ];
        self.unread
            .iter()
            .cloned()
            .chain(others.into_iter().flatten())
            .collect()
    }
}

/// What the cache knows of a database, or what is read of it now.
///
/// A database that does not change says the same, also while it cannot be read. If nothing were said of it then, another
/// database would decide alone what becomes of the Sessions that are in both.
fn reading_of(
    path: &Path,
    cache: &mut FileCache<CachedDatabase>,
    now: Instant,
    read: impl FnOnce(&Path) -> Result<Reading, Unread>,
) -> Result<Reading, Unread> {
    let files = Files::of(path)?;
    let Files { database, log } = files;
    let log = log.map(|log| {
        let Stamp {
            size,
            modified,
            changed,
            inode,
        } = log;
        (size, modified, changed, inode)
    });
    let last = match cache.get(path, database).filter(|cached| cached.log == log) {
        Some(cached) if cached.is_settled => return Ok(cached.reading),
        unsettled => unsettled,
    };
    let reading = match (read(path), last) {
        (Ok(reading), _) => reading,
        (Err(_), Some(last)) => return Ok(last.reading),
        (Err(unread), None) => return Err(unread),
    };
    let read = CachedDatabase {
        log,
        is_settled: files.are_settled(now),
        reading,
    };
    // Under the stamps from before it was read, so one that OpenCode writes to meanwhile is read again the next time.
    cache.keep(path, database, &read);
    Ok(read.reading)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;

    use ai_usage_domain::json_output::sha256_hex;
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
        places: OpencodePlaces,
    }

    impl Home {
        fn with_sessions(count: usize) -> Self {
            let directory = TempDir::new().unwrap();
            let places = OpencodePlaces::below(directory.path());
            fs::create_dir_all(places.live[0].parent().unwrap()).unwrap();
            let home = Self {
                _directory: directory,
                places,
            };
            home.write(&format!(
                r#"CREATE TABLE session (id, parent_id, title, directory, summary_additions, summary_deletions);
                CREATE TABLE message (id, session_id, time_created, data);
                CREATE TABLE part (id, message_id, session_id, time_created, data);
                WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {count})
                INSERT INTO message SELECT i, printf('s%05d', i), 0,
                    '{{"role":"assistant","providerID":"openai","modelID":"gpt-5.5","tokens":{{"input":1}}}}' FROM n;"#
            ));
            home
        }

        fn write(&self, statements: &str) {
            let database = Connection::open(&self.places.live[0]).unwrap();
            database.execute_batch(statements).unwrap();
        }

        fn collect(&self, cancellation: &CancellationToken) -> Result<OpencodeCollection, HistoryError> {
            collect(&self.places, long_after(), cancellation)
        }

        fn collected(&self) -> OpencodeCollection {
            self.collect(&CancellationToken::new()).unwrap()
        }

        fn kept_readings(&self) -> i64 {
            let cache = Connection::open(&self.places.cache).unwrap();
            cache
                .query_row("SELECT count(*) FROM readings", (), |row| row.get(0))
                .unwrap()
        }

        fn operations(&self) -> Vec<&'static str> {
            let warnings = self.collected().warnings.into_iter();
            warnings.map(|warning| warning.operation).collect()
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
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        assert!(
            home.collect(&cancellation)
                .is_err_and(|error| matches!(error.fault, HistoryFault::Cancelled))
        );

        // It was read by then, and there is nothing to say of its folders.
        let now = Instant::from_ms(0).unwrap();
        let pass = Pass::over(&home.places, now, &TimeZone::UTC, &CancellationToken::new()).unwrap();
        assert_eq!(pass.sessions.len(), 1);
        assert!(pass.collection(&home.places, now, &cancellation).is_err());

        let connection = Connection::open(&home.places.live[0]).unwrap();
        let records = reading::read(&connection, &TimeZone::UTC).unwrap();
        assert!(matches!(records.reading(now, &cancellation), Err(Unread::Cancelled)));
    }

    /// An exclusive lock is one that no reader gets past.
    #[test]
    fn a_database_that_did_not_change_is_not_opened() {
        let home = Home::with_sessions(2);
        let writer = Connection::open(&home.places.live[0]).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(home.operations(), ["openDatabase"]);
        writer.execute_batch("ROLLBACK").unwrap();
        assert_eq!(home.collected().row_count(), 2);
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let found = home.collected();
        assert_eq!((found.row_count(), found.warnings), (2, Vec::new()));
    }

    /// A database, its cache, and how often it was read.
    struct Kept<'home> {
        path: &'home Path,
        cache: FileCache<CachedDatabase>,
        reads: usize,
    }

    impl<'home> Kept<'home> {
        fn of(home: &'home Home) -> Self {
            let limits = ReadLimits {
                file_bytes: 0,
                archive_content_bytes: 0,
                record_bytes: 0,
            };
            Self {
                path: &home.places.live[0],
                cache: FileCache::open(&home.places.cache, Method::new(CACHE_VERSION, limits, &TimeZone::UTC)),
                reads: 0,
            }
        }

        /// Whether it is read when it is asked for, and `meanwhile` is what happens then.
        fn is_read(&mut self, now: Instant, meanwhile: impl FnOnce()) -> bool {
            let before = self.reads;
            reading_of(self.path, &mut self.cache, now, |_| {
                self.reads += 1;
                meanwhile();
                Ok(Reading::default())
            })
            .unwrap();
            self.cache.save();
            self.reads > before
        }

        /// How many records were refused in what counts, when `read` is what a look at the database gives.
        fn counts(&mut self, now: Instant, read: Result<u64, Unread>) -> Result<u64, Unread> {
            let reading = reading_of(self.path, &mut self.cache, now, |_| {
                Ok(Reading {
                    refused_records: read?,
                    ..Reading::default()
                })
            });
            self.cache.save();
            Ok(reading?.refused_records)
        }
    }

    #[test]
    fn what_changes_while_it_is_read_is_read_again() {
        let home = Home::with_sessions(1);
        let mut kept = Kept::of(&home);
        assert!(kept.is_read(long_after(), || home.write("CREATE TABLE other (value)")));
        assert!(kept.is_read(long_after(), || {}));
        assert!(!kept.is_read(long_after(), || {}));
    }

    #[test]
    fn a_log_changes_without_its_database() {
        let home = Home::with_sessions(1);
        let mut kept = Kept::of(&home);
        let (path, log) = (kept.path, home.places.live[0].with_extension("db-wal"));
        let writer = Connection::open(path).unwrap();
        writer
            .execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE other (value)")
            .unwrap();
        assert!(kept.is_read(long_after(), || {}));
        let before = Stamp::of(path);
        writer.execute_batch("INSERT INTO other VALUES (1)").unwrap();
        assert!(kept.is_read(long_after(), || {}));
        assert!(!kept.is_read(long_after(), || {}));
        assert_eq!(Stamp::of(path), before);

        // It begins again from its start once it was copied, and keeps its length.
        writer
            .query_row("PRAGMA wal_checkpoint(RESTART)", (), |_| Ok(()))
            .unwrap();
        assert!(kept.is_read(long_after(), || {}));
        // Files have dates of a few milliseconds.
        std::thread::sleep(std::time::Duration::from_millis(20));
        let (database, length) = (Stamp::of(path), fs::metadata(&log).unwrap().len());
        writer.execute_batch("INSERT INTO other VALUES (2)").unwrap();
        assert_eq!((Stamp::of(path), fs::metadata(&log).unwrap().len()), (database, length));
        assert!(kept.is_read(long_after(), || {}));
    }

    /// The program may have written it, and not said so yet to those who read.
    #[test]
    fn a_database_that_was_just_written_is_read_again() {
        let home = Home::with_sessions(1);
        let mut kept = Kept::of(&home);
        let writer = Connection::open(kept.path).unwrap();
        for statement in [
            "DROP TABLE part",
            "PRAGMA journal_mode = WAL; CREATE TABLE other (value)",
        ] {
            // The log is written last of both.
            std::thread::sleep(std::time::Duration::from_millis(20));
            writer.execute_batch(statement).unwrap();
            let Files { database, log } = Files::of(kept.path).unwrap();
            let written = log.map_or(database.modified, |log| log.modified) / 1_000_000;
            for (after, is_read) in [(0, true), (59_999, true), (60_000, true), (60_000, false), (0, false)] {
                let now = Instant::from_ms(written + after).unwrap();
                assert_eq!(kept.is_read(now, || {}), is_read, "{statement}, after {after} ms");
                assert_eq!(home.kept_readings(), 1);
            }
        }
    }

    #[test]
    fn the_first_reading_of_what_was_just_written_counts_only_while_there_is_no_other() {
        let home = Home::with_sessions(1);
        let mut kept = Kept::of(&home);
        let locked = || Err(Unread::Closed(rusqlite::Error::InvalidQuery));
        let written = Instant::from_ms(Files::of(kept.path).unwrap().database.modified / 1_000_000).unwrap();
        assert!(kept.counts(written, locked()).is_err());
        assert_eq!(kept.counts(written, Ok(1)).unwrap(), 1);
        for now in [written, long_after()] {
            assert_eq!(kept.counts(now, locked()).unwrap(), 1);
        }
        assert_eq!(kept.counts(written, Ok(2)).unwrap(), 2);
        assert_eq!(kept.counts(written, locked()).unwrap(), 2);
        // It is as it was then, and that is long ago.
        assert_eq!(kept.counts(long_after(), Ok(3)).unwrap(), 3);
        assert_eq!(kept.counts(long_after(), Ok(4)).unwrap(), 3);

        home.write("CREATE TABLE other (value)");
        assert!(kept.counts(long_after(), locked()).is_err());
    }

    #[test]
    fn a_cache_that_cannot_be_used_is_told_when_there_was_something_to_read() {
        let home = Home::with_sessions(1);
        fs::create_dir_all(&home.places.cache).unwrap();
        assert_eq!(home.operations(), ["collectionCache.unreadable"]);
        fs::remove_file(&home.places.live[0]).unwrap();
        assert!(!home.places.exists());
        assert!(home.operations().is_empty());
    }

    #[test]
    fn a_home_without_opencode_stays_as_it_is() {
        let directory = TempDir::new().unwrap();
        let places = OpencodePlaces::below(directory.path());
        let found = collect(&places, Instant::from_ms(0).unwrap(), &CancellationToken::new()).unwrap();
        assert_eq!((found.row_count(), found.warnings), (0, Vec::new()));
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    /// What is kept of a database has its price. When this fails, give [`CACHE_VERSION`] another number, then write the new
    /// digest here.
    #[test]
    fn another_price_needs_another_version_of_the_cache() {
        let sources = [
            include_str!("../../ai-usage-domain/src/model_identity.rs"),
            include_str!("../../ai-usage-domain/src/pricing.rs"),
            include_str!("../../ai-usage-domain/src/pricing/tables.rs"),
        ];
        let digest = sha256_hex(&sources.concat());
        assert_eq!(
            (CACHE_VERSION, digest.as_str()),
            (2, "24654db296d9c1ef060b1c5697f52dd6fe0f2f61c076cdd160b34df4bd7d0b25")
        );
    }
}
