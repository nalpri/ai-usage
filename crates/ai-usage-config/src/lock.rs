//! One writer at a time for a configuration file, in this process, in others and in the TypeScript application, which
//! uses the same lock.
//!
//! The lock is a file beside the one it protects. A writer that dies leaves it behind, so a lock is stale when its process
//! is gone, or when it is a minute old: a writer keeps it for milliseconds, and the system gives process numbers again.
//!
//! What can still go wrong: between the last look at a lock and its removal, or between the last look and the write,
//! another writer can come in. It takes a stall of a minute in the middle of a write, or three writers that meet on one
//! stale lock. Then one update can be lost, and the file is still a whole one. What may never be written twice goes through
//! [`ConfigLock::create`], which replaces nothing.
//!
//! A lock is written whole under a name that nobody else makes, and gets its own by a hard link, which replaces nothing.
//! So whoever sees it knows whose it is, and a writer that is killed while it takes the lock stops nobody. It may leave
//! the first name, which the next writer removes by the rule for a stale lock. A writer that waits keeps what it wrote: the
//! lock is free for so short a time that it would come too late with writing it. On a file system without hard links nothing
//! is written, and the error says so. The lease of the store needs them too.
//!
//! The TypeScript application creates the lock first and says then whose it is. When it is killed between the two, the
//! others wait until that lock is a minute old.

use std::ffi::OsStr;
use std::fs::{File, Metadata, OpenOptions, Permissions};
use std::io::{self, Read as _, Write as _};
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ai_usage_platform::clock::Clock;
use rustix::fs::OFlags;
use rustix::io::Errno;
use rustix::process::{Pid, getpid, test_kill_process};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::error::ConfigFault;
use crate::private_files::{create, ensure_private_directory, metadata_of, replace};

const LONGEST_WAIT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(10);
const EXPIRATION_MS: i64 = 60_000;
/// How old a lock may be when it gets its name, so that enough is left of the minute. No writer waits for so long.
const OLDEST_NEW: Duration = Duration::from_secs(30);
const LARGEST: u64 = 1024;

/// When a writer that starts to wait now gives up.
pub(crate) fn deadline() -> Instant {
    Instant::now() + LONGEST_WAIT
}

/// The right to write a file, until it is dropped.
#[derive(Debug)]
pub(crate) struct ConfigLock {
    file: PathBuf,
    /// The file under the one name all writers know it by, for messages.
    canonical: PathBuf,
    path: PathBuf,
    held: Seen,
}

impl ConfigLock {
    /// Waits for the other writers of `file`. The directory is created when it is missing.
    pub(crate) fn acquire(file: &Path, clock: &Clock, deadline: Instant) -> Result<Self, ConfigFault> {
        let (Some(directory), Some(name)) = (file.parent(), file.file_name()) else {
            return Err(ConfigFault::UnsafeFile(file.to_path_buf()));
        };
        ensure_private_directory(directory)?;
        let canonical = directory.canonicalize().map_err(ConfigFault::Io)?.join(name);
        let mut path = canonical.clone().into_os_string();
        path.push(".lock");
        let path = PathBuf::from(path);
        let held = wait_for(&path, clock, deadline)?.ok_or_else(|| ConfigFault::LockTimeout(canonical.clone()))?;
        remove_abandoned(&path, clock);
        Ok(Self {
            file: file.to_path_buf(),
            canonical,
            path,
            held,
        })
    }

    /// Creates the file. One that is there all the same stays, and the answer is `false`.
    pub(crate) fn create(&self, text: &str) -> Result<bool, ConfigFault> {
        self.require_right()?;
        create(&self.file, text)
    }

    pub(crate) fn replace(&self, text: &str) -> Result<(), ConfigFault> {
        self.require_right()?;
        replace(&self.file, text)
    }

    /// Another writer may have taken the lock for a stale one meanwhile, and a link the place of the directory.
    fn require_right(&self) -> Result<(), ConfigFault> {
        if !self.held.is_still(&self.path) {
            return Err(ConfigFault::LockLost(self.canonical.clone()));
        }
        self.file.parent().map_or(Ok(()), ensure_private_directory)
    }
}

