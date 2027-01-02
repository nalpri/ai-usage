//! One look at a database that belongs to another program, which may be writing to it.
//!
//! OpenCode and RTK write to a log beside their database. They copy the log into the database from time to time, and when
//! they close it, after which there is no log. A reader takes both as they are at one moment. It never makes that copy, also
//! when it is the last one to close the database, since SQLite makes none through a file that was opened to be read.

use std::borrow::Cow;
use std::fs::File;
use std::io::{ErrorKind, Read as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};
use std::thread;
use std::time::Duration;

use ai_usage_domain::instant::Instant;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use rustix::process::{Flock, FlockType, fcntl_getlk};
use tokio::sync::{Mutex, MutexGuard};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::input::{HistoryFault, OpenFile, Stamp, database_path};

/// A program never holds its database for long.
const BUSY_TIMEOUT: Duration = Duration::from_secs(1);
/// How long ago something was written that is not being written any more. A writer may be held up between its log and the
/// index of it.
const SETTLED_AFTER_MS: i64 = 60_000;
/// Pages that SQLite keeps, as it counts them: a negative number is one of KiB.
const CACHE_KIB: i32 = -16 * 1024;
/// Instructions of SQLite between two looks at the cancellation.
const STEPS: i32 = 10_000;
/// How often a database that changes while it is read is read again.
const ATTEMPTS: usize = 3;
/// Of the start of a database, up to the byte that says whether it has to be read with a log.
const HEADER_BYTES: usize = 20;
/// The bytes that SQLite locks for as long as it reads a database, far behind the end of most. Where they begin, and how many
/// they are.
const SHARED_BYTES: (u64, u64) = (0x4000_0002, 510);

