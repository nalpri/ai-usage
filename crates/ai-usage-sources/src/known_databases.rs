//! What was read of the databases of other programs, kept until they change.
//!
//! One that did not change since is not opened, unless it was read within a minute of its last writing: a commit may be
//! missing then, so it is read again.

use std::path::Path;

use ai_usage_domain::instant::Instant;
use jiff::tz::TimeZone;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::cache::{CacheTrouble, FileCache, Method};
use crate::foreign_database::{Files, Unread};
use crate::input::Stamp;
use crate::jsonl::ReadLimits;
use crate::warning::CollectionWarning;

pub(crate) struct KnownDatabases<Reading> {
    cache: FileCache<Known<Reading>>,
}

/// What is kept of a database until it changes.
#[derive(Deserialize, Serialize)]
struct Known<Reading> {
    /// The log beside it, which changes without it.
    log: Option<(u64, i64, i64, u64)>,
    /// Whether nobody had written to it lately. Otherwise the last thing that was written may be missing in the reading,
    /// which counts only while the database cannot be read then.
    is_settled: bool,
    reading: Reading,
}

impl<Reading: DeserializeOwned + Serialize> KnownDatabases<Reading> {
    /// `version` is the one of what a reading holds and of how it is made. Without a database there is nothing to keep, and
    /// no file is made for it.
    pub(crate) fn open(cache: &Path, version: u32, zone: &TimeZone, is_any_there: bool) -> Self {
        // A database has none of these limits.
        let limits = ReadLimits {
            file_bytes: 0,
            archive_content_bytes: 0,
            record_bytes: 0,
        };
        let method = Method::new(version, limits, zone);
        let cache = if is_any_there {
            FileCache::open(cache, method)
        } else {
            FileCache::open_to_forget(cache, method)
        };
        Self { cache }
    }

    /// What is known of a database, or what `read` says of it now, which is kept if it `is_whole`.
    ///
    /// A database that does not change says the same, also while it cannot be read. If nothing were said of it then, another
    /// database would decide alone what becomes of the Sessions that are in both.
    pub(crate) fn reading_of(
        &mut self,
        path: &Path,
        now: Instant,
        is_whole: impl FnOnce(&Reading) -> bool,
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
        let last = match self.cache.get(path, database).filter(|known| known.log == log) {
            Some(known) if known.is_settled => return Ok(known.reading),
            unsettled => unsettled,
        };
        let reading = match (read(path), last) {
            (Ok(reading), _) => reading,
            (Err(_), Some(last)) => return Ok(last.reading),
            (Err(unread), None) => return Err(unread),
        };
        if !is_whole(&reading) {
            return Ok(reading);
        }
        let known = Known {
            log,
            is_settled: files.are_settled(now),
            reading,
        };
        // Under the stamps from before it was read, so one that is written to meanwhile is read again the next time.
        self.cache.keep(path, database, &known);
        Ok(known.reading)
    }

    pub(crate) fn save(&mut self) {
        self.cache.save();
    }

    /// Saves what was read, and forgets the databases that are gone.
    pub(crate) fn finish(&mut self, is_gone: impl Fn(&Path) -> bool) {
        self.cache.finish(is_gone);
    }

