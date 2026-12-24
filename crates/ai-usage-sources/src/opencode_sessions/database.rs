//! One look at a database that OpenCode may be writing to.
//!
//! OpenCode writes to a log beside its database. It copies the log into the database from time to time, and when it closes,
//! after which there is no log. A reader takes both as they are at one moment. It never makes that copy, also when it is
//! the last one to close the database, since SQLite makes none through a file that was opened to be read.

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::input::{HistoryFault, OpenFile, Stamp, database_path};

/// OpenCode never holds its database for long.
const BUSY_TIMEOUT: Duration = Duration::from_secs(1);
/// Pages that SQLite keeps, as it counts them: a negative number is one of KiB.
const CACHE_KIB: i32 = -16 * 1024;
/// Instructions of SQLite between two looks at the cancellation.
const STEPS: i32 = 10_000;
/// How often a database that changes while it is read is read again.
const ATTEMPTS: usize = 3;
/// Of the start of a database, up to the byte that says whether it has to be read with a log.
const HEADER_BYTES: usize = 20;

/// Why nothing was read of a database.
#[derive(Debug, thiserror::Error)]
pub(super) enum Unread {
    #[error("the collection was cancelled")]
    Cancelled,
    #[error("it changed each time that it was read")]
    Changed,
    #[error("it or its log cannot be taken for what it is: {0}")]
    Unfit(#[from] HistoryFault),
    #[error("it cannot be opened: {0}")]
    Closed(#[source] rusqlite::Error),
    #[error("it cannot be read: {0}")]
    Broken(#[from] rusqlite::Error),
    #[error("its tables are none that are known: {0}")]
    UnknownLayout(String),
}

impl Unread {
    /// The step that failed, as the TypeScript application calls it.
    pub(super) const fn operation(&self) -> &'static str {
        match self {
            Self::Cancelled | Self::Broken(_) => "sqlite.all",
            Self::Changed => "sqlite.identityChanged",
            Self::Unfit(_) => "sqlite.identity",
            Self::Closed(_) => "openDatabase",
            Self::UnknownLayout(_) => "opencode.schema",
        }
    }
}

/// The files that a database is made of. As long as they are the same, so is what they hold.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Files {
    pub(super) database: Stamp,
    /// An empty log holds nothing, and counts as none.
    pub(super) log: Option<Stamp>,
}

impl Files {
    /// Neither may be a link, which would lead to the database of somebody else.
    pub(super) fn of(path: &Path) -> Result<Self, Unread> {
        let regular = |path: &Path| Stamp::of(path).ok_or(HistoryFault::NotAFile);
        let database = regular(path)?;
        let log = with_suffix(path, "-wal");
        let log = match log.symlink_metadata() {
            Ok(_) => Some(regular(&log)?).filter(|log| log.size > 0),
            Err(_) => None,
        };
        Ok(Self { database, log })
    }
}

/// Gives `look` a view of the database that does not change, and that a cancellation ends in the middle of a statement.
///
/// No file is made, and none is written to. SQLite needs a log and an index of it beside a database that is written
/// through a log, and makes them when OpenCode took them away. So it is told that such a database does not change. Should
/// OpenCode start meanwhile and write to it all the same, nothing of what was read counts, and it is read again: then
/// the log is there.
pub(super) fn read<Reading>(
    path: &Path,
    cancellation: &CancellationToken,
    look: impl Fn(&Connection) -> Result<Reading, Unread>,
) -> Result<Reading, Unread> {
    let path = database_path(path).map_err(HistoryFault::from)?;
    for _ in 0..ATTEMPTS {
        let files = Files::of(&path)?;
        let is_at_rest = files.log.is_none() && is_written_through_a_log(&path);
        let read = connect(&path, is_at_rest, cancellation).and_then(|mut connection| {
            let transaction = connection.transaction()?;
            look(&transaction)
        });
        if cancellation.is_cancelled() {
            return Err(Unread::Cancelled);
        }
        if !is_at_rest || Stamp::of(&path) == Some(files.database) {
            return read;
        }
    }
    Err(Unread::Changed)
}

fn connect(path: &Path, is_at_rest: bool, cancellation: &CancellationToken) -> Result<Connection, Unread> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let connection = if is_at_rest {
        let mut address = Url::from_file_path(path).map_err(|()| HistoryFault::NotAFile)?;
        address.set_query(Some("immutable=1"));
        Connection::open_with_flags(address.as_str(), flags | OpenFlags::SQLITE_OPEN_URI)
    } else {
        Connection::open_with_flags(path, flags)
    };
    connection
        .and_then(|mut connection| {
            connection.busy_timeout(BUSY_TIMEOUT)?;
            let cancellation = cancellation.clone();
            connection.progress_handler(STEPS, Some(move || cancellation.is_cancelled()))?;
            // Also the first look at the file, so whatever it is, it is known here.
            connection.pragma_update(None, "cache_size", CACHE_KIB)?;
            // What is sorted would be written to a disk otherwise.
            connection.pragma_update(None, "temp_store", "MEMORY")?;
            Ok(connection)
        })
        .map_err(Unread::Closed)
}

