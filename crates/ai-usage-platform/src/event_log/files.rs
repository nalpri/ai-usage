//! The files of the log, `wide-events-<day>.ndjson`. Several programs append to them, those of the TypeScript application
//! too, so each one takes the same lock for each line.

use std::fs::{DirBuilder, File, OpenOptions, Permissions};
use std::io::{self, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, FileExt as _, MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use jiff::{SignedDuration, Timestamp};
use rustix::io::Errno;
use rustix::process::{Pid, test_kill_process};

use crate::clock::Clock;

const PREFIX: &str = "wide-events-";
const SUFFIX: &str = ".ndjson";
const LOCK: &str = "wide-events.lock";
/// How long an append waits for the lock, and how often it looks.
const LOCK_PATIENCE: Duration = Duration::from_secs(1);
const LOCK_LOOK: Duration = Duration::from_millis(20);
/// A lock this old whose program is gone holds nothing.
const STALE_LOCK: SignedDuration = SignedDuration::from_secs(30);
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
    pub(super) fn in_directory(directory: PathBuf, clock: Clock) -> Self {
        Self {
            clock,
            directory,
            largest: LARGEST_FILE,
            lock_patience: LOCK_PATIENCE,
            swept_for: None,
        }
    }

    /// Appends a line, whole or not at all.
    pub(super) fn append(&mut self, line: &[u8]) -> Result<(), AppendError> {
        self.make_directory()?;
        let _lock = Lock::take(&self.directory, self.clock, self.lock_patience)?;
        let target = self.target(line.len())?;
        append(&target, line)?;
        if self.swept_for.as_ref() != Some(&target) {
            sweep(&self.directory).map_err(|_| AppendError::Unswept)?;
            self.swept_for = Some(target);
        }
        Ok(())
    }

    fn make_directory(&self) -> io::Result<()> {
        DirBuilder::new().mode(0o700).recursive(true).create(&self.directory)?;
        if !std::fs::symlink_metadata(&self.directory)?.is_dir() {
            return Err(io::Error::from(io::ErrorKind::NotADirectory));
        }
        std::fs::set_permissions(&self.directory, Permissions::from_mode(0o700))
    }

    /// The last file of this day, or one after it when the line has no room there.
    fn target(&self, length: usize) -> io::Result<PathBuf> {
        let day = self.clock.now().strftime("%Y-%m-%d").to_string();
        let files = listed(&self.directory)?.into_iter().filter(|file| file.name.day == day);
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

/// The files of the log. What only has such a name, like a link, is left alone.
fn listed(directory: &Path) -> io::Result<Vec<Listed>> {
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
        if metadata.is_file() && metadata.nlink() == 1 {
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

fn sweep(directory: &Path) -> io::Result<()> {
    let mut files = listed(directory)?;
    files.sort_by(|left, right| (left.changed_at, &left.name).cmp(&(right.changed_at, &right.name)));
    let too_many = files.len().saturating_sub(MOST_FILES);
    for file in files.iter().take(too_many) {
        std::fs::remove_file(&file.path)?;
    }
    Ok(())
}

fn append(path: &Path, line: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .append(true)
        .create(true)
        // Its last byte is looked at. This also keeps a pipe from holding the program up.
        .read(true)
        .mode(0o600)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits().cast_signed())
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(io::Error::from(io::ErrorKind::InvalidInput));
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
        drop(file.set_len(size));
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
struct Lock(PathBuf);

impl Lock {
    fn take(directory: &Path, clock: Clock, patience: Duration) -> Result<Self, AppendError> {
        let path = directory.join(LOCK);
        let since = Instant::now();
        loop {
            let made = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path);
            match made {
                Ok(mut file) => {
                    let lock = Self(path);
                    writeln!(file, "{}\n{}", std::process::id(), clock.now().as_millisecond())?;
                    return Ok(lock);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            if is_stale(&path, clock.now()) {
                // Somebody else may have deleted it already.
                drop(std::fs::remove_file(&path));
            } else if since.elapsed() < patience {
                std::thread::sleep(LOCK_LOOK);
            } else {
                return Err(AppendError::Locked);
            }
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        drop(std::fs::remove_file(&self.0));
    }
}

/// Whether a lock was left by a program that is gone.
fn is_stale(path: &Path, now: Timestamp) -> bool {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return false;
    };
    let made_at = metadata.modified().ok().and_then(|at| Timestamp::try_from(at).ok());
    let is_old = made_at.is_some_and(|at| now.duration_since(at) > STALE_LOCK);
    is_old && metadata.is_file() && !is_held(path)
}

fn is_held(path: &Path) -> bool {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let owner = text.lines().next().and_then(|line| line.parse().ok());
    owner
        .and_then(Pid::from_raw)
        .is_some_and(|owner| test_kill_process(owner) != Err(Errno::SRCH))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;

    const DAY: &str = "wide-events-2026-12-24.ndjson";

    fn files_in(directory: &Path) -> Files {
        let clock = Clock::frozen("2026-12-24T23:59:59.999Z".parse().unwrap());
        Files {
            lock_patience: Duration::ZERO,
            ..Files::in_directory(directory.to_owned(), clock)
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
        let hold = |owner: u32, age: u64| {
            std::fs::write(&lock, format!("{owner}\n0\n")).unwrap();
            let now = SystemTime::UNIX_EPOCH + Duration::from_millis(1_798_156_799_999);
            let file = File::options().write(true).open(&lock).unwrap();
            file.set_modified(now - Duration::from_secs(age)).unwrap();
        };
        let mut gone = std::process::Command::new("true").spawn().unwrap();
        gone.wait().unwrap();
        for (owner, age, is_free) in [
            (std::process::id(), 3600, false),
            (gone.id(), 29, false),
            (gone.id(), 31, true),
        ] {
            hold(owner, age);
            let appended = files_in(directory.path()).append(b"one\n");
            assert_eq!(appended.is_ok(), is_free, "{age}: {appended:?}");
            assert_eq!(lock.exists(), !is_free);
        }
    }
}
