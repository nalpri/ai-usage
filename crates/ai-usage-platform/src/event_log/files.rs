//! The files of the log, `wide-events-<day>.ndjson`. Several programs append to them, those of the TypeScript application
//! too, so each one takes the same lock for each line.

use std::fs::{DirBuilder, File, Metadata, OpenOptions, Permissions};
use std::io::{self, Read as _, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, FileExt as _, MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use jiff::{SignedDuration, Timestamp};
use rustix::fs::OFlags;
use rustix::io::Errno;
use rustix::process::{Pid, getuid, test_kill_process};

use crate::clock::Clock;

const PREFIX: &str = "wide-events-";
const SUFFIX: &str = ".ndjson";
const LOCK: &str = "wide-events.lock";
/// How long an append waits for the lock, and how often it looks.
const LOCK_PATIENCE: Duration = Duration::from_secs(1);
const LOCK_LOOK: Duration = Duration::from_millis(20);
/// A lock this old whose program is gone holds nothing.
const STALE_LOCK: SignedDuration = SignedDuration::from_secs(30);
/// What is read of a lock. Its first line is the number of its program.
const LOCK_HEAD: u64 = 1024;
/// A day has another file when this one is full.
const LARGEST_FILE: u64 = 50 * 1024 * 1024;
const MOST_FILES: usize = 30;

#[derive(Debug, thiserror::Error)]
pub(super) enum AppendError {
    #[error("another program holds the event log")]
    Locked,
    #[error("the event log cannot be written: {0}")]
    Refused(#[from] io::Error),
    /// The line is written.
    #[error("old files of the event log cannot be deleted")]
    Unswept,
}

pub(super) struct Files {
    clock: Clock,
    directory: PathBuf,
    largest: u64,
    lock_patience: Duration,
    /// The last file that was written once the old ones were deleted.
    swept_for: Option<PathBuf>,
}

impl Files {
    pub(super) fn in_directory(directory: &Path, clock: Clock) -> Self {
        Self {
            clock,
            // A link with a `/` behind it would be followed.
            directory: directory.components().collect(),
            largest: LARGEST_FILE,
            lock_patience: LOCK_PATIENCE,
            swept_for: None,
        }
    }

    /// Appends a line, whole or not at all.
    pub(super) fn append(&mut self, line: &[u8]) -> Result<(), AppendError> {
        self.make_directory()?;
        let lock = Lock::take(&self.directory, self.clock, self.lock_patience)?;
        let target = self.target(line.len())?;
        append(&target, line, &lock)?;
        if self.swept_for.as_ref() != Some(&target) {
            sweep(&self.directory, getuid().as_raw()).map_err(|_| AppendError::Unswept)?;
            self.swept_for = Some(target);
        }
        Ok(())
    }

    fn make_directory(&self) -> io::Result<()> {
        DirBuilder::new().mode(0o700).recursive(true).create(&self.directory)?;
        let metadata = std::fs::symlink_metadata(&self.directory)?;
        if !metadata.is_dir() || metadata.uid() != getuid().as_raw() {
            return Err(refused());
        }
        std::fs::set_permissions(&self.directory, Permissions::from_mode(0o700))
    }

    /// The last file of this day, or one after it when the line has no room there.
    fn target(&self, length: usize) -> io::Result<PathBuf> {
        let day = self.clock.now().strftime("%Y-%m-%d").to_string();
        let files = listed(&self.directory, getuid().as_raw())?;
        let files = files.into_iter().filter(|file| file.name.day == day);
        let last = files.max_by_key(|file| file.name.number);
        let (number, size) = last.map_or((0, 0), |file| (file.name.number, file.size));
        let has_room = size.saturating_add(u64::try_from(length).unwrap_or(u64::MAX)) <= self.largest;
        let name = Name {
            day,
            // A line that is larger than a file has one for itself.
            number: if has_room || size == 0 { number } else { number + 1 },
        };
        Ok(self.directory.join(name.to_string()))
    }
}

/// `wide-events-2026-12-24.ndjson`, then `wide-events-2026-12-24.1.ndjson`.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct Name {
    day: String,
    number: u64,
}

impl Name {
    fn parse(name: &str) -> Option<Self> {
        let rest = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?;
        let (day, number) = match rest.split_once('.') {
            Some((day, number)) if number.bytes().all(|byte| byte.is_ascii_digit()) => (day, number.parse().ok()?),
            Some(_) => return None,
            None => (rest, 0),
        };
        let is_date = day.len() == 10
            && day.bytes().enumerate().all(|(index, byte)| match index {
                4 | 7 => byte == b'-',
                _ => byte.is_ascii_digit(),
            });
        is_date.then(|| Self {
            day: day.to_owned(),
            number,
        })
    }
}

impl std::fmt::Display for Name {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{PREFIX}{}", self.day)?;
        if self.number > 0 {
            write!(formatter, ".{}", self.number)?;
        }
        formatter.write_str(SUFFIX)
    }
}