    /// When it could not be used, which costs nothing but time.
    pub(crate) fn warning(&self) -> Option<CollectionWarning> {
        self.cache.trouble().map(|trouble| CollectionWarning {
            operation: if trouble == CacheTrouble::Unreadable {
                "collectionCache.unreadable"
            } else {
                "collectionCache.unwritable"
            },
            detail: "every database may be read again".to_owned(),
            ..CollectionWarning::default()
        })
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use rusqlite::Connection;
    use tempfile::TempDir;

    use super::*;

    /// The databases of the tests are written now, and what was read of them is to be kept.
    fn long_after() -> Instant {
        Instant::from_ms(4_102_444_800_000).unwrap()
    }

    /// A database, its cache, and how often it was read. What is read of it is a number.
    struct Kept {
        directory: TempDir,
        path: PathBuf,
        databases: KnownDatabases<u64>,
        reads: usize,
    }

    impl Kept {
        fn new() -> Self {
            let directory = TempDir::new().unwrap();
            let path = directory.path().join("known.db");
            let databases = KnownDatabases::open(&directory.path().join("cache.sqlite"), 1, &TimeZone::UTC, true);
            let kept = Self {
                directory,
                path,
                databases,
                reads: 0,
            };
            kept.write("CREATE TABLE first (value)");
            kept
        }

        fn write(&self, statements: &str) {
            let database = Connection::open(&self.path).unwrap();
            database.execute_batch(statements).unwrap();
        }

        /// Whether it is read when it is asked for, and `meanwhile` is what happens then.
        fn is_read(&mut self, now: Instant, meanwhile: impl FnOnce()) -> bool {
            let before = self.reads;
            let read = |_: &Path| {
                self.reads += 1;
                meanwhile();
                Ok(0)
            };
            self.databases.reading_of(&self.path, now, |_| true, read).unwrap();
            self.databases.save();
            self.reads > before
        }

        /// What counts when `read` is what a look at the database gives. An odd number is not whole.
        fn counts(&mut self, now: Instant, read: Result<u64, Unread>) -> Result<u64, Unread> {
            let is_whole = |reading: &u64| reading.is_multiple_of(2);
            let counts = self.databases.reading_of(&self.path, now, is_whole, |_| read);
            self.databases.save();
            counts
        }

        fn kept_readings(&self) -> i64 {
            let cache = Connection::open(self.directory.path().join("cache.sqlite")).unwrap();
            cache
                .query_row("SELECT count(*) FROM readings", (), |row| row.get(0))
                .unwrap()
        }
    }

    #[test]
    fn what_changes_while_it_is_read_is_read_again() {
        let mut kept = Kept::new();
        let path = kept.path.clone();
        let write = || {
            let database = Connection::open(path).unwrap();
            database.execute_batch("CREATE TABLE other (value)").unwrap();
        };
        assert!(kept.is_read(long_after(), write));
        assert!(kept.is_read(long_after(), || {}));
        assert!(!kept.is_read(long_after(), || {}));
    }

    #[test]
    fn a_log_changes_without_its_database() {
        let mut kept = Kept::new();
        let (path, log) = (kept.path.clone(), kept.path.with_extension("db-wal"));
        let writer = Connection::open(&path).unwrap();
        writer
            .execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE other (value)")
            .unwrap();
        assert!(kept.is_read(long_after(), || {}));
        let before = Stamp::of(&path);
        writer.execute_batch("INSERT INTO other VALUES (1)").unwrap();
        assert!(kept.is_read(long_after(), || {}));
        assert!(!kept.is_read(long_after(), || {}));
        assert_eq!(Stamp::of(&path), before);

        // It begins again from its start once it was copied, and keeps its length.
        writer
            .query_row("PRAGMA wal_checkpoint(RESTART)", (), |_| Ok(()))
            .unwrap();
        assert!(kept.is_read(long_after(), || {}));
        // Files have dates of a few milliseconds.
        std::thread::sleep(std::time::Duration::from_millis(20));
        let (database, length) = (Stamp::of(&path), fs::metadata(&log).unwrap().len());
        writer.execute_batch("INSERT INTO other VALUES (2)").unwrap();
        assert_eq!(
            (Stamp::of(&path), fs::metadata(&log).unwrap().len()),
            (database, length)
        );
        assert!(kept.is_read(long_after(), || {}));
    }

    /// The program may have written it, and not said so yet to those who read.
    #[test]
    fn a_database_that_was_just_written_is_read_again() {
        let mut kept = Kept::new();
        let writer = Connection::open(&kept.path).unwrap();
        for statement in [
            "DROP TABLE first",
            "PRAGMA journal_mode = WAL; CREATE TABLE other (value)",
        ] {
            // The log is written last of both.
            std::thread::sleep(std::time::Duration::from_millis(20));
            writer.execute_batch(statement).unwrap();
            let Files { database, log } = Files::of(&kept.path).unwrap();
            let written = log.map_or(database.modified, |log| log.modified) / 1_000_000;
            for (after, is_read) in [(0, true), (59_999, true), (60_000, true), (60_000, false), (0, false)] {
                let now = Instant::from_ms(written + after).unwrap();
                assert_eq!(kept.is_read(now, || {}), is_read, "{statement}, after {after} ms");
                assert_eq!(kept.kept_readings(), 1);
            }
        }
    }

    fn locked() -> Result<u64, Unread> {
        Err(Unread::Closed(rusqlite::Error::InvalidQuery))
    }

    #[test]
    fn the_first_reading_of_what_was_just_written_counts_only_while_there_is_no_other() {
        let mut kept = Kept::new();
        let written = Instant::from_ms(Files::of(&kept.path).unwrap().database.modified / 1_000_000).unwrap();
        assert!(kept.counts(written, locked()).is_err());
        assert_eq!(kept.counts(written, Ok(2)).unwrap(), 2);
        for now in [written, long_after()] {
            assert_eq!(kept.counts(now, locked()).unwrap(), 2);
        }
        assert_eq!(kept.counts(written, Ok(4)).unwrap(), 4);
        assert_eq!(kept.counts(written, locked()).unwrap(), 4);
        // It is as it was then, and that is long ago.
        assert_eq!(kept.counts(long_after(), Ok(6)).unwrap(), 6);
        assert_eq!(kept.counts(long_after(), Ok(8)).unwrap(), 6);

        kept.write("CREATE TABLE other (value)");
        assert!(kept.counts(long_after(), locked()).is_err());
    }

    #[test]
    fn what_is_not_whole_counts_once() {
        let mut kept = Kept::new();
        assert_eq!(kept.counts(long_after(), Ok(1)).unwrap(), 1);
        assert_eq!(kept.kept_readings(), 0);
        assert!(kept.counts(long_after(), locked()).is_err());
        assert_eq!(kept.counts(long_after(), Ok(2)).unwrap(), 2);
        assert_eq!(kept.counts(long_after(), Ok(3)).unwrap(), 2);
    }
}
