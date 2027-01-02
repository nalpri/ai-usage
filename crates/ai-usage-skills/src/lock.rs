//! One writer at a time for a file, in this process, in others and in the TypeScript application, which uses the same lock.
//!
//! The lock is a file beside the one it protects, and says who holds it. It is taken over when the process that wrote it is
//! gone from this host, or when it is half a minute old and nobody said for two seconds that they still hold it. So who
//! holds one says so all the time. A writer that is killed before it said who it is stops the others until its lock is
//! half a minute old.
//!
//! In this process one waits for the other before anybody looks at the file: a clock that is set forward would make a lock
//! look old that is held right here.
//!
//! What can still go wrong: between the last look at a lock that nobody holds and its removal, another one that waited may
//! have removed it and taken its own. Then two writers work at the same time. The TypeScript application has the same gap.

use std::collections::BTreeSet;
use std::fs::File;
use std::io::{self, Read as _};
use std::os::unix::fs::FileExt as _;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant as Moment, SystemTime};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_platform::clock::Clock;
use rustix::fs::{FileType, Mode};
use rustix::io::Errno;
use rustix::process::{Pid, getpid, test_kill_process};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::directory::Directory;
#[cfg(test)]
use crate::directory::moment;
use crate::files::{Identity, is_first_version, kind_of};

const LONGEST_WAIT: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(10);
const HEARTBEAT: Duration = Duration::from_millis(250);
/// How long nobody may have said that they hold it.
const LEASE_MS: i64 = 2000;
/// How old it is at least when it is taken over from a process that may still run.
const EXPIRATION_MS: i64 = 30_000;
const LARGEST: u64 = 1024;

#[derive(Debug, thiserror::Error)]
pub enum LockError {
    #[error("filesystem mutation lock must not be a symlink: {0}")]
    IsLink(String),
    #[error("timed out waiting for filesystem mutation lock: {0}")]
    TimedOut(String),
    #[error("a lock cannot be used: {0}")]
    Io(#[from] io::Error),
}

/// Runs `work` while nobody else holds the lock `name`. When the lock could not be kept, what came of the work is lost
/// too, as others may have worked at the same time.
pub(crate) fn alone<T, E: From<LockError>>(
    directory: &Directory,
    name: &str,
    clock: &Clock,
    work: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    alone_to_look(directory, name, clock, |lock| {
        lock.sync().map_err(LockError::Io)?;
        work()
    })
}

/// The same for whoever may find that there is nothing to change. Before it changes anything, `work` has to
/// [`Held::sync`] the lock.
pub(crate) fn alone_to_look<T, E: From<LockError>>(
    directory: &Directory,
    name: &str,
    clock: &Clock,
    work: impl FnOnce(&Held<'_>) -> Result<T, E>,
) -> Result<T, E> {
    let _turn = Turn::take(directory, name).map_err(LockError::Io)?;
    let held = Held::acquire(directory, name, *clock)?;
    let done = work(&held)?;
    held.release().map_err(LockError::Io)?;
    Ok(done)
}

/// The directories and the names of the locks that this process has or tries to get.
static TURNS: Mutex<BTreeSet<(Identity, String)>> = Mutex::new(BTreeSet::new());
static ONE_HAS_ENDED: Condvar = Condvar::new();

/// The turn of one of those in this process who want the same lock.
struct Turn((Identity, String));

impl Turn {
    /// Waits for as long as the others here take.
    fn take(directory: &Directory, name: &str) -> io::Result<Self> {
        let lock = (directory.identity()?, name.to_owned());
        let turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
        let mut turns = ONE_HAS_ENDED
            .wait_while(turns, |turns| turns.contains(&lock))
            .unwrap_or_else(PoisonError::into_inner);
        turns.insert(lock.clone());
        drop(turns);
        Ok(Self(lock))
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        TURNS.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.0);
        ONE_HAS_ENDED.notify_all();
    }
}

pub(crate) struct Held<'a> {
    directory: &'a Directory,
    name: &'a str,
    /// Open until the lock is gone, so that no other file is given its number.
    file: Arc<File>,
    identity: Identity,
    heartbeat: Option<Heartbeat>,
}

struct Heartbeat {
    /// Ends it when it goes.
    _until: mpsc::Sender<()>,
    thread: JoinHandle<io::Result<()>>,
}