/// Unlike one that is changed in place, where the locks alone tell a reader when to wait.
fn is_written_through_a_log(path: &Path) -> bool {
    let mut header = [0; HEADER_BYTES];
    let read = OpenFile::open(path, u64::MAX).map(|mut opened| opened.file.read_exact(&mut header));
    matches!(read, Ok(Ok(()))) && header.ends_with(&[2])
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut path = path.as_os_str().to_owned();
    path.push(suffix);
    path.into()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::cell::Cell;
    use std::fs;
    use std::time::Instant;

    use tempfile::TempDir;

    use super::*;

    /// A database in a directory of its own, and the program that writes to it.
    struct Written {
        directory: TempDir,
        path: PathBuf,
    }

    impl Written {
        fn new() -> Self {
            let directory = TempDir::new().unwrap();
            let path = directory.path().join("opencode.db");
            let written = Self { directory, path };
            let writer = written.writer();
            writer
                .execute_batch("CREATE TABLE kept (value); INSERT INTO kept VALUES (1);")
                .unwrap();
            writer.close().unwrap();
            written
        }

        /// Starts the program. Its database is written through a log, which it takes away when it is dropped.
        fn writer(&self) -> Connection {
            let writer = Connection::open(&self.path).unwrap();
            writer
                .execute_batch("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;")
                .unwrap();
            writer
        }

        /// The names of the files and what they hold. What the index of a log holds is for SQLite alone.
        fn files(&self) -> Vec<(String, Vec<u8>)> {
            let entries = fs::read_dir(self.directory.path()).unwrap().map(|entry| {
                let entry = entry.unwrap();
                let name = entry.file_name().into_string().unwrap();
                let is_index = name.ends_with("-shm");
                (
                    name,
                    if is_index {
                        Vec::new()
                    } else {
                        fs::read(entry.path()).unwrap()
                    },
                )
            });
            let mut files: Vec<_> = entries.collect();
            files.sort();
            files
        }

        fn read<Reading>(&self, look: impl Fn(&Connection) -> Reading) -> Result<Reading, Unread> {
            read(&self.path, &CancellationToken::new(), |connection| Ok(look(connection)))
        }
    }

    fn add(writer: &Connection) {
        writer
            .execute_batch("INSERT INTO kept SELECT max(value) + 1 FROM kept")
            .unwrap();
    }

    fn copy_the_log(writer: &Connection, how: &str) {
        let copied = writer.query_row(&format!("PRAGMA wal_checkpoint({how})"), (), |row| row.get::<_, i64>(0));
        assert_eq!(copied, Ok(0));
    }

    fn last(connection: &Connection) -> i64 {
        connection
            .query_row("SELECT max(value) FROM kept", (), |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn a_database_at_rest_is_left_as_it_is() {
        let written = Written::new();
        let before = written.files();
        assert_eq!(before.len(), 1);
        assert_eq!(written.read(last).unwrap(), 1);
        assert_eq!(written.files(), before);

        // Only the second of the two versions in it says how it is read.
        let mut database = fs::read(&written.path).unwrap();
        assert_eq!(database[HEADER_BYTES - 2..HEADER_BYTES], [2, 2]);
        database[HEADER_BYTES - 2] = 1;
        fs::write(&written.path, database).unwrap();
        assert_eq!(written.read(last).unwrap(), 1);
        assert_eq!(written.files().len(), 1);
    }

    #[test]
    fn what_is_only_in_the_log_is_read_with_the_database() {
        let written = Written::new();
        let writer = written.writer();
        add(&writer);
        let before = written.files();
        assert_eq!(written.read(last).unwrap(), 2);
        assert_eq!(written.files(), before);
    }

    #[test]
    fn a_program_that_starts_while_the_database_is_read_changes_nothing_of_the_reading() {
        let written = Written::new();
        let writer = Cell::new(None);
        let read = written.read(|connection| {
            let before = last(connection);
            let started = written.writer();
            add(&started);
            writer.set(Some(started));
            (before, last(connection))
        });
        assert_eq!(read.unwrap(), (1, 1));
        assert_eq!(written.read(last).unwrap(), 2);
    }

    #[test]
    fn a_log_that_is_copied_into_a_database_at_rest_has_it_read_again() {
        let written = Written::new();
        let looks = Cell::new(0);
        let read = written.read(|connection| {
            looks.set(looks.get() + 1);
            if looks.get() == 1 {
                let writer = written.writer();
                add(&writer);
                writer.close().unwrap();
            }
            connection.query_row("SELECT max(value) FROM kept", (), |row| row.get::<_, i64>(0))
        });
        assert_eq!((read.unwrap(), looks.get()), (Ok(2), 2));
    }

    #[test]
    fn a_database_that_changes_each_time_is_not_read() {
        let written = Written::new();
        let looks = Cell::new(0);
        let read = written.read(|_| {
            looks.set(looks.get() + 1);
            let writer = written.writer();
            add(&writer);
            writer.close().unwrap();
        });
        assert!(matches!(read, Err(Unread::Changed)));
        assert_eq!(looks.get(), ATTEMPTS);
    }

    #[test]
    fn one_view_is_read_while_the_program_writes_and_copies_its_log() {
        let written = Written::new();
        let writer = written.writer();
        add(&writer);
        let read = written.read(|connection| {
            let before = last(connection);
            add(&writer);
            copy_the_log(&writer, "PASSIVE");
            add(&writer);
            (before, last(connection))
        });
        assert_eq!(read.unwrap(), (2, 2));
        assert_eq!(written.read(last).unwrap(), 4);
        copy_the_log(&writer, "TRUNCATE");
        assert_eq!(written.read(last).unwrap(), 4);
    }

    /// The program cannot take its log away while somebody reads, and the reader does not do it for it.
    #[test]
    fn a_program_that_closes_while_the_database_is_read_finds_everything_again() {
        let written = Written::new();
        let writer = written.writer();
        add(&writer);
        let writer = Cell::new(Some(writer));
        let closed = Cell::new(Vec::new());
        let read = written.read(|connection| {
            let before = last(connection);
            let writer = writer.take().unwrap();
            add(&writer);
            writer.close().unwrap();
            closed.set(written.files());
            (before, last(connection))
        });
        assert_eq!(read.unwrap(), (2, 2));
        assert_eq!(written.files(), closed.take());
        assert_eq!(written.read(last).unwrap(), 3);
        assert_eq!(last(&written.writer()), 3);
        assert_eq!(written.files().len(), 1);
    }

    #[test]
    fn a_locked_database_is_given_up() {
        let written = Written::new();
        let writer = written.writer();
        writer.execute_batch("PRAGMA locking_mode = EXCLUSIVE").unwrap();
        add(&writer);
        let start = Instant::now();
        let read = written.read(last);
        assert!(matches!(read, Err(Unread::Closed(_))), "{read:?}");
        assert!(start.elapsed() < BUSY_TIMEOUT * 5);
    }

    #[test]
    fn a_cancellation_ends_a_statement() {
        let written = Written::new();
        let cancellation = CancellationToken::new();
        let read = read(&written.path, &cancellation, |connection| {
            let cancellation = cancellation.clone();
            std::thread::spawn(move || cancellation.cancel());
            let without_end = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT max(i) FROM n";
            Ok(connection.query_row(without_end, (), |row| row.get::<_, i64>(0))?)
        });
        assert!(matches!(read, Err(Unread::Cancelled)), "{read:?}");
    }

    #[test]
    fn only_the_file_itself_is_read() {
        let written = Written::new();
        let link = written.directory.path().join("link.db");
        std::os::unix::fs::symlink(&written.path, &link).unwrap();
        fs::write(written.directory.path().join("other"), "").unwrap();
        let read = read(&link, &CancellationToken::new(), |connection| Ok(last(connection)));
        assert!(matches!(read, Err(Unread::Unfit(_))));
        let log = written.directory.path().join("opencode.db-wal");
        std::os::unix::fs::symlink(written.directory.path().join("other"), log).unwrap();
        assert!(matches!(written.read(last), Err(Unread::Unfit(_))));
    }
}