struct Listed {
    changed_at: Option<SystemTime>,
    name: Name,
    path: PathBuf,
    size: u64,
}

/// The files of the log that are those of `user`. What only has such a name, like a link, is left alone.
fn listed(directory: &Path, user: u32) -> io::Result<Vec<Listed>> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().and_then(Name::parse) else {
            continue;
        };
        let path = entry.path();
        // Somebody may have deleted it since.
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if is_plain(&metadata) && metadata.uid() == user {
            files.push(Listed {
                changed_at: metadata.modified().ok(),
                name,
                path,
                size: metadata.len(),
            });
        }
    }
    Ok(files)
}

fn sweep(directory: &Path, user: u32) -> io::Result<()> {
    let mut files = listed(directory, user)?;
    files.sort_by(|left, right| (left.changed_at, &left.name).cmp(&(right.changed_at, &right.name)));
    let too_many = files.len().saturating_sub(MOST_FILES);
    for file in files.iter().take(too_many) {
        std::fs::remove_file(&file.path)?;
    }
    Ok(())
}

/// A file that nothing else stands for.
fn is_plain(metadata: &Metadata) -> bool {
    metadata.is_file() && metadata.nlink() == 1
}

fn refused() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidInput)
}

fn append(path: &Path, line: &[u8], lock: &Lock) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .append(true)
        .create(true)
        // Its last byte is looked at. This also keeps a pipe from holding the program up.
        .read(true)
        .mode(0o600)
        .custom_flags(OFlags::NOFOLLOW.bits().cast_signed())
        .open(path)?;
    let metadata = file.metadata()?;
    if !is_plain(&metadata) {
        return Err(refused());
    }
    file.set_permissions(Permissions::from_mode(0o600))?;
    let size = metadata.len();
    let written = if ends_a_line(&file, size)? {
        file.write_all(line)
    } else {
        // A program was killed while it wrote. Its line is lost, and this one is not.
        file.write_all(&[b"\n", line].concat())
    };
    written.inspect_err(|_| {
        // A disk that is full may have taken a part. Whoever has the lock is the only one to write.
        if lock.is_ours() {
            drop(file.set_len(size));
        }
    })
}

fn ends_a_line(file: &File, size: u64) -> io::Result<bool> {
    let Some(last) = size.checked_sub(1) else {
        return Ok(true);
    };
    let mut byte = [0];
    file.read_exact_at(&mut byte, last)?;
    Ok(byte == *b"\n")
}

/// The right to write, which ends when this is dropped.
struct Lock {
    /// While it is open, no other file gets its number.
    _file: File,
    marks: Marks,
    path: PathBuf,
}

