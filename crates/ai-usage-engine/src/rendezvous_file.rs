//! The file that leads clients to this engine. It appears whole or not at all, only the user of the engine can read it,
//! and this engine removes no file but its own.

use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, Write as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_platform::clock::Clock;
use rustix::process::{Pid, getuid, test_kill_process};
use uuid::Uuid;

use crate::private_directory::{self, PrivateDirectoryError};

const MODE: u32 = 0o600;
const LARGEST_DIRECTORY: usize = 4096;
/// An engine that has just begun to write its file is left alone, whatever its number says.
const BEING_WRITTEN: Duration = Duration::from_secs(1);

#[derive(Debug, thiserror::Error)]
pub(crate) enum RendezvousFileError {
    #[error("Usage engine rendezvous already exists and was preserved: {}", .0.display())]
    Exists(PathBuf),
    #[error("Usage engine rendezvous temporary file was suspicious and preserved: {}", .0.display())]
    Suspicious(PathBuf),
    #[error("Usage engine rendezvous temporary scan was bounded and preserved: {}", .0.display())]
    TooManyEntries(PathBuf),
    #[error("Usage engine rendezvous changed: {}", .0.display())]
    Changed(PathBuf),
    #[error(transparent)]
    Directory(#[from] PrivateDirectoryError),
    #[error(transparent)]
    Io(#[from] io::Error),
}

#[derive(Debug)]
pub(crate) struct PublishedRendezvous {
    /// Keeps the host from giving its number to another file.
    _file: File,
    identity: (u64, u64),
    path: PathBuf,
}

impl PublishedRendezvous {
    /// Writes the file under a name of its own, then links it to `path`, which only one engine can.
    pub(crate) fn publish(path: &Path, rendezvous: &Rendezvous, clock: &Clock) -> Result<Self, RendezvousFileError> {
        let directory = path.parent().unwrap_or(Path::new("/"));
        private_directory::ensure(directory)?;
        if std::fs::symlink_metadata(path).is_ok() {
            return Err(RendezvousFileError::Exists(path.to_owned()));
        }
        remove_abandoned(directory, clock)?;

        let temporary = Temporary(directory.join(format!(".rendezvous-{}-{}.tmp", std::process::id(), Uuid::new_v4())));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(MODE)
            .open(&temporary.0)?;
        file.write_all(rendezvous.document().as_bytes())?;
        file.sync_all()?;
        std::fs::hard_link(&temporary.0, path).map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                RendezvousFileError::Exists(path.to_owned())
            } else {
                error.into()
            }
        })?;
        let published = Self {
            identity: identity_of(&file.metadata()?),
            _file: file,
            path: path.to_owned(),
        };
        drop(temporary);
        let metadata = std::fs::symlink_metadata(path)?;
        if identity_of(&metadata) != published.identity || !is_private_file(&metadata) {
            let changed = RendezvousFileError::Changed(path.to_owned());
            // What is there now may be somebody else's. Then it stays.
            drop(published.remove());
            return Err(changed);
        }
        Ok(published)
    }

    /// Fails when another file took its place, and leaves that one.
    pub(crate) fn remove(self) -> Result<(), RendezvousFileError> {
        let is_own = std::fs::symlink_metadata(&self.path)
            .is_ok_and(|metadata| metadata.is_file() && identity_of(&metadata) == self.identity);
        if !is_own {
            return Err(RendezvousFileError::Changed(self.path));
        }
        Ok(std::fs::remove_file(&self.path)?)
    }
}

/// A name that goes away with the value.
struct Temporary(PathBuf);

impl Drop for Temporary {
    fn drop(&mut self) {
        drop(std::fs::remove_file(&self.0));
    }
}

/// Removes what engines that died while they wrote their file left behind.
fn remove_abandoned(directory: &Path, clock: &Clock) -> Result<(), RendezvousFileError> {
    for (index, entry) in std::fs::read_dir(directory)?.enumerate() {
        if index >= LARGEST_DIRECTORY {
            return Err(RendezvousFileError::TooManyEntries(directory.to_owned()));
        }
        let entry = entry?;
        let Some(writer) = entry.file_name().to_str().and_then(writer_of) else {
            continue;
        };
        let path = entry.path();
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            return Err(RendezvousFileError::Suspicious(path));
        };
        if metadata.is_file() && metadata.nlink() == 2 {
            // Its engine is between the link and the removal of this name.
            continue;
        }
        if !is_private_file(&metadata) {
            return Err(RendezvousFileError::Suspicious(path));
        }
        let age_ms = clock.now().as_millisecond() - metadata.mtime() * 1000 - metadata.mtime_nsec() / 1_000_000;
        let is_recent = u128::try_from(age_ms).is_ok_and(|age_ms| age_ms < BEING_WRITTEN.as_millis());
        if !is_recent && !is_alive(writer) {
            std::fs::remove_file(&path)?;
        }
    }
    Ok(())
}