impl<'a> Held<'a> {
    fn acquire(directory: &'a Directory, name: &'a str, clock: Clock) -> Result<Self, LockError> {
        let deadline = Moment::now() + LONGEST_WAIT;
        let file = loop {
            match directory.create(name, Mode::RUSR | Mode::WUSR) {
                Ok(file) => break Arc::new(file),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            let is_link = |stat: rustix::fs::Stat| kind_of(&stat) == FileType::Symlink;
            if directory.entry(name).ok().flatten().is_some_and(is_link) {
                return Err(LockError::IsLink(crate::path::join(&directory.path, &[name])));
            }
            if remove_abandoned(directory, name, &clock)? {
                continue;
            }
            if Moment::now() >= deadline {
                return Err(LockError::TimedOut(crate::path::join(&directory.path, &[name])));
            }
            thread::sleep(POLL);
        };
        let identity = Identity::of(&rustix::fs::fstat(&file).map_err(io::Error::from)?);
        let owner = Owner::new(clock);
        let mut held = Self {
            directory,
            name,
            file: Arc::clone(&file),
            identity,
            heartbeat: None,
        };
        owner.sign(&file, owner.created)?;
        let (until, ended) = mpsc::channel::<()>();
        let beat = move || {
            while ended.recv_timeout(HEARTBEAT) == Err(RecvTimeoutError::Timeout) {
                owner.sign(&file, owner.clock.now().into())?;
                file.sync_all()?;
            }
            Ok(())
        };
        held.heartbeat = Some(Heartbeat {
            _until: until,
            thread: thread::Builder::new().name("skills lock".to_owned()).spawn(beat)?,
        });
        Ok(held)
    }

    /// A disk may say only here that it did not take the line. Whoever cannot say that they hold a lock does not hold it.
    pub(crate) fn sync(&self) -> io::Result<()> {
        #[cfg(test)]
        moment::before_a_change()?;
        self.file.sync_all()
    }

    /// Gives it up, and says whether it was kept until now. What becomes of a line that is being written says nothing any
    /// more, as in the TypeScript application: the work is done.
    fn release(mut self) -> io::Result<()> {
        // It ends by itself only when it cannot say any longer that somebody holds the lock.
        let broken = self.heartbeat.take_if(|heartbeat| heartbeat.thread.is_finished());
        broken.map_or(Ok(()), Heartbeat::end)
    }
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        // Nobody signs a lock that is gone. What kept it from being signed was told by `release`, or the work failed.
        if let Some(heartbeat) = self.heartbeat.take() {
            drop(heartbeat.end());
        }
        // One that stays is taken over, as this process is gone or says nothing any more.
        drop(self.directory.remove(self.name, self.identity));
    }
}

impl Heartbeat {
    fn end(self) -> io::Result<()> {
        let Self { _until: until, thread } = self;
        drop(until);
        thread
            .join()
            .unwrap_or_else(|_| Err(io::Error::other("the heartbeat of a lock broke off")))
    }
}

/// Who holds a lock, as the lock says it.
struct Owner {
    clock: Clock,
    created: Instant,
    id: Uuid,
}

impl Owner {
    fn new(clock: Clock) -> Self {
        Self {
            clock,
            created: clock.now().into(),
            id: Uuid::new_v4(),
        }
    }

    /// Every line of one owner is as long as the others, so that none is ever read half.
    fn sign(&self, lock: &File, alive: Instant) -> io::Result<()> {
        #[cfg(test)]
        moment::before_a_change()?;
        let line = json!({
            "createdAt": self.created,
            "heartbeatAt": alive,
            "hostname": host_name(),
            "ownerId": self.id,
            "pid": getpid().as_raw_nonzero(),
            "version": 1,
        });
        lock.write_all_at(format!("{line}\n").as_bytes(), 0)
    }
}

fn host_name() -> String {
    rustix::system::uname().nodename().to_string_lossy().into_owned()
}

/// What another owner said.
struct Said {
    created: Option<Instant>,
    alive: Option<Instant>,
    /// Whether the process is known to be gone. Of another host nothing is known.
    is_gone: bool,
}

impl Said {
    fn parse(text: &str) -> Option<Self> {
        let line: Value = json_input::from_str(text).ok()?;
        let text = |name: &str| line.get(name)?.as_str();
        text("ownerId")?;
        if !is_first_version(&line) {
            return None;
        }
        let pid = line.get("pid")?.as_i64()?;
        Some(Self {
            created: Instant::parse(text("createdAt")?),
            alive: Instant::parse(text("heartbeatAt")?),
            is_gone: text("hostname")? == host_name() && is_gone(pid),
        })
    }
}