impl Lock {
    fn take(directory: &Path, clock: Clock, patience: Duration) -> Result<Self, AppendError> {
        let path = directory.join(LOCK);
        let since = Instant::now();
        loop {
            let made = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path);
            match made {
                Ok(mut file) => {
                    let written = writeln!(file, "{}\n{}", std::process::id(), clock.now().as_millisecond());
                    let marks = Marks::of(&file.metadata()?);
                    let lock = Self {
                        _file: file,
                        marks,
                        path,
                    };
                    // One that cannot say whose it is goes away again.
                    return written.map(|()| lock).map_err(AppendError::from);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            if !remove_stale(&path, clock.now())? {
                std::thread::sleep(LOCK_LOOK);
            }
            if since.elapsed() > patience {
                return Err(AppendError::Locked);
            }
        }
    }

    /// Whoever takes this lock for a stale one replaces it, or writes its own name there.
    fn is_ours(&self) -> bool {
        self.marks.are_still_at(&self.path)
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        if self.is_ours() {
            drop(std::fs::remove_file(&self.path));
        }
    }
}

/// What tells a file from the one that takes its place. A new one may have got its number, so its age counts as well.
#[derive(Eq, PartialEq)]
struct Marks {
    device: u64,
    number: u64,
    written_at: (i64, i64),
}

impl Marks {
    fn of(file: &Metadata) -> Self {
        Self {
            device: file.dev(),
            number: file.ino(),
            written_at: (file.mtime(), file.mtime_nsec()),
        }
    }

    fn are_still_at(&self, path: &Path) -> bool {
        std::fs::symlink_metadata(path).is_ok_and(|now| Self::of(&now) == *self)
    }
}

/// Removes a lock that was left by a program that is gone. What is no file of its own is refused.
fn remove_stale(path: &Path, now: Timestamp) -> io::Result<bool> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        // It was given back meanwhile.
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    if !is_plain(&metadata) {
        return Err(refused());
    }
    let made_at = Timestamp::try_from(metadata.modified()?).map_err(io::Error::other)?;
    if now.duration_since(made_at) <= STALE_LOCK || owner_of(path).is_some_and(is_running) {
        return Ok(false);
    }
    // Another program may have been faster, and hold a new one there.
    Ok(Marks::of(&metadata).are_still_at(path) && std::fs::remove_file(path).is_ok())
}

/// The program that a lock names. One that cannot be read names nobody.
fn owner_of(lock: &Path) -> Option<Pid> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits().cast_signed())
        .open(lock)
        .ok()?;
    let mut head = Vec::new();
    file.take(LOCK_HEAD).read_to_end(&mut head).ok()?;
    let line = head.split(|byte| *byte == b'\n').next()?;
    let owner: i32 = str::from_utf8(line).ok()?.parse().ok()?;
    // Any other number stands for several programs.
    if owner > 0 { Pid::from_raw(owner) } else { None }
}

