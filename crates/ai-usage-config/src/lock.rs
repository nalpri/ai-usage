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
//! the first name, which the next writer removes by the rule for a stale lock. On a file system without hard links nothing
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
const LARGEST: u64 = 1024;
const PREPARED_SUFFIX: &str = ".tmp";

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
        let held = loop {
            match metadata_of(&path)? {
                None => {
                    if let Some(held) = take(&path, clock)? {
                        break held;
                    }
                }
                Some(metadata) if metadata.is_symlink() => return Err(ConfigFault::LockIsLink(path)),
                Some(_) if remove_if_stale(&path, clock) => continue,
                Some(_) => {}
            }
            if Instant::now() >= deadline {
                return Err(ConfigFault::LockTimeout(canonical));
            }
            std::thread::sleep(POLL);
        };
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

/// The name under which a lock is written, for as long as this lives.
struct Prepared(PathBuf);

impl Drop for Prepared {
    fn drop(&mut self) {
        // The next writer removes one that stays behind.
        drop(std::fs::remove_file(&self.0));
    }
}

/// Makes a lock that says whose it is and gives it the name that all writers know. `None` when another one has the name.
fn take(path: &Path, clock: &Clock) -> Result<Option<Seen>, ConfigFault> {
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".{}.{}{PREPARED_SUFFIX}", std::process::id(), Uuid::new_v4()));
    let prepared = Prepared(PathBuf::from(name));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&prepared.0)
        .map_err(ConfigFault::Io)?;
    let owner = sign(&file, clock).map_err(ConfigFault::Io)?;
    if !is_named(rustix::fs::link(&prepared.0, path), path)? {
        return Ok(None);
    }
    // As the others see it: not every file system gives one inode number to both names.
    Ok(Seen::at(path).filter(|seen| seen.is_of(&owner)))
}

/// Whether the lock got its name.
fn is_named(linked: Result<(), Errno>, path: &Path) -> Result<bool, ConfigFault> {
    match linked {
        Ok(()) => Ok(true),
        // The second is for a writer that was held up for so long that its first name was removed as abandoned.
        Err(Errno::EXIST | Errno::NOENT) => Ok(false),
        // The file was just created beside it, so it is not the directory that refuses.
        Err(Errno::PERM | Errno::NOTSUP | Errno::NOSYS) => Err(ConfigFault::NoHardLinks(path.to_path_buf())),
        Err(error) => Err(ConfigFault::Io(error.into())),
    }
}

/// Removes what writers left that were killed while they made a lock. Whoever holds the lock does it. One that cannot be
/// removed is in nobody's way, and the next writer tries again.
fn remove_abandoned(lock: &Path, clock: &Clock) {
    let (Some(directory), Some(name)) = (lock.parent(), lock.file_name()) else {
        return;
    };
    let is_prepared = |found: &OsStr| {
        let rest = found.as_bytes().strip_prefix(name.as_bytes());
        rest.is_some_and(|rest| rest.starts_with(b".") && rest.ends_with(PREPARED_SUFFIX.as_bytes()))
    };
    let entries = std::fs::read_dir(directory).into_iter().flatten().flatten();
    for entry in entries.filter(|entry| is_prepared(&entry.file_name())) {
        remove_if_stale(&entry.path(), clock);
    }
}

fn remove_if_stale(path: &Path, clock: &Clock) -> bool {
    Seen::at(path).is_some_and(|seen| seen.is_stale(clock) && seen.remove(path))
}