/// A number that no process can have is none that is gone.
fn is_gone(pid: i64) -> bool {
    let pid = i32::try_from(pid).ok().filter(|pid| *pid > 0).and_then(Pid::from_raw);
    pid.is_some_and(|pid| test_kill_process(pid) == Err(Errno::SRCH))
}

/// Removes a lock that nobody holds any more. One that cannot be read is held.
fn remove_abandoned(directory: &Directory, name: &str, clock: &Clock) -> io::Result<bool> {
    // It stays open until it is removed, so that no other file is given its number meanwhile.
    let Ok(mut file) = directory.open(name) else {
        return Ok(false);
    };
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Ok(false);
    }
    let mut said = None;
    if metadata.len() <= LARGEST {
        let mut bytes = Vec::new();
        file.by_ref().take(LARGEST).read_to_end(&mut bytes)?;
        said = Said::parse(&String::from_utf8_lossy(&bytes));
    }
    // A date that cannot be read is the one of the file.
    let modified = ms_of(metadata.modified()?);
    let made = metadata.created().map_or(modified, ms_of);
    let now = Instant::from(clock.now()).ms();
    let is_abandoned = match &said {
        Some(said) => {
            let alive = said.alive.map_or(modified, Instant::ms);
            let created = said.created.map_or(made, Instant::ms);
            said.is_gone || (now - alive >= LEASE_MS && now - created >= EXPIRATION_MS)
        }
        None => now - modified >= EXPIRATION_MS && now - made >= EXPIRATION_MS,
    };
    if is_abandoned {
        let identity = Identity::of(&rustix::fs::fstat(&file)?);
        directory.remove(name, identity)?;
    }
    Ok(is_abandoned)
}