fn is_running(program: Pid) -> bool {
    test_kill_process(program) != Err(Errno::SRCH)
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;

    const DAY: &str = "wide-events-2026-12-24.ndjson";

    fn files_in(directory: &Path) -> Files {
        let clock = Clock::frozen("2026-12-24T23:59:59.999Z".parse().unwrap());
        Files {
            lock_patience: Duration::from_millis(300),
            ..Files::in_directory(directory, clock)
        }
    }

    fn names(directory: &Path) -> Vec<String> {
        let entries = std::fs::read_dir(directory).unwrap();
        let mut names: Vec<_> = entries
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path).unwrap().mode() & 0o777
    }

    #[test]
    fn a_line_goes_to_the_file_of_the_day_which_only_the_user_can_open() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("above/logs");
        let mut files = files_in(&directory);
        files.append(b"one\n").unwrap();
        for path in [&directory, &directory.join(DAY)] {
            std::fs::set_permissions(path, Permissions::from_mode(0o755)).unwrap();
        }
        files.append(b"two\n").unwrap();
        assert_eq!(names(&directory), [DAY]);
        assert_eq!(std::fs::read(directory.join(DAY)).unwrap(), b"one\ntwo\n");
        assert_eq!((mode(&directory), mode(&directory.join(DAY))), (0o700, 0o600));
        assert_eq!(mode(&root.path().join("above")), 0o700);
    }

    #[test]
    fn a_full_file_has_another_one_after_it_and_the_oldest_are_deleted() {
        let directory = tempfile::tempdir().unwrap();
        let directory = directory.path();
        for day in 10..=28 {
            for name in [
                format!("wide-events-2026-11-{day}.ndjson"),
                format!("wide-events-2026-11-{day}.1.ndjson"),
            ] {
                std::fs::write(directory.join(name), "x\n").unwrap();
            }
        }
        // They were all changed at the same moment, so their names tell which is older.
        let at = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        for name in names(directory) {
            File::options()
                .write(true)
                .open(directory.join(name))
                .unwrap()
                .set_modified(at)
                .unwrap();
        }
        let others = [
            "wide-events-2026-1-1.ndjson",
            "wide-events-2026-11-10.x.ndjson",
            "wide-events-today.ndjson",
        ];
        for name in others {
            std::fs::write(directory.join(name), "").unwrap();
        }
        // Those of somebody else stay.
        sweep(directory, getuid().as_raw() + 1).unwrap();
        assert_eq!(names(directory).len(), 38 + others.len());
        let mut files = Files {
            largest: 8,
            ..files_in(directory)
        };
        for line in ["one\n", "two\n", "three\n", "longer than a file\n", "four\n"] {
            files.append(line.as_bytes()).unwrap();
        }
        let read = |name: &str| std::fs::read_to_string(directory.join(name)).unwrap();
        assert_eq!(read(DAY), "one\ntwo\n");
        assert_eq!(read("wide-events-2026-12-24.1.ndjson"), "three\n");
        assert_eq!(read("wide-events-2026-12-24.2.ndjson"), "longer than a file\n");
        assert_eq!(read("wide-events-2026-12-24.3.ndjson"), "four\n");
        let left = names(directory);
        assert_eq!(left.len(), MOST_FILES + others.len());
        assert!(others.iter().all(|other| left.iter().any(|name| name == other)));
        // 38 of them were there, and 26 have room beside the four of this day.
        assert!(!left.iter().any(|name| name == "wide-events-2026-11-15.1.ndjson"));
        assert!(left.iter().any(|name| name == "wide-events-2026-11-16.ndjson"));
    }

    #[test]
    fn what_is_no_file_of_the_log_is_not_written_through() {
        let root = tempfile::tempdir().unwrap();
        let elsewhere = root.path().join("elsewhere");
        std::fs::write(&elsewhere, "kept").unwrap();
        let refuses = |make: &dyn Fn(&Path)| {
            let directory = tempfile::tempdir_in(root.path()).unwrap();
            let path = directory.path().join("logs");
            std::fs::create_dir(&path).unwrap();
            make(&path);
            let refused = files_in(&path).append(b"one\n");
            assert!(matches!(refused, Err(AppendError::Refused(_))), "{refused:?}");
            assert!(!path.join(LOCK).exists());
        };
        refuses(&|logs| symlink(&elsewhere, logs.join(DAY)).unwrap());
        refuses(&|logs| std::fs::hard_link(&elsewhere, logs.join(DAY)).unwrap());
        refuses(&|logs| std::fs::create_dir(logs.join(DAY)).unwrap());
        refuses(&|logs| {
            std::fs::remove_dir(logs).unwrap();
            symlink(root.path(), logs).unwrap();
        });
        // Not even with a `/` behind it.
        let link = root.path().join("link");
        symlink(tempfile::tempdir_in(root.path()).unwrap().keep(), &link).unwrap();
        let refused = files_in(&link.join("")).append(b"one\n");
        assert!(matches!(refused, Err(AppendError::Refused(_))), "{refused:?}");
        assert_eq!(std::fs::read(&elsewhere).unwrap(), b"kept");
    }

    #[test]
    fn a_line_that_was_cut_does_not_spoil_the_next_one() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join(DAY), "whole\nhal").unwrap();
        files_in(directory.path()).append(b"next\n").unwrap();
        assert_eq!(
            std::fs::read(directory.path().join(DAY)).unwrap(),
            b"whole\nhal\nnext\n"
        );
    }

    #[test]
    fn a_lock_is_respected_until_its_program_is_gone_for_a_while() {
        let directory = tempfile::tempdir().unwrap();
        let lock = directory.path().join(LOCK);
        let hold = |owner: &str, age: u64| {
            std::fs::write(&lock, format!("{owner}\n0\n")).unwrap();
            let now = SystemTime::UNIX_EPOCH + Duration::from_millis(1_798_156_799_999);
            let file = File::options().write(true).open(&lock).unwrap();
            file.set_modified(now - Duration::from_secs(age)).unwrap();
        };
        let mut gone = std::process::Command::new("true").spawn().unwrap();
        gone.wait().unwrap();
        let own = std::process::id().to_string();
        let gone = gone.id().to_string();
        for (owner, age, is_free) in [
            (own.as_str(), 3600, false),
            // It is there, and belongs to somebody else.
            ("1", 3600, false),
            (gone.as_str(), 29, false),
            (gone.as_str(), 31, true),
            ("0", 31, true),
            ("-1", 31, true),
            ("", 31, true),
        ] {
            hold(owner, age);
            let appended = files_in(directory.path()).append(b"one\n");
            assert_eq!(appended.is_ok(), is_free, "{owner} {age}: {appended:?}");
            assert_eq!(lock.exists(), !is_free);
        }
        // Only its first line is read.
        hold(&gone, 31);
        let file = File::options().write(true).open(&lock).unwrap();
        file.set_len(1 << 40).unwrap();
        file.set_modified(SystemTime::UNIX_EPOCH).unwrap();
        files_in(directory.path()).append(b"one\n").unwrap();
    }

    #[test]
    fn a_lock_that_cannot_be_removed_is_waited_for_and_one_that_is_no_file_is_not() {
        let directory = tempfile::tempdir().unwrap();
        let directory = directory.path();
        let lock = directory.join(LOCK);
        File::create(&lock)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH)
            .unwrap();
        let clock = Clock::frozen("2026-12-24T12:00:00Z".parse().unwrap());
        std::fs::set_permissions(directory, Permissions::from_mode(0o500)).unwrap();
        let taken = Lock::take(directory, clock, Duration::from_millis(30));
        std::fs::set_permissions(directory, Permissions::from_mode(0o700)).unwrap();
        assert!(matches!(taken, Err(AppendError::Locked)));

        let is_refused = || {
            // Longer than a test may take.
            let taken = Lock::take(directory, clock, Duration::from_secs(3600));
            assert!(matches!(taken, Err(AppendError::Refused(_))));
        };
        std::fs::hard_link(&lock, directory.join("other")).unwrap();
        is_refused();
        std::fs::remove_file(&lock).unwrap();
        symlink("other", &lock).unwrap();
        is_refused();
        std::fs::remove_file(&lock).unwrap();
        std::fs::create_dir(&lock).unwrap();
        is_refused();
    }

    #[test]
    fn a_lock_that_somebody_replaced_is_left_to_them() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(LOCK);
        let clock = Clock::frozen(Timestamp::UNIX_EPOCH);
        let lock = Lock::take(directory.path(), clock, Duration::ZERO).unwrap();
        assert_eq!(mode(&path), 0o600);
        assert!(lock.is_ours());
        // The lock has its file open, so no other file gets the number of that one.
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, "theirs").unwrap();
        assert!(!lock.is_ours());
        drop(lock);
        assert_eq!(std::fs::read(&path).unwrap(), b"theirs");

        // Or they write their name into the same file.
        std::fs::remove_file(&path).unwrap();
        let lock = Lock::take(directory.path(), clock, Duration::ZERO).unwrap();
        let theirs = File::options().write(true).open(&path).unwrap();
        let later = theirs.metadata().unwrap().modified().unwrap() + Duration::from_secs(1);
        theirs.set_modified(later).unwrap();
        assert!(!lock.is_ours());
        drop(lock);
        assert!(path.exists());
    }
}