/// Says in the lock whose it is, and answers the id of this owner.
fn sign(mut lock: &File, clock: &Clock) -> io::Result<String> {
    let owner = Owner {
        host: host_name(),
        id: Uuid::new_v4().to_string(),
        pid: getpid(),
    };
    let line = json!({
        "createdAt": format!("{:.3}", clock.now()),
        "hostname": owner.host,
        "ownerId": owner.id,
        "pid": owner.pid.as_raw_nonzero(),
        "version": 1,
    });
    // The umask may have closed it to its owner too, and then nobody could tell whose it is.
    lock.set_permissions(Permissions::from_mode(0o600))?;
    lock.write_all(format!("{line}\n").as_bytes())?;
    lock.sync_all()?;
    Ok(owner.id)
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
            owner,
            size: metadata.size(),
        }
    }

    fn at(path: &Path) -> Option<Self> {
        let flags = OFlags::NOFOLLOW | OFlags::NONBLOCK;
        let mut options = OpenOptions::new();
        options.read(true).custom_flags(flags.bits().try_into().ok()?);
        let file = options.open(path).ok()?;
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() {
            return None;
        }
        let mut line = Vec::new();
        file.take(LARGEST + 1).read_to_end(&mut line).ok()?;
        let is_whole = metadata.size() <= LARGEST;
        let owner = if is_whole { Owner::parse(&line) } else { None };
        Some(Self::new(&metadata, owner))
    }

    fn is_of(&self, owner_id: &str) -> bool {
        self.owner.as_ref().is_some_and(|owner| owner.id == owner_id)
    }

    fn is_stale(&self, clock: &Clock) -> bool {
        let (seconds, nanoseconds) = self.modified;
        let modified = seconds.saturating_mul(1000).saturating_add(nanoseconds / 1_000_000);
        let age = clock.now().as_millisecond().saturating_sub(modified);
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
        fn prepared(&self, middle: &str) -> PathBuf {
            self.directory.path().join(format!("config.json.lock.{middle}.tmp"))
        }

        fn write_lock(&self, owner_id: &str, host: &str, pid: u32) {
            let line = json!({
                "createdAt": "2026-12-23T10:00:00.000Z", "hostname": host, "ownerId": owner_id, "pid": pid, "version": 1,
            });
            fs::write(self.lock(), format!("{line}\n")).unwrap();
        }

        fn age_lock(&self, age: Duration) {
            let lock = File::options().write(true).open(self.lock()).unwrap();
            let modified = lock.metadata().unwrap().modified().unwrap();
            lock.set_modified(modified - age).unwrap();
        }

        fn acquire(&self) -> Result<ConfigLock, ConfigFault> {
            ConfigLock::acquire(&self.file(), &self.clock, Instant::now() + Duration::from_millis(50))
        }

        fn names(&self) -> Vec<String> {
            let entries = fs::read_dir(self.directory.path()).unwrap();
            entries
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect()
        }
    }

    fn exited_process() -> u32 {
        let mut process = Command::new("true").spawn().unwrap();
        process.wait().unwrap();
        process.id()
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
        assert!(take(&fixture.lock(), &fixture.clock).unwrap().is_none());
        assert_eq!(fs::read_to_string(fixture.lock()).unwrap(), written);
        assert_eq!(fixture.names(), ["config.json.lock"]);
    }

    #[test]
    fn a_lock_that_gets_no_name_says_why() {
        let named = |error| is_named(Err(error), Path::new("/home/config.json.lock"));
        assert!(!named(Errno::EXIST).unwrap());
        assert!(!named(Errno::NOENT).unwrap());
        for without in [Errno::PERM, Errno::NOTSUP, Errno::NOSYS] {
            assert_eq!(
                named(without).unwrap_err().to_string(),
                "ai-usage config lock needs a file system with hard links: /home/config.json.lock"
            );
        }
        assert!(matches!(named(Errno::NOSPC), Err(ConfigFault::Io(_))));
    }

    /// Of a writer that was killed before it removed the first one.
    #[test]
    fn a_stale_lock_with_both_names_is_replaced() {
        let fixture = Fixture::new();
        fixture.write_lock("killed", &host_name(), exited_process());
        fs::hard_link(fixture.lock(), fixture.prepared("1.one")).unwrap();
        fixture.acquire().unwrap();
        assert!(fixture.names().is_empty());
    }

    #[test]
    fn what_killed_writers_left_is_removed_by_the_next_one() {
        let fixture = Fixture::new();
        let leave = |name: &str, age: Duration| {
            fixture.age_lock(age);
            fs::rename(fixture.lock(), fixture.prepared(name)).unwrap();
        };
        let (gone, here) = (exited_process(), std::process::id());
        for (name, pid, age) in [
            ("1.killed", gone, Duration::ZERO),
            ("1.held-up", here, MINUTE),
            ("1.at-work", here, Duration::ZERO),
        ] {
            fixture.write_lock(name, &host_name(), pid);
            leave(name, age);
        }
        for (name, age) in [("1.cut-off", MINUTE), ("1.begun", Duration::ZERO)] {
            fs::write(fixture.lock(), "").unwrap();
            leave(name, age);
        }
        symlink("elsewhere", fixture.prepared("1.link")).unwrap();
        // What belongs to other files and other programs.
        let others = [
            "config.json.1.one.tmp",
            "config.json.lock.old",
            "config.json.locks.tmp",
            "machine.json.lock.1.one.tmp",
        ];
        for name in others {
            fs::copy(fixture.prepared("1.killed"), fixture.directory.path().join(name)).unwrap();
        }

        fixture.acquire().unwrap();
        let mut names = fixture.names();
        names.sort();
        let stay = ["1.at-work", "1.begun", "1.link"].map(|name| format!("config.json.lock.{name}.tmp"));
        let mut expected: Vec<String> = others.map(str::to_owned).into_iter().chain(stay).collect();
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