impl Drop for ConfigLock {
    fn drop(&mut self) {
        // One that stays behind is stale as soon as this process ends.
        self.held.remove(&self.path);
    }
}

/// Takes the lock as soon as it is free. `None` when that takes too long.
fn wait_for(lock: &Path, clock: &Clock, deadline: Instant) -> Result<Option<Seen>, ConfigFault> {
    let mut prepared = Prepared::new(lock, clock).map_err(ConfigFault::Io)?;
    loop {
        match metadata_of(lock)? {
            None => {
                if let Some(held) = prepared.take(lock, clock)? {
                    return Ok(Some(held));
                }
            }
            Some(metadata) if metadata.is_symlink() => return Err(ConfigFault::LockIsLink(lock.to_path_buf())),
            Some(_) if remove_if_stale(lock, clock) => continue,
            Some(_) => {}
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        std::thread::sleep(POLL);
    }
}

enum Naming {
    Held(Seen),
    /// By another writer.
    Taken,
    /// The writer was held up, and what it had prepared is of no use any more.
    TooLate,
}

/// A lock that says whose it is, under a name that nobody else makes. The name goes when this does.
struct Prepared {
    path: PathBuf,
    owner: String,
    made: Instant,
}

impl Prepared {
    fn new(lock: &Path, clock: &Clock) -> io::Result<Self> {
        let made = Instant::now();
        let owner = Uuid::new_v4().to_string();
        let mut path = lock.as_os_str().to_owned();
        path.push(format!(".{}.{owner}.tmp", std::process::id()));
        let path = PathBuf::from(path);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
        let prepared = Self { path, owner, made };
        sign(&file, &prepared.owner, clock)?;
        Ok(prepared)
    }

    /// Whether a file beside `lock` has such a name. A person may keep a copy of a lock under another one.
    fn has_made(name: &OsStr, lock: &OsStr) -> bool {
        let rest = name.as_bytes().strip_prefix(lock.as_bytes());
        let rest = rest.and_then(|rest| str::from_utf8(rest).ok());
        let parts = rest.and_then(|rest| rest.strip_prefix('.')?.strip_suffix(".tmp")?.split_once('.'));
        parts.is_some_and(|(process, owner)| {
            process.parse::<u32>().is_ok_and(|number| number.to_string() == process)
                && Uuid::try_parse(owner).is_ok_and(|id| id.to_string() == owner)
        })
    }

    /// Takes a lock that was free a moment ago. A writer that was held up may be past the end of its wait, so it tries with
    /// a new one at once.
    fn take(&mut self, lock: &Path, clock: &Clock) -> Result<Option<Seen>, ConfigFault> {
        let mut naming = self.give_name(lock)?;
        if matches!(naming, Naming::TooLate) {
            *self = Self::new(lock, clock).map_err(ConfigFault::Io)?;
            naming = self.give_name(lock)?;
        }
        match naming {
            Naming::Held(held) => Ok(Some(held)),
            Naming::Taken | Naming::TooLate => Ok(None),
        }
    }

    /// Gives it the name that all writers know, unless another lock has it.
    fn give_name(&self, lock: &Path) -> Result<Naming, ConfigFault> {
        self.outcome(rustix::fs::link(&self.path, lock), lock)
    }

    /// The name tells more than the answer does: on a network file system the lock can have it although the answer is that
    /// it was taken. It is also read again because not every file system gives one inode number to both names.
    fn outcome(&self, answer: Result<(), Errno>, lock: &Path) -> Result<Naming, ConfigFault> {
        let held = match Seen::read(lock) {
            Ok(found) => found.filter(|found| found.is_of(&self.owner)),
            Err(error) => {
                let is_ours = self.is_at(lock);
                if is_ours {
                    // This process would wait for itself.
                    drop(std::fs::remove_file(lock));
                }
                if is_ours || answer.is_ok() {
                    return Err(ConfigFault::Io(error));
                }
                None
            }
        };
        match (held, answer) {
            // To the others it is stale soon, and one of them may be about to replace it. The dates do not tell when the
            // answer of a network file system came late.
            (Some(held), _) if held.was_named_late() || self.made.elapsed() >= OLDEST_NEW => {
                held.remove(lock);
                Ok(Naming::TooLate)
            }
            (Some(held), _) => Ok(Naming::Held(held)),
            (None, Ok(()) | Err(Errno::EXIST)) => Ok(Naming::Taken),
            // Another writer took it for one that was abandoned.
            (None, Err(Errno::NOENT)) => Ok(Naming::TooLate),
            // The file was created beside it, so it is not the directory that refuses.
            (None, Err(Errno::PERM | Errno::NOTSUP | Errno::NOSYS)) => {
                Err(ConfigFault::NoHardLinks(lock.to_path_buf()))
            }
            (None, Err(error)) => Err(ConfigFault::Io(error.into())),
        }
    }

    /// Told without opening either of them, for it can be a descriptor that is missing.
    fn is_at(&self, lock: &Path) -> bool {
        let (Ok(ours), Ok(there)) = (std::fs::symlink_metadata(&self.path), std::fs::symlink_metadata(lock)) else {
            return false;
        };
        (ours.dev(), ours.ino()) == (there.dev(), there.ino())
    }
}

impl Drop for Prepared {
    fn drop(&mut self) {
        // The next writer removes one that stays behind.
        drop(std::fs::remove_file(&self.path));
    }
}

/// Removes what writers left that were killed while they made a lock. Whoever holds the lock does it. One that cannot be
/// removed is in nobody's way, and the next writer tries again.
fn remove_abandoned(lock: &Path, clock: &Clock) {
    let (Some(directory), Some(name)) = (lock.parent(), lock.file_name()) else {
        return;
    };
    let entries = std::fs::read_dir(directory).into_iter().flatten().flatten();
    for entry in entries.filter(|entry| Prepared::has_made(&entry.file_name(), name)) {
        remove_if_stale(&entry.path(), clock);
    }
}

fn remove_if_stale(path: &Path, clock: &Clock) -> bool {
    Seen::at(path).is_some_and(|seen| seen.is_stale(clock) && seen.remove(path))
}

/// Says in the lock whose it is.
fn sign(mut lock: &File, owner: &str, clock: &Clock) -> io::Result<()> {
    let line = json!({
        "createdAt": format!("{:.3}", clock.now()),
        "hostname": host_name(),
        "ownerId": owner,
        "pid": getpid().as_raw_nonzero(),
        "version": 1,
    });
    // The umask may have closed it to its owner too, and then nobody could tell whose it is.
    lock.set_permissions(Permissions::from_mode(0o600))?;
    lock.write_all(format!("{line}\n").as_bytes())?;
    lock.sync_all()
}

pub(crate) fn host_name() -> String {
    rustix::system::uname().nodename().to_string_lossy().into_owned()
}

#[derive(Debug)]
struct Owner {
    host: String,
    id: String,
    pid: Pid,
}

impl Owner {
    fn parse(line: &[u8]) -> Option<Self> {
        let line: Value = serde_json::from_slice(line).ok()?;
        let text = |name: &str| line.get(name)?.as_str().map(str::to_owned);
        text("createdAt")?;
        (line.get("version")?.as_u64()? == 1).then_some(())?;
        Some(Self {
            host: text("hostname")?,
            id: text("ownerId")?,
            pid: process(line.get("pid")?)?,
        })
    }

    /// Whether the process is known to be gone. Of another host nothing is known.
    fn is_gone(&self) -> bool {
        self.host == host_name() && test_kill_process(self.pid) == Err(Errno::SRCH)
    }
}

/// The process a number names. To the system, one below 1 means a group of them.
fn process(number: &Value) -> Option<Pid> {
    let number: i32 = number.as_i64()?.try_into().ok()?;
    if number > 0 { Pid::from_raw(number) } else { None }
}

/// A lock as it was when somebody looked at it.
#[derive(Debug)]
struct Seen {
    device: u64,
    inode: u64,
    modified: (i64, i64),
    /// When it got its name, unless something was done to it since.
    changed: (i64, i64),
    /// Whose it is. Half a line, or one of another kind, names nobody.
    owner: Option<Owner>,
    size: u64,
}

impl Seen {
    fn new(metadata: &Metadata, owner: Option<Owner>) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
            owner,
            size: metadata.size(),
        }
    }

    /// One that cannot be read is nobody's to remove.
    fn at(path: &Path) -> Option<Self> {
        Self::read(path).ok().flatten()
    }

    /// `None` when no file is there.
    fn read(path: &Path) -> io::Result<Option<Self>> {
        let flags = OFlags::NOFOLLOW | OFlags::NONBLOCK;
        let mut options = OpenOptions::new();
        options.read(true).custom_flags(flags.bits().cast_signed());
        let file = match options.open(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            file => file?,
        };
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Ok(None);
        }
        let mut line = Vec::new();
        file.take(LARGEST + 1).read_to_end(&mut line)?;
        let is_whole = metadata.size() <= LARGEST;
        let owner = if is_whole { Owner::parse(&line) } else { None };
        Ok(Some(Self::new(&metadata, owner)))
    }

    fn is_of(&self, owner_id: &str) -> bool {
        self.owner.as_ref().is_some_and(|owner| owner.id == owner_id)
    }

    /// Whether its writer was held up before the lock had its name. The file system gave both dates, so the clock of this
    /// process says nothing of it.
    fn was_named_late(&self) -> bool {
        let age = ms(self.changed).saturating_sub(ms(self.modified));
        u64::try_from(age).is_ok_and(|age| Duration::from_millis(age) >= OLDEST_NEW)
    }

    fn is_stale(&self, clock: &Clock) -> bool {
        let age = clock.now().as_millisecond().saturating_sub(ms(self.modified));
        age >= EXPIRATION_MS || self.owner.as_ref().is_some_and(Owner::is_gone)
    }

    /// Whether the same lock is still there. A freed inode is given again at once, so a new lock can look like this one,
    /// and only its owner tells them apart.
    fn is_still(&self, path: &Path) -> bool {
        let Some(now) = Self::at(path) else {
            return false;
        };
        let is_same_file = (now.device, now.inode) == (self.device, self.inode);
        is_same_file
            && match &self.owner {
                Some(owner) => now.is_of(&owner.id),
                None => (now.size, now.modified) == (self.size, self.modified),
            }
    }

    fn remove(&self, path: &Path) -> bool {
        self.is_still(path) && std::fs::remove_file(path).is_ok()
    }
}