/// Milliseconds since 1970. A file that is older than that is as old as that.
fn ms_of(time: SystemTime) -> i64 {
    let since = time.duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
    i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::Path;
    use std::process::Command;

    use super::*;

    const NAME: &str = "file.ai-usage.lock";
    /// Longer than a test ever waits for something that comes.
    const LONGEST: Duration = Duration::from_secs(60);

    struct Place {
        path: std::path::PathBuf,
        _root: tempfile::TempDir,
    }

    impl Place {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            Self {
                path: root.path().canonicalize().unwrap(),
                _root: root,
            }
        }

        fn directory(&self) -> Directory {
            Directory::at(self.path.to_str().unwrap()).unwrap()
        }

        fn lock(&self) -> std::path::PathBuf {
            self.path.join(NAME)
        }

        /// Whether somebody who comes at this moment takes the lock over.
        fn is_taken_over(&self, now: jiff::Timestamp) -> bool {
            remove_abandoned(&self.directory(), NAME, &Clock::frozen(now)).unwrap()
        }
    }

    fn clock() -> Clock {
        Clock::from_environment().unwrap()
    }

    /// As the TypeScript application writes it.
    fn said(host: &str, pid: i64, created: &str, alive: &str) -> String {
        let owner = "8a3a1c52-7f5e-4a59-9f0f-1d8a6c1f0b11";
        format!(
            r#"{{"createdAt":"{created}","heartbeatAt":"{alive}","hostname":"{host}","ownerId":"{owner}","pid":{pid},"version":1}}"#
        ) + "\n"
    }

    fn gone_process() -> i64 {
        let mut child = Command::new("true").spawn().unwrap();
        child.wait().unwrap();
        child.id().into()
    }

    #[test]
    fn a_lock_says_who_holds_it_and_goes_with_the_work() {
        let place = Place::new();
        let line = alone(&place.directory(), NAME, &clock(), || {
            Ok::<_, LockError>(fs::read_to_string(place.lock())?)
        })
        .unwrap();
        assert!(line.ends_with("}\n"));
        let line: Value = serde_json::from_str(&line).unwrap();
        let names: Vec<_> = line.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            names,
            ["createdAt", "heartbeatAt", "hostname", "ownerId", "pid", "version"]
        );
        assert_eq!(line["pid"], std::process::id());
        assert_eq!(line["createdAt"], line["heartbeatAt"]);
        assert!(!place.lock().exists());
    }

    #[test]
    fn nobody_else_reads_a_lock() {
        let place = Place::new();
        let mode = alone(&place.directory(), NAME, &clock(), || {
            Ok::<_, LockError>(place.lock().metadata()?.permissions().mode())
        });
        assert_eq!(mode.unwrap() & 0o777, 0o600);
    }

    #[test]
    fn a_lock_begins_when_it_is_taken() {
        let place = Place::new();
        let now = clock().now().to_string();
        fs::write(place.lock(), said("another-host", 1, &now, &now)).unwrap();
        let (created, free) = thread::scope(|scope| {
            let free = scope.spawn(|| {
                thread::sleep(Duration::from_millis(100));
                let free = Instant::from(clock().now());
                fs::remove_file(place.lock()).unwrap();
                free
            });
            let line = alone(&place.directory(), NAME, &clock(), || {
                Ok::<_, LockError>(fs::read_to_string(place.lock())?)
            });
            let created = Said::parse(&line.unwrap()).unwrap().created.unwrap();
            (created, free.join().unwrap())
        });
        assert!(created >= free, "{created:?} {free:?}");
    }

    #[test]
    fn what_cannot_be_read_as_a_lock_is_held() {
        let place = Place::new();
        let much_later = clock().now() + jiff::SignedDuration::from_hours(1);
        fs::write(place.lock(), "").unwrap();
        fs::set_permissions(place.lock(), fs::Permissions::from_mode(0o000)).unwrap();
        assert!(!place.is_taken_over(much_later));
        fs::remove_file(place.lock()).unwrap();
        fs::create_dir(place.lock()).unwrap();
        assert!(!place.is_taken_over(much_later));
        assert!(place.lock().exists());
    }

    #[test]
    fn a_lock_goes_with_work_that_fails() {
        let place = Place::new();
        let failed = alone(&place.directory(), NAME, &clock(), || {
            Err::<(), _>(LockError::TimedOut(NAME.to_owned()))
        });
        assert!(matches!(failed, Err(LockError::TimedOut(_))));
        assert!(!place.lock().exists());
    }

    #[test]
    fn whoever_holds_a_lock_says_so_all_the_time() {
        // Often enough that it is not taken over when one line comes late.
        assert!(HEARTBEAT * 4 <= Duration::from_millis(LEASE_MS.unsigned_abs()));
        let place = Place::new();
        // However long a slow machine takes for them, one line comes after the other.
        let deadline = Moment::now() + LONGEST;
        let lines = alone(&place.directory(), NAME, &clock(), || {
            let mut lines = vec![fs::read_to_string(place.lock())?];
            while lines.len() < 4 && Moment::now() < deadline {
                thread::sleep(POLL);
                let line = fs::read_to_string(place.lock())?;
                if lines.last() != Some(&line) {
                    lines.push(line);
                }
            }
            Ok::<_, LockError>(lines)
        });
        let lines = lines.unwrap();
        assert_eq!(lines.len(), 4);
        let lines: Vec<Value> = lines.iter().map(|line| serde_json::from_str(line).unwrap()).collect();
        for [line, later] in lines.array_windows() {
            assert!(line["heartbeatAt"].as_str() < later["heartbeatAt"].as_str());
            assert_eq!(line["createdAt"], later["createdAt"]);
            assert_eq!(line["ownerId"], later["ownerId"]);
        }
    }

    #[test]
    fn one_works_after_the_other() {
        let place = Place::new();
        let count = place.path.join("count");
        fs::write(&count, "0").unwrap();
        let add = || {
            alone(&place.directory(), NAME, &clock(), || {
                let read: u32 = fs::read_to_string(&count)?.parse().unwrap();
                thread::sleep(Duration::from_millis(1));
                fs::write(&count, (read + 1).to_string())?;
                Ok::<_, LockError>(())
            })
            .unwrap();
        };
        thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| (0..10).for_each(|_| add()));
            }
        });
        assert_eq!(fs::read_to_string(&count).unwrap(), "80");
    }

    #[test]
    fn a_clock_that_is_set_forward_lets_nobody_in() {
        let place = Place::new();
        let (told, tell) = mpsc::channel();
        thread::scope(|scope| {
            let first = alone(&place.directory(), NAME, &clock(), || {
                let owner = || {
                    let lock: Value = serde_json::from_slice(&fs::read(place.lock()).unwrap()).unwrap();
                    lock["ownerId"].clone()
                };
                let own = owner();
                let (place, told) = (&place, told.clone());
                scope.spawn(move || {
                    let later = clock().now() + jiff::SignedDuration::from_hours(1);
                    alone(&place.directory(), NAME, &Clock::frozen(later), || {
                        told.send("second").unwrap();
                        Ok::<_, LockError>(())
                    })
                    .unwrap();
                });
                // Another lock beside it is nobody's business.
                alone(&place.directory(), "another.lock", &clock(), || Ok::<_, LockError>(()))?;
                assert!(tell.recv_timeout(Duration::from_millis(300)).is_err());
                // Nor did the other one take the file away before it waited.
                assert_eq!(owner(), own);
                Ok::<_, LockError>(())
            });
            first.unwrap();
        });
        assert_eq!(tell.recv().unwrap(), "second");
        assert!(!place.lock().exists());
    }

    /// It is made with the first change, signed with the second one and lasts with the third.
    #[test]
    fn a_lock_that_cannot_be_kept_is_none_and_goes() {
        for changes in [1, 2] {
            let place = Place::new();
            let mut has_worked = false;
            let refused = moment::refused_after(changes, || {
                alone(&place.directory(), NAME, &clock(), || {
                    has_worked = true;
                    Ok::<_, LockError>(())
                })
            });
            assert!(matches!(refused, Err(LockError::Io(_))));
            assert!(!has_worked && !place.lock().exists(), "{changes}");
        }
        let place = Place::new();
        let directory = place.directory();
        let mut held = Held::acquire(&directory, NAME, clock()).unwrap();
        held.sync().unwrap();
        // It takes every line, and says of none that it lasts.
        held.file = Arc::new(File::options().write(true).open("/dev/null").unwrap());
        assert!(held.sync().is_err());
    }

    /// The disk fails before the work is done, or while the lock is given up.
    #[test]
    fn only_what_went_wrong_before_the_end_is_told() {
        let place = Place::new();
        let directory = place.directory();
        for is_late in [false, true] {
            let mut held = Held::acquire(&directory, NAME, clock()).unwrap();
            let (until, ended) = mpsc::channel::<()>();
            let thread = thread::spawn(move || {
                if is_late {
                    ended.recv().unwrap_err();
                }
                Err(io::Error::other("the disk failed"))
            });
            while !is_late && !thread.is_finished() {
                thread::sleep(POLL);
            }
            held.heartbeat = Some(Heartbeat { _until: until, thread });
            assert_eq!(held.release().is_ok(), is_late);
            assert!(!place.lock().exists());
        }
    }

    /// Whoever waits for ever does so in a thread of its own here, so that the test ends.
    #[test]
    fn a_turn_is_one_for_each_directory_and_all_who_wait_are_told_of_its_end() {
        let (first, second) = (Arc::new(Place::new()), Arc::new(Place::new()));
        let (told, tell) = mpsc::channel();
        let work = |place: &Arc<Place>, work: Box<dyn FnOnce() + Send>| {
            let place = Arc::clone(place);
            thread::spawn(move || {
                alone(&place.directory(), NAME, &clock(), || {
                    work();
                    Ok::<_, LockError>(())
                })
                .unwrap();
            });
        };
        let mut ends = Vec::new();
        for place in [&first, &second] {
            let (end, ended) = mpsc::channel::<()>();
            let begun = told.clone();
            work(
                place,
                Box::new(move || {
                    begun.send("begun").unwrap();
                    ended.recv().unwrap_err();
                }),
            );
            // The other one is not over yet.
            assert_eq!(tell.recv_timeout(LONGEST), Ok("begun"));
            ends.push(end);
        }
        // Those who wait for the first one come last: whoever is woken in the order of their coming is not one of them.
        for place in [&second, &first] {
            for _ in 0..4 {
                let told = told.clone();
                work(place, Box::new(move || told.send("done").unwrap()));
            }
            thread::sleep(Duration::from_millis(100));
        }
        for end in ends {
            drop(end);
            for _ in 0..4 {
                assert_eq!(tell.recv_timeout(LONGEST), Ok("done"));
            }
        }
    }

    #[test]
    fn a_link_is_no_lock() {
        let place = Place::new();
        symlink(place.path.join("elsewhere"), place.lock()).unwrap();
        let refused = alone(&place.directory(), NAME, &clock(), || Ok::<_, LockError>(()));
        assert!(matches!(refused, Err(LockError::IsLink(ref path)) if path == place.lock().to_str().unwrap()));
        assert!(!place.path.join("elsewhere").exists());
    }

    #[test]
    fn the_lock_of_a_process_that_is_gone_is_taken_over() {
        let place = Place::new();
        let now = "2026-07-15T10:00:00.000Z";
        fs::write(place.lock(), said(&host_name(), gone_process(), now, now)).unwrap();
        assert!(place.is_taken_over(now.parse().unwrap()));
        assert!(!place.lock().exists());

        fs::write(place.lock(), said("another-host", gone_process(), now, now)).unwrap();
        assert!(!place.is_taken_over(now.parse().unwrap()));
        assert!(place.lock().exists());
    }

    #[test]
    fn a_lock_that_nobody_holds_any_more_is_taken_over_after_half_a_minute() {
        let created = "2026-07-15T10:00:00.000Z";
        let ours = i64::from(std::process::id());
        for (alive, now, expected) in [
            ("2026-07-15T10:00:05.000Z", "2026-07-15T10:00:29.999Z", false),
            ("2026-07-15T10:00:28.000Z", "2026-07-15T10:00:30.000Z", true),
            ("2026-07-15T10:00:28.001Z", "2026-07-15T10:00:30.000Z", false),
            ("2026-07-15T10:10:00.000Z", "2026-07-15T10:10:01.000Z", false),
            ("2026-07-15T10:10:00.000Z", "2026-07-15T10:10:02.000Z", true),
        ] {
            let place = Place::new();
            for host in [&host_name(), "another-host"] {
                fs::write(place.lock(), said(host, ours, created, alive)).unwrap();
                assert_eq!(place.is_taken_over(now.parse().unwrap()), expected, "{alive} {now}");
                assert_eq!(place.lock().exists(), !expected);
            }
        }
    }

    #[test]
    fn a_lock_that_says_nothing_is_as_old_as_its_file() {
        let place = Place::new();
        for text in ["", "{", "[]", &" ".repeat(2000), r#"{"version":1,"pid":1}"#] {
            fs::write(place.lock(), text).unwrap();
            let now = jiff::Timestamp::try_from(place.lock().metadata().unwrap().modified().unwrap()).unwrap();
            let after = |seconds| now + jiff::SignedDuration::from_secs(seconds);
            assert!(!place.is_taken_over(after(29)), "{text}");
            assert!(place.is_taken_over(after(31)), "{text}");
        }
    }

    #[test]
    fn a_lock_that_says_nothing_is_as_young_as_its_youngest_date() {
        let place = Place::new();
        let seconds = Duration::from_secs;
        for (is_older, now) in [(true, 20), (false, 40)] {
            let lock = File::create(place.lock()).unwrap();
            let made = lock.metadata().unwrap().modified().unwrap();
            let modified = if is_older {
                made - seconds(100)
            } else {
                made + seconds(20)
            };
            lock.set_modified(modified).unwrap();
            // APFS moves the birth time back too. Use the dates the next reader will actually find.
            let created = lock.metadata().unwrap().created().unwrap_or(modified);
            let now = made + seconds(now);
            let expired = now >= created.max(modified) + seconds(30);
            assert_eq!(
                place.is_taken_over(jiff::Timestamp::try_from(now).unwrap()),
                expired,
                "{is_older}"
            );
            if !expired {
                fs::remove_file(place.lock()).unwrap();
            }
        }
    }

    #[test]
    fn what_took_the_place_of_a_lock_stays() {
        let place = Place::new();
        alone(&place.directory(), NAME, &clock(), || {
            fs::rename(place.lock(), place.path.join("moved"))?;
            fs::write(place.lock(), "of somebody else")?;
            Ok::<_, LockError>(())
        })
        .unwrap();
        assert_eq!(fs::read_to_string(place.lock()).unwrap(), "of somebody else");
    }

    #[test]
    fn nobody_waits_for_ever() {
        let place = Place::new();
        let now = clock().now().to_string();
        let far = "2999-01-01T00:00:00.000Z";
        fs::write(place.lock(), said("another-host", 1, far, far)).unwrap();
        let start = Moment::now();
        let refused = alone(&place.directory(), NAME, &clock(), || Ok::<_, LockError>(()));
        assert!(
            matches!(refused, Err(LockError::TimedOut(ref path)) if path == place.lock().to_str().unwrap()),
            "{now}"
        );
        assert!(start.elapsed() >= LONGEST_WAIT);
        assert!(Path::new(&place.lock()).exists());
    }
}