/// Why nothing was read of a database.
#[derive(Debug, thiserror::Error)]
pub(crate) enum Unread {
    #[error("the collection was cancelled")]
    Cancelled,
    #[error("it changed each time that it was read")]
    Changed,
    #[error("it is empty, and there is a log beside it")]
    Emptied,
    #[error("it or its log cannot be taken for what it is: {0}")]
    Unfit(#[from] HistoryFault),
    #[error("it cannot be opened: {0}")]
    Closed(#[source] rusqlite::Error),
    #[error("it cannot be read: {0}")]
    Broken(#[from] rusqlite::Error),
    #[error("its tables are none that are known: {tables}")]
    UnknownLayout { operation: &'static str, tables: String },
}

impl Unread {
    /// The step that failed, as the TypeScript application calls it.
    pub(crate) const fn operation(&self) -> &'static str {
        match self {
            Self::Cancelled | Self::Broken(_) => "sqlite.all",
            Self::Changed | Self::Emptied => "sqlite.identityChanged",
            Self::Unfit(_) => "sqlite.identity",
            Self::Closed(_) => "openDatabase",
            Self::UnknownLayout { operation, .. } => operation,
        }
    }
}

/// The files that a database is made of. As long as they are the same, so is what they hold.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Files {
    pub(crate) database: Stamp,
    /// An empty log holds nothing, and counts as none.
    pub(crate) log: Option<Stamp>,
}

impl Files {
    /// Neither may be a link, which would lead to the database of somebody else.
    pub(crate) fn of(path: &Path) -> Result<Self, Unread> {
        let database = Stamp::of(path).ok_or(HistoryFault::NotAFile)?;
        let log = beside(path, "-wal")?.filter(|log| log.size > 0);
        // SQLite takes such a log for a remnant and deletes it, and it may be all that is left of the history. A database of
        // one byte is empty to it: SQLite writes that byte itself where a file may not be empty.
        if database.size <= 1 && log.is_some() {
            return Err(Unread::Emptied);
        }
        Ok(Self { database, log })
    }

    /// Whether nobody wrote to them lately. A reader does not see what is written to the log until the index beside it says
    /// so, and by then the log is as it was: a reading of that moment is an old one, and nothing tells.
    pub(crate) fn are_settled(&self, now: Instant) -> bool {
        let written = self
            .log
            .map_or(self.database.modified, |log| log.modified.max(self.database.modified));
        written / 1_000_000 <= now.ms() - SETTLED_AFTER_MS
    }
}

static ONE_AT_A_TIME: Mutex<()> = Mutex::const_new(());

#[cfg(test)]
thread_local! {
    static QUEUED: std::cell::Cell<Option<std::sync::mpsc::Sender<()>>> = const { std::cell::Cell::new(None) };
}

async fn acquire(cancel: &CancellationToken) -> Result<MutexGuard<'static, ()>, Unread> {
    tokio::select! {
        biased;
        () = cancel.cancelled() => Err(Unread::Cancelled),
        guard = ONE_AT_A_TIME.lock() => Ok(guard),
    }
}

/// Database reads are synchronous, including on threads without a Tokio runtime.
/// Both the mutex and the cancellation token wake the same sleeping reader.
fn wait_for_turn(cancel: &CancellationToken) -> Result<MutexGuard<'static, ()>, Unread> {
    struct Reader(thread::Thread);
    impl Wake for Reader {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = Waker::from(Arc::new(Reader(thread::current())));
    let mut context = Context::from_waker(&waker);
    // This synchronous call cannot yield to replenish a surrounding task's cooperative budget.
    let mut waiting = std::pin::pin!(tokio::task::unconstrained(acquire(cancel)));
    loop {
        match waiting.as_mut().poll(&mut context) {
            Poll::Ready(result) => return result,
            Poll::Pending => {
                #[cfg(test)]
                if let Some(queued) = QUEUED.take() {
                    let _ = queued.send(());
                }
                thread::park();
            }
        }
    }
}

/// Gives `look` a view of the database that does not change, and that a cancellation ends in the middle of a statement.
///
/// The database and its log are never written to. SQLite needs a log and an index of it beside a database that is written
/// through a log, and makes them when the program took them away. So it is told that such a database does not change. Should
/// the program start meanwhile and write to it all the same, nothing of what was read counts, and it is read again: then
/// the log is there.
///
/// In every other case SQLite does what it does for any reader: it makes the index of a log that has none, or makes it
/// again when it does not fit. Beside a database that was closed and has a journal, though an empty one, it makes an empty
/// log too.
///
/// Who else reads one meanwhile waits. The locks of a file belong to the whole process, and end when any part of it closes
/// the file, as is done here to look at the header. The program could write into the middle of the other reading then.
pub(crate) fn read<Reading>(
    path: &Path,
    cancellation: &CancellationToken,
    look: impl Fn(&Connection) -> Result<Reading, Unread>,
) -> Result<Reading, Unread> {
    let _guard = wait_for_turn(cancellation)?;
    let path = database_path(path).map_err(HistoryFault::from)?;
    for _ in 0..ATTEMPTS {
        let files = Files::of(&path)?;
        // A journal is what a crash left of a change that SQLite has to take back first. It says so when it is asked.
        let has_journal = beside(&path, "-journal")?.is_some();
        let is_at_rest = files.log.is_none() && !has_journal && is_closed(&path);
        let read = connect(&path, is_at_rest, cancellation).and_then(|mut connection| {
            let transaction = connection.transaction()?;
            look(&transaction)
        });
        if cancellation.is_cancelled() {
            return Err(Unread::Cancelled);
        }
        if !is_at_rest || (Stamp::of(&path) == Some(files.database) && beside(&path, "-journal")?.is_none()) {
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

/// Whether nobody has a database open that has no log. Of one that is changed in place this is never said: there the locks
/// alone tell a reader when to wait.
fn is_closed(path: &Path) -> bool {
    let mut header = [0; HEADER_BYTES];
    let Ok(OpenFile { mut file, .. }) = OpenFile::open(path, u64::MAX) else {
        return false;
    };
    file.read_exact(&mut header).is_ok() && header.ends_with(&[2]) && !is_held_alone(&file)
}

/// Whether a program keeps every reader away. It makes the log of its database with the first thing that it writes.
///
/// It looks at the bytes of the database itself that a reader shares, and at no lock in the index of a log. Whoever only reads
/// shares them, and so does whoever writes through a log, so neither is in the way. A lock of an open file counts like one of
/// a process. The locks of this process are not seen, and closing `file` ends them, so `read` lets no two go on together.
fn is_held_alone(file: &File) -> bool {
    let (start, length) = SHARED_BYTES;
    let shared = Flock {
        start,
        length,
        ..FlockType::ReadLock.into()
    };
    // Where nobody can tell, SQLite is asked as for any other database.
    fcntl_getlk(file, &shared).map_or(true, |lock| lock.is_some())
}

/// The file that SQLite looks for beside a database. Anything else of that name could hold it up for ever.
pub(crate) fn beside(path: &Path, suffix: &str) -> Result<Option<Stamp>, HistoryFault> {
    let path = with_suffix(path, suffix);
    match path.symlink_metadata() {
        // A second look could find that its program has taken it away.
        Ok(metadata) => Stamp::of_known(&metadata).map(Some).ok_or(HistoryFault::NotAFile),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        // It may well be there.
        Err(error) => Err(error.into()),
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut path = path.as_os_str().to_owned();
    path.push(suffix);
    path.into()
}

/// A text that a program wrote to a column, which has the type of what was written whatever the table says.
pub(crate) fn text(value: ValueRef<'_>) -> Option<Cow<'_, str>> {
    match value {
        ValueRef::Text(text) => Some(String::from_utf8_lossy(text)),
        ValueRef::Null | ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => None,
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::cell::Cell;
    use std::fs;
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};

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
            let path = directory.path().join("history.db");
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

    #[test]
    fn cancellation_wakes_a_waiting_reader_while_another_still_reads() {
        let written = Written::new();
        let other = Written::new();
        let waiter = written
            .read(|_| {
                let cancel = CancellationToken::new();
                let reader = cancel.clone();
                let (queued, waiting) = std::sync::mpsc::channel();
                let (finished, result) = std::sync::mpsc::channel();
                let path = other.path.clone();
                let waiter = thread::spawn(move || {
                    QUEUED.set(Some(queued));
                    let answer = read::<()>(&path, &reader, |_| panic!("entered the database"));
                    let _ = finished.send(answer);
                });
                // The channels order the reads. The timeout only prevents a deadlocked test suite.
                waiting.recv().unwrap();
                cancel.cancel();
                assert!(matches!(
                    result.recv_timeout(Duration::from_secs(30)),
                    Ok(Err(Unread::Cancelled))
                ));
                waiter
            })
            .unwrap();
        waiter.join().unwrap();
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
        last_or_error(connection).unwrap()
    }

    fn last_or_error(connection: &Connection) -> Result<i64, rusqlite::Error> {
        connection.query_row("SELECT max(value) FROM kept", (), |row| row.get(0))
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

        // Another reader may have left a log without anything in it.
        fs::write(with_suffix(&written.path, "-wal"), "").unwrap();
        let before = written.files();
        assert_eq!(written.read(last).unwrap(), 1);
        assert_eq!(written.files(), before);
    }

    #[test]
    fn two_readings_do_not_go_on_together() {
        let written = Written::new();
        let is_read = AtomicBool::new(false);
        let look = |_: &Connection| {
            assert!(!is_read.swap(true, Ordering::SeqCst));
            std::thread::sleep(Duration::from_millis(20));
            is_read.store(false, Ordering::SeqCst);
        };
        std::thread::scope(|scope| {
            let readings = [(); 4].map(|()| scope.spawn(|| written.read(look).unwrap()));
            readings.into_iter().for_each(|reading| reading.join().unwrap());
        });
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
        let start = std::time::Instant::now();
        let read = written.read(last);
        assert!(matches!(read, Err(Unread::Closed(_))), "{read:?}");
        assert!(start.elapsed() < BUSY_TIMEOUT * 5);
    }

    /// Another process, as this one does not see its own locks. It does what the test of this name does, and stays until it is
    /// let go.
    struct Program {
        process: Child,
        said: PathBuf,
    }

    impl Program {
        fn start(test: &str, database: &Path) -> Self {
            let said = with_suffix(database, ".said");
            let process = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", &format!("foreign_database::tests::{test}"), "--ignored"])
                .env("DATABASE_OF_ANOTHER", database)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .spawn()
                .unwrap();
            for _ in 0..2_000 {
                if said.exists() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Self { process, said }
        }

        fn end(mut self) -> String {
            drop(self.process.stdin.take());
            assert!(self.process.wait().unwrap().success());
            let said = fs::read_to_string(&self.said).unwrap();
            fs::remove_file(self.said).unwrap();
            said
        }

        /// The other side of it. Nobody asks when all tests that are left out are run.
        fn is_asked(act: impl FnOnce(&Path) -> (String, Connection)) {
            let Some(database) = std::env::var_os("DATABASE_OF_ANOTHER").map(PathBuf::from) else {
                return;
            };
            let (said, connection) = act(&database);
            fs::write(with_suffix(&database, ".said"), said).unwrap();
            std::io::stdin().read_to_end(&mut Vec::new()).unwrap();
            connection.close().unwrap();
        }
    }

    #[test]
    #[ignore = "a program for another test"]
    fn holds_a_database_alone() {
        Program::is_asked(|database| {
            let writer = Connection::open(database).unwrap();
            writer.execute_batch("PRAGMA locking_mode = EXCLUSIVE").unwrap();
            assert_eq!(last(&writer), 1);
            let log = fs::metadata(with_suffix(database, "-wal"));
            assert_eq!(log.map_or(0, |log| log.len()), 0);
            (String::new(), writer)
        });
    }

    #[test]
    #[ignore = "a program for another test"]
    fn tries_to_hold_a_database_alone() {
        Program::is_asked(|database| {
            let writer = Connection::open(database).unwrap();
            writer.busy_timeout(Duration::ZERO).unwrap();
            let is_held = writer.execute_batch("BEGIN EXCLUSIVE").is_ok();
            (is_held.to_string(), writer)
        });
    }

    /// A look at a file takes the locks of the process away when it is closed.
    #[test]
    fn a_second_reading_leaves_the_first_one_its_lock() {
        let written = Written::new();
        let writer = Connection::open(&written.path).unwrap();
        writer.execute_batch("PRAGMA journal_mode = DELETE").unwrap();
        writer.close().unwrap();
        std::thread::scope(|scope| {
            let look = |connection: &Connection| {
                assert_eq!(last(connection), 1);
                let second = scope.spawn(|| written.read(last).unwrap());
                std::thread::sleep(Duration::from_millis(100));
                let said = Program::start("tries_to_hold_a_database_alone", &written.path).end();
                (said, second)
            };
            let (said, second) = written.read(look).unwrap();
            assert_eq!((said.as_str(), second.join().unwrap()), ("false", 1));
        });
        let said = Program::start("tries_to_hold_a_database_alone", &written.path).end();
        assert_eq!(said, "true");
    }

    #[test]
    fn a_database_that_a_program_holds_alone_is_not_at_rest() {
        let written = Written::new();
        let before = written.files();
        assert_eq!(before.len(), 1);
        let program = Program::start("holds_a_database_alone", &written.path);
        let read = written.read(last);
        program.end();
        assert!(matches!(read, Err(Unread::Closed(_))), "{read:?}");
        assert_eq!(written.files(), before);
        assert_eq!(written.read(last).unwrap(), 1);
        assert_eq!(written.files(), before);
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

    /// SQLite deletes a log when it opens such a database, also to read it.
    #[test]
    fn a_log_that_outlived_its_database_is_left_alone() {
        for ending in ["-wal", "-journal"] {
            for left in ["", "what is left of the history"] {
                for database in ["", "\0"] {
                    let written = Written::new();
                    fs::write(&written.path, database).unwrap();
                    fs::write(with_suffix(&written.path, ending), left).unwrap();
                    let before = written.files();
                    let read = written.read(last_or_error);
                    let is_refused = ending == "-wal" && !left.is_empty();
                    assert_eq!(matches!(read, Err(Unread::Emptied)), is_refused, "{read:?}");
                    assert_eq!(written.files(), before);
                }
            }
        }
    }

    /// The computer went down in the middle of a change, perhaps the one that made it a database with a log.
    #[test]
    fn a_change_that_was_not_finished_is_not_read() {
        let written = Written::new();
        let writer = Connection::open(&written.path).unwrap();
        writer
            .execute_batch(
                "PRAGMA journal_mode = DELETE; PRAGMA cache_size = 1; BEGIN;
                WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
                INSERT INTO kept SELECT i || ' ' || hex(randomblob(100)) FROM n; UPDATE kept SET value = 0;",
            )
            .unwrap();
        let journal = with_suffix(&written.path, "-journal");
        let left = (fs::read(&written.path).unwrap(), fs::read(&journal).unwrap());
        writer.execute_batch("ROLLBACK").unwrap();
        writer.close().unwrap();
        for versions in [[1, 1], [2, 2]] {
            let mut database = left.0.clone();
            database[HEADER_BYTES - 2..HEADER_BYTES].copy_from_slice(&versions);
            fs::write(&written.path, database).unwrap();
            fs::write(&journal, &left.1).unwrap();
            let before = written.files();
            let read = written.read(last_or_error);
            assert!(matches!(read, Err(Unread::Closed(_))), "{versions:?} {read:?}");
            assert_eq!(written.files(), before);
        }
    }

    /// SQLite would wait for somebody to write to it.
    #[test]
    fn what_is_no_file_is_not_opened_beside_a_database() {
        for (ending, mode) in [("-wal", "WAL"), ("-journal", "WAL"), ("-journal", "DELETE")] {
            let written = Written::new();
            let writer = Connection::open(&written.path).unwrap();
            writer.pragma_update(None, "journal_mode", mode).unwrap();
            writer.close().unwrap();
            let pipe = with_suffix(&written.path, ending);
            rustix::fs::mkfifoat(rustix::fs::CWD, &pipe, rustix::fs::Mode::RWXU).unwrap();
            let read = written.read(last);
            assert!(matches!(read, Err(Unread::Unfit(HistoryFault::NotAFile))), "{read:?}");
        }
    }

    #[test]
    fn a_journal_that_comes_while_it_is_read_is_looked_at() {
        let written = Written::new();
        let looks = Cell::new(0);
        let read = written.read(|connection| {
            looks.set(looks.get() + 1);
            fs::write(with_suffix(&written.path, "-journal"), "").unwrap();
            last(connection)
        });
        assert_eq!((read.unwrap(), looks.get()), (1, 2));
    }

    #[test]
    fn a_log_that_cannot_be_looked_at_may_be_there() {
        let written = Written::new();
        // The longest name of a file has 255 bytes, so the one of the log is too long.
        let path = written.directory.path().join("d".repeat(253));
        fs::rename(&written.path, &path).unwrap();
        let read = read(&path, &CancellationToken::new(), |connection| Ok(last(connection)));
        assert!(matches!(read, Err(Unread::Unfit(_))), "{read:?}");
    }

    #[test]
    fn only_the_file_itself_is_read() {
        let written = Written::new();
        let link = written.directory.path().join("link.db");
        std::os::unix::fs::symlink(&written.path, &link).unwrap();
        fs::write(written.directory.path().join("other"), "").unwrap();
        let read = read(&link, &CancellationToken::new(), |connection| Ok(last(connection)));
        assert!(matches!(read, Err(Unread::Unfit(_))));
        let log = written.directory.path().join("history.db-wal");
        std::os::unix::fs::symlink(written.directory.path().join("other"), log).unwrap();
        assert!(matches!(written.read(last), Err(Unread::Unfit(_))));
    }
}