fn ms((seconds, nanoseconds): (i64, i64)) -> i64 {
    seconds.saturating_mul(1000).saturating_add(nanoseconds / 1_000_000)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, Ordering};

    use tempfile::TempDir;

    use super::*;

    struct Fixture {
        directory: TempDir,
        clock: Clock,
    }

    impl Fixture {
        fn new() -> Self {
            Self {
                directory: TempDir::new().unwrap(),
                clock: Clock::from_environment().unwrap(),
            }
        }

        fn file(&self) -> PathBuf {
            self.directory.path().join("config.json")
        }

        fn lock(&self) -> PathBuf {
            self.directory.path().join("config.json.lock")
        }

        /// Where a lock is before it has its name.
        fn prepared(&self, number: u32) -> PathBuf {
            self.directory.path().join(prepared_name(number))
        }

        fn write_lock(&self, owner_id: &str, host: &str, pid: u32) {
            let line = json!({
                "createdAt": "2026-12-23T10:00:00.000Z", "hostname": host, "ownerId": owner_id, "pid": pid, "version": 1,
            });
            fs::write(self.lock(), format!("{line}\n")).unwrap();
        }

        fn age_lock(&self, age: Duration) {
            make_older(&File::options().write(true).open(self.lock()).unwrap(), age);
        }

        fn acquire(&self) -> Result<ConfigLock, ConfigFault> {
            ConfigLock::acquire(&self.file(), &self.clock, Instant::now() + Duration::from_millis(50))
        }

        fn prepare(&self) -> Prepared {
            Prepared::new(&self.lock(), &self.clock).unwrap()
        }

        fn names(&self) -> Vec<String> {
            let entries = fs::read_dir(self.directory.path()).unwrap();
            entries
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect()
        }
    }

    fn make_older(file: &File, age: Duration) {
        let modified = file.metadata().unwrap().modified().unwrap();
        file.set_modified(modified - age).unwrap();
    }

    fn exited_process() -> u32 {
        let mut process = Command::new("true").spawn().unwrap();
        process.wait().unwrap();
        process.id()
    }

    fn prepared_name(number: u32) -> String {
        format!("config.json.lock.{number}.{}.tmp", Uuid::from_u128(number.into()))
    }

    const MINUTE: Duration = Duration::from_secs(61);

    #[test]
    fn a_lock_is_what_the_typescript_application_writes_and_is_gone_afterwards() {
        let fixture = Fixture::new();
        let lock = fixture.acquire().unwrap();
        let text = fs::read_to_string(fixture.lock()).unwrap();
        let line: Value = serde_json::from_str(&text).unwrap();
        let names: Vec<&String> = line.as_object().unwrap().keys().collect();
        assert_eq!(names, ["createdAt", "hostname", "ownerId", "pid", "version"]);
        assert!(text.ends_with("}\n"));
        assert_eq!(line["pid"], std::process::id());
        assert_eq!(
            line["createdAt"].as_str().unwrap().len(),
            "2026-12-23T10:00:00.000Z".len()
        );
        assert_eq!(fs::metadata(fixture.lock()).unwrap().mode() & 0o777, 0o600);
        assert!(lock.create("{}\n").unwrap());
        drop(lock);
        assert_eq!(fixture.names(), ["config.json"]);
    }

    #[test]
    fn a_lock_in_use_is_waited_for() {
        let fixture = Fixture::new();
        let lock = fixture.acquire().unwrap();
        let refused = fixture.acquire().unwrap_err();
        assert!(matches!(refused, ConfigFault::LockTimeout(_)), "{refused}");
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| ConfigLock::acquire(&fixture.file(), &fixture.clock, deadline()).map(drop));
            std::thread::sleep(Duration::from_millis(50));
            assert!(!waiting.is_finished());
            drop(lock);
            waiting.join().unwrap().unwrap();
        });

        // A line that names nobody may be one that the TypeScript application is just writing.
        fs::write(fixture.lock(), r#"{"createdAt":"#).unwrap();
        assert!(matches!(fixture.acquire(), Err(ConfigFault::LockTimeout(_))));
        // Nothing is known of the processes of another host.
        fixture.write_lock("other", "elsewhere.invalid", exited_process());
        assert!(matches!(fixture.acquire(), Err(ConfigFault::LockTimeout(_))));
    }

    #[test]
    fn a_stale_lock_is_replaced() {
        let fixture = Fixture::new();
        fixture.write_lock("exited", &host_name(), exited_process());
        fixture.acquire().unwrap();

        for (host, pid) in [(host_name(), std::process::id()), ("elsewhere.invalid".to_owned(), 1)] {
            fixture.write_lock("a minute old", &host, pid);
            fixture.age_lock(MINUTE);
            fixture.acquire().unwrap();
        }
        let line = |pid: i64| {
            let host = host_name();
            json!({ "createdAt": "", "hostname": host, "ownerId": "damaged", "pid": pid, "version": 1 }).to_string()
        };
        let long = "x".repeat(2000);
        for text in ["", r#"{"createdAt":"#, &long, &line(0), &line(-1), &line(i64::MAX)] {
            fs::write(fixture.lock(), text).unwrap();
            assert!(matches!(fixture.acquire(), Err(ConfigFault::LockTimeout(_))), "{text}");
            fixture.age_lock(MINUTE);
            fixture.acquire().unwrap();
        }
        assert!(fixture.names().is_empty());
    }

    /// Whoever looks at it, and whenever.
    #[test]
    fn a_lock_says_from_the_first_moment_whose_it_is() {
        let fixture = Fixture::new();
        let is_over = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let looking = scope.spawn(|| {
                let (mut seen, mut unsigned) = (0, 0);
                while !is_over.load(Ordering::Relaxed) {
                    if let Some(lock) = Seen::at(&fixture.lock()) {
                        seen += 1;
                        unsigned += usize::from(lock.owner.is_none());
                    }
                }
                (seen, unsigned)
            });
            for _ in 0..100 {
                drop(fixture.acquire());
            }
            is_over.store(true, Ordering::Relaxed);
            let (seen, unsigned) = looking.join().unwrap();
            assert!(seen > 0);
            assert_eq!(unsigned, 0, "of {seen}");
        });
        assert!(fixture.names().is_empty());
    }

    #[test]
    fn a_name_that_is_taken_leaves_the_lock_that_has_it() {
        let fixture = Fixture::new();
        fixture.write_lock("another writer", &host_name(), std::process::id());
        let written = fs::read_to_string(fixture.lock()).unwrap();
        let prepared = fixture.prepare();
        assert!(matches!(prepared.give_name(&fixture.lock()).unwrap(), Naming::Taken));
        // It was there, and another writer took it for a stale one at once.
        assert!(matches!(
            prepared.outcome(Ok(()), &fixture.lock()).unwrap(),
            Naming::Taken
        ));
        drop(prepared);
        assert_eq!(fs::read_to_string(fixture.lock()).unwrap(), written);
        assert_eq!(fixture.names(), ["config.json.lock"]);
        // The other one can be done at any moment, and that is no error.
        fs::remove_file(fixture.lock()).unwrap();
        assert!(Seen::read(&fixture.lock()).unwrap().is_none());
    }

    /// Some network file systems say that the name was taken when the answer to the first attempt was lost.
    #[test]
    fn a_lock_that_has_the_name_is_held_whatever_the_answer_was() {
        let fixture = Fixture::new();
        let prepared = fixture.prepare();
        fs::hard_link(&prepared.path, fixture.lock()).unwrap();
        for answer in [Ok(()), Err(Errno::EXIST), Err(Errno::IO)] {
            assert!(matches!(
                prepared.outcome(answer, &fixture.lock()).unwrap(),
                Naming::Held(_)
            ));
        }
    }

    /// The process would wait for itself.
    #[test]
    fn a_lock_that_cannot_be_read_is_given_back() {
        // The administrator can read all of them.
        if rustix::process::geteuid().is_root() {
            return;
        }
        let fixture = Fixture::new();
        let prepared = fixture.prepare();
        fs::set_permissions(&prepared.path, Permissions::from_mode(0o0)).unwrap();
        for answer in [Ok(()), Err(Errno::EXIST)] {
            fs::hard_link(&prepared.path, fixture.lock()).unwrap();
            let refused = prepared.outcome(answer, &fixture.lock());
            assert!(matches!(refused, Err(ConfigFault::Io(error)) if error.kind() == io::ErrorKind::PermissionDenied));
            assert!(!fixture.lock().exists());
        }

        // The one of another writer stays.
        fixture.write_lock("another writer", &host_name(), std::process::id());
        fs::set_permissions(fixture.lock(), Permissions::from_mode(0o0)).unwrap();
        assert!(matches!(
            prepared.outcome(Err(Errno::EXIST), &fixture.lock()),
            Ok(Naming::Taken)
        ));
        assert!(matches!(
            prepared.outcome(Ok(()), &fixture.lock()),
            Err(ConfigFault::Io(_))
        ));
        assert!(fixture.lock().exists());
    }

    /// The others would take it for a stale one soon, and two would write at once.
    #[test]
    fn a_lock_that_gets_its_name_too_late_is_let_go() {
        let fixture = Fixture::new();
        for (age, is_held) in [(LONGEST_WAIT, true), (Duration::from_secs(31), false)] {
            let prepared = fixture.prepare();
            make_older(&File::options().write(true).open(&prepared.path).unwrap(), age);
            let named = prepared.give_name(&fixture.lock()).unwrap();
            assert!(matches!(named, Naming::Held(_)) == is_held && matches!(named, Naming::TooLate) != is_held);
            assert_eq!(fixture.lock().exists(), is_held);
            drop(fs::remove_file(fixture.lock()));
        }
        let prepared = fixture.prepare();
        fs::remove_file(&prepared.path).unwrap();
        assert!(matches!(prepared.give_name(&fixture.lock()).unwrap(), Naming::TooLate));

        // The name was given in time, and the answer came late.
        let mut prepared = fixture.prepare();
        prepared.made -= OLDEST_NEW;
        assert!(matches!(prepared.give_name(&fixture.lock()).unwrap(), Naming::TooLate));
        assert!(!fixture.lock().exists());
    }

    #[test]
    fn a_writer_that_was_held_up_tries_a_new_lock_at_once() {
        let fixture = Fixture::new();
        let mut prepared = fixture.prepare();
        let first = prepared.path.clone();
        prepared.made -= OLDEST_NEW;
        let held = prepared.take(&fixture.lock(), &fixture.clock).unwrap().unwrap();
        assert!(held.is_still(&fixture.lock()) && !first.exists());

        let mut slower = fixture.prepare();
        let first = slower.path.clone();
        assert!(slower.take(&fixture.lock(), &fixture.clock).unwrap().is_none());
        assert_eq!(slower.path, first);
        assert!(held.is_still(&fixture.lock()));
    }

    #[test]
    fn a_writer_that_waits_writes_its_lock_once_and_again_when_it_is_gone() {
        let fixture = Fixture::new();
        let lock = fixture.acquire().unwrap();
        let names = || {
            let names = fixture.names().into_iter();
            let mut names: Vec<String> = names.filter(|name| name.ends_with(".tmp")).collect();
            names.sort();
            names
        };
        let first_name = || {
            let end = deadline();
            while names().is_empty() {
                assert!(Instant::now() < end, "no writer waits");
                std::thread::sleep(Duration::from_millis(1));
            }
            names()
        };
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| ConfigLock::acquire(&fixture.file(), &fixture.clock, deadline()).map(drop));
            let first = first_name();
            assert_eq!(first.len(), 1);
            std::thread::sleep(5 * POLL);
            assert_eq!(names(), first);
            fs::remove_file(fixture.directory.path().join(&first[0])).unwrap();
            drop(lock);
            waiting.join().unwrap().unwrap();
        });
        assert!(fixture.names().is_empty());

        // Nor does one stay when a writer gives up.
        let lock = fixture.acquire().unwrap();
        fixture.acquire().unwrap_err();
        assert!(names().is_empty());
        drop(lock);
    }

    #[test]
    fn a_lock_that_gets_no_name_says_why() {
        let fixture = Fixture::new();
        let prepared = fixture.prepare();
        let refused = |error| prepared.outcome(Err(error), &fixture.lock()).map(drop).unwrap_err();
        for without in [Errno::PERM, Errno::NOTSUP, Errno::NOSYS] {
            let expected = "ai-usage config lock needs a file system with hard links: ";
            assert_eq!(
                refused(without).to_string(),
                format!("{expected}{}", fixture.lock().display())
            );
        }
        assert!(matches!(refused(Errno::NOSPC), ConfigFault::Io(_)));
    }

    /// Of a writer that was killed before it removed the first one.
    #[test]
    fn a_stale_lock_with_both_names_is_replaced() {
        let fixture = Fixture::new();
        fixture.write_lock("killed", &host_name(), exited_process());
        fs::hard_link(fixture.lock(), fixture.prepared(1)).unwrap();
        fixture.acquire().unwrap();
        assert!(fixture.names().is_empty());
    }

    #[test]
    fn what_killed_writers_left_is_removed_by_the_next_one() {
        let fixture = Fixture::new();
        let leave = |number: u32, age: Duration| {
            fixture.age_lock(age);
            fs::rename(fixture.lock(), fixture.prepared(number)).unwrap();
        };
        let (gone, here) = (exited_process(), std::process::id());
        let (killed, held_up, at_work, cut_off, begun, link) = (1, 2, 3, 4, 5, 6);
        for (number, pid, age) in [
            (killed, gone, Duration::ZERO),
            (held_up, here, MINUTE),
            (at_work, here, Duration::ZERO),
        ] {
            fixture.write_lock("prepared", &host_name(), pid);
            leave(number, age);
        }
        for (number, age) in [(cut_off, MINUTE), (begun, Duration::ZERO)] {
            fs::write(fixture.lock(), "").unwrap();
            leave(number, age);
        }
        symlink("elsewhere", fixture.prepared(link)).unwrap();
        // What belongs to other files, and what a person keeps.
        let name = prepared_name(1);
        let others = [
            name.replace(".lock", ""),
            name.replace("config", "machine"),
            name.replace(".lock", ".locks"),
            name.replace(".lock.", ".lock"),
            name.replace(".tmp", ""),
            name.replace(".tmp", ".tmp.old"),
            name.replace(".1.", "."),
            name.replace(".1.", ".01."),
            name.replace(".1.", ".me."),
            name.replace('-', ""),
            name.replace("-0000", "-000A"),
            "config.json.lock.backup.tmp".to_owned(),
            "config.json.lock.1.backup.tmp".to_owned(),
            "config.json.lock.tmp".to_owned(),
        ];
        for name in &others {
            fs::copy(fixture.prepared(killed), fixture.directory.path().join(name)).unwrap();
        }

        fixture.acquire().unwrap();
        let mut names = fixture.names();
        names.sort();
        let mut expected: Vec<String> = [at_work, begun, link].map(prepared_name).into();
        expected.extend(others);
        expected.sort();
        assert_eq!(names, expected);
    }

    #[test]
    fn a_lock_that_is_a_link_is_refused() {
        let fixture = Fixture::new();
        symlink("elsewhere", fixture.lock()).unwrap();
        assert!(matches!(fixture.acquire(), Err(ConfigFault::LockIsLink(_))));
    }

    /// Written again in place, a new lock has the inode of the old one, as when the system gives it again.
    #[test]
    fn a_lock_somebody_else_took_meanwhile_is_left_alone() {
        let fixture = Fixture::new();
        fixture.write_lock("stale", &host_name(), std::process::id());
        fixture.age_lock(MINUTE);
        let judged = Seen::at(&fixture.lock()).unwrap();
        assert!(judged.is_stale(&fixture.clock));
        fixture.write_lock("another writer", &host_name(), std::process::id());
        assert!(!judged.remove(&fixture.lock()));

        fs::write(fixture.lock(), "nobody").unwrap();
        fixture.age_lock(MINUTE);
        let judged = Seen::at(&fixture.lock()).unwrap();
        fs::write(fixture.lock(), "anyone").unwrap();
        assert!(!judged.remove(&fixture.lock()));
        assert!(fixture.lock().exists());
    }

    #[test]
    fn a_writer_that_lost_its_lock_writes_nothing() {
        let fixture = Fixture::new();
        let lock = fixture.acquire().unwrap();
        fixture.write_lock("another writer", &host_name(), std::process::id());
        let written = fs::read_to_string(fixture.lock()).unwrap();
        let refused = lock.create("").unwrap_err();
        assert!(matches!(refused, ConfigFault::LockLost(_)), "{refused}");
        drop(lock);
        assert!(!fixture.file().exists());
        assert_eq!(fs::read_to_string(fixture.lock()).unwrap(), written);
    }

    #[test]
    fn a_directory_that_a_link_replaced_meanwhile_is_not_written_to() {
        let root = TempDir::new().unwrap();
        let directory = root.path().join("directory");
        let file = directory.join("config.json");
        let lock = ConfigLock::acquire(&file, &Clock::from_environment().unwrap(), deadline()).unwrap();
        let moved = root.path().join("moved");
        fs::rename(&directory, &moved).unwrap();
        symlink(&moved, &directory).unwrap();
        for refused in [lock.create("{}").map(drop), lock.replace("{}")] {
            assert!(matches!(refused, Err(ConfigFault::UnsafeDirectory(_))));
        }
        assert!(!file.exists());
    }
}
