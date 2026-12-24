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
//! A writer that dies between the creation of its lock and its signature leaves one that names nobody. The others then
//! wait until it is a minute old.

use std::fs::{File, Metadata, OpenOptions, Permissions};
use std::io::{self, Read as _, Write as _};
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
use crate::private_files::{create, ensure_private_directory, replace};

const LONGEST_WAIT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(10);
const EXPIRATION_MS: i64 = 60_000;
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
        let created = loop {
            match OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path) {
                Ok(created) => break created,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(ConfigFault::Io(error)),
            }
            if std::fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_symlink()) {
                return Err(ConfigFault::LockIsLink(path));
            }
            if Seen::at(&path).is_some_and(|seen| seen.is_stale(clock) && seen.remove(&path)) {
                continue;
            }
            if Instant::now() >= deadline {
                return Err(ConfigFault::LockTimeout(canonical));
            }
            std::thread::sleep(POLL);
        };
        let held = sign(&created, clock).map_err(|error| {
            // Without its owner, only the file itself tells that it is still the one that was just created.
            if let Ok(metadata) = created.metadata() {
                Seen::new(&metadata, None).remove(&path);
            }
            ConfigFault::Io(error)
        })?;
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

/// Says in the lock whose it is.
fn sign(mut lock: &File, clock: &Clock) -> io::Result<Seen> {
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
    Ok(Seen::new(&lock.metadata()?, Some(owner)))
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
                Some(owner) => now.owner.is_some_and(|now| now.id == owner.id),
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

        // A line that names nobody may be one that is just being written.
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