/// The process that made a temporary file, from its name.
fn writer_of(name: &str) -> Option<i32> {
    let (process, id) = name
        .strip_prefix(".rendezvous-")?
        .strip_suffix(".tmp")?
        .split_once('-')?;
    Uuid::parse_str(id).ok()?;
    process.parse().ok()
}

fn is_alive(process: i32) -> bool {
    Pid::from_raw(process).is_some_and(|pid| test_kill_process(pid) != Err(rustix::io::Errno::SRCH))
}

fn identity_of(metadata: &Metadata) -> (u64, u64) {
    (metadata.dev(), metadata.ino())
}

fn is_private_file(metadata: &Metadata) -> bool {
    metadata.is_file() && metadata.nlink() == 1 && metadata.uid() == getuid().as_raw() && metadata.mode() & 0o077 == 0
}

#[cfg(test)]
mod tests {
    use ai_usage_control::identity::{InstanceId, TargetId};
    use ai_usage_control::token::Token;

    use super::*;

    struct State {
        _root: tempfile::TempDir,
        path: PathBuf,
        target: TargetId,
    }

    impl State {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let directory = root.path().canonicalize().unwrap().join("engine");
            private_directory::ensure(&directory).unwrap();
            let environment = ai_usage_config::paths::Environment {
                variable: &|_| None,
                system_home: Some(directory.clone()),
                working_directory: Some(directory.clone()),
            };
            let paths = ai_usage_config::paths::RuntimePaths::resolve(&environment, None).unwrap();
            Self {
                _root: root,
                path: directory.join("rendezvous.json"),
                target: TargetId::of(&paths),
            }
        }

        fn publish(&self) -> Result<PublishedRendezvous, RendezvousFileError> {
            let rendezvous = Rendezvous {
                instance_id: InstanceId::parse("engine-one").unwrap(),
                port: 4242,
                target: self.target.clone(),
                token: Token::random(),
            };
            let later = "2100-01-01T00:00:00Z".parse().unwrap();
            PublishedRendezvous::publish(&self.path, &rendezvous, &Clock::frozen(later))
        }

        fn names(&self) -> Vec<String> {
            let entries = std::fs::read_dir(self.path.parent().unwrap()).unwrap();
            let mut names: Vec<String> = entries
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
    }

    #[test]
    fn a_client_reads_what_was_published_until_it_is_removed() {
        let state = State::new();
        let published = state.publish().unwrap();
        assert_eq!(state.names(), ["rendezvous.json"]);
        let read = Rendezvous::load(&state.path, &state.target).unwrap();
        assert_eq!((read.instance_id.as_str(), read.port), ("engine-one", 4242));

        assert!(matches!(state.publish(), Err(RendezvousFileError::Exists(_))));
        published.remove().unwrap();
        assert_eq!(state.names(), [""; 0]);
    }

    #[test]
    fn the_file_of_another_engine_stays() {
        let state = State::new();
        let published = state.publish().unwrap();
        std::fs::remove_file(&state.path).unwrap();
        std::fs::write(&state.path, "another").unwrap();
        assert!(matches!(published.remove(), Err(RendezvousFileError::Changed(_))));
        assert_eq!(std::fs::read_to_string(&state.path).unwrap(), "another");
    }

    #[test]
    fn only_what_a_dead_engine_left_is_removed() {
        let state = State::new();
        let directory = state.path.parent().unwrap();
        // No process has the largest number a host may give.
        let left = |process: u32| directory.join(format!(".rendezvous-{process}-{}.tmp", Uuid::new_v4()));
        let write = |path: &Path, mode: u32| {
            let mut options = OpenOptions::new();
            options.write(true).create_new(true).mode(mode).open(path).unwrap();
        };
        let (dead, alive) = (left(i32::MAX.cast_unsigned()), left(std::process::id()));
        write(&dead, 0o600);
        write(&alive, 0o600);
        state.publish().unwrap().remove().unwrap();
        assert!(!dead.exists() && alive.exists());

        let readable = left(i32::MAX.cast_unsigned());
        write(&readable, 0o644);
        assert!(matches!(state.publish(), Err(RendezvousFileError::Suspicious(path)) if path == readable));
    }
}
