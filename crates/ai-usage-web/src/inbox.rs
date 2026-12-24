//! The files that this server hands to the engine.

use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, Write as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::PathBuf;

use ai_usage_control::command::FileInput;
use ai_usage_control::identity::HandoffId;
use uuid::Uuid;

/// The directory that the engine makes for them. Nobody else may look into it.
pub(crate) struct Inbox(PathBuf);

/// A file that waits there. The engine takes it away once it has read it.
pub(crate) struct Handoff {
    id: HandoffId,
    path: PathBuf,
    written: Identity,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum InboxError {
    #[error("the inbox of the engine is no private directory of this user")]
    Unsafe,
    #[error("a file in the inbox of the engine is not as it was written")]
    Changed,
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// What tells whether it is the same file, with the same content.
type Identity = (u64, u64, u64, (i64, i64), (i64, i64), u64);

impl Inbox {
    pub(crate) const fn new(directory: PathBuf) -> Self {
        Self(directory)
    }

    /// Leaves a file of this user alone. It is on the disk, whole, when this returns, or not there at all.
    pub(crate) fn leave(&self, bytes: &[u8]) -> Result<Handoff, InboxError> {
        let directory = std::fs::symlink_metadata(&self.0)?;
        if !directory.is_dir() || directory.mode() & 0o777 != 0o700 || std::fs::canonicalize(&self.0)? != self.0 {
            return Err(InboxError::Unsafe);
        }
        let id = Uuid::new_v4().to_string();
        let path = self.0.join(format!("{id}.upload"));
        let id = HandoffId::parse(&id).map_err(|_| InboxError::Unsafe)?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
        match write(&mut file, bytes, &directory) {
            Ok(written) => Ok(Handoff { id, path, written }),
            Err(error) => {
                drop(std::fs::remove_file(&path));
                Err(error)
            }
        }
    }
}

fn write(file: &mut File, bytes: &[u8], directory: &Metadata) -> Result<Identity, InboxError> {
    // A new file is of whoever this process is.
    if file.metadata()?.uid() != directory.uid() {
        return Err(InboxError::Unsafe);
    }
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(identity(&file.metadata()?))
}

impl Handoff {
    pub(crate) fn input(&self) -> FileInput {
        FileInput::InboxHandoff {
            handoff_id: self.id.clone(),
        }
    }

    /// Takes the file back when the engine left it. Another one that has its name now stays.
    pub(crate) fn withdraw(&self) -> Result<(), InboxError> {
        let found = match std::fs::symlink_metadata(&self.path) {
            Ok(found) => found,
            Err(error) => return missing_is_fine(error),
        };
        if identity(&found) != self.written {
            return Err(InboxError::Changed);
        }
        std::fs::remove_file(&self.path).or_else(missing_is_fine)
    }

    #[cfg(test)]
    pub(crate) fn path(&self) -> &std::path::Path {
        &self.path
    }
}

fn identity(found: &Metadata) -> Identity {
    let (changed, modified) = ((found.ctime(), found.ctime_nsec()), (found.mtime(), found.mtime_nsec()));
    (found.dev(), found.ino(), found.len(), changed, modified, found.nlink())
}

fn missing_is_fine(error: io::Error) -> Result<(), InboxError> {
    if error.kind() == io::ErrorKind::NotFound {
        Ok(())
    } else {
        Err(error.into())
    }
}

#[cfg(test)]
mod tests {
    use std::fs::Permissions;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::Path;

    use super::*;

    fn directory(root: &Path, name: &str, mode: u32) -> PathBuf {
        let path = root.canonicalize().unwrap().join(name);
        std::fs::create_dir(&path).unwrap();
        std::fs::set_permissions(&path, Permissions::from_mode(mode)).unwrap();
        path
    }

    #[test]
    fn a_file_waits_for_the_engine_and_is_taken_back_as_it_was() {
        let root = tempfile::tempdir().unwrap();
        let inbox = Inbox::new(directory(root.path(), "inbox", 0o700));
        let handoff = inbox.leave(b"{}").unwrap();
        let path = handoff.path().to_owned();
        assert_eq!(std::fs::read(&path).unwrap(), b"{}");
        assert_eq!(std::fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        let FileInput::InboxHandoff { handoff_id } = handoff.input() else {
            unreachable!();
        };
        assert_eq!(
            path.file_name().unwrap().to_str().unwrap(),
            format!("{handoff_id}.upload")
        );
        handoff.withdraw().unwrap();
        assert!(!path.exists());
        // The engine may have been faster.
        handoff.withdraw().unwrap();

        let handoff = inbox.leave(b"{}").unwrap();
        std::fs::write(handoff.path(), "[]").unwrap();
        assert!(matches!(handoff.withdraw(), Err(InboxError::Changed)));
        assert!(handoff.path().exists());
    }

    #[test]
    fn a_directory_that_others_may_open_gets_no_file() {
        let root = tempfile::tempdir().unwrap();
        let open = directory(root.path(), "open", 0o755);
        let private = directory(root.path(), "private", 0o700);
        let link = root.path().canonicalize().unwrap().join("link");
        symlink(&private, &link).unwrap();
        let below = directory(&private, "inbox", 0o700);
        assert_eq!(below.parent(), Some(private.as_path()));
        for path in [open.clone(), link.clone(), link.join("inbox")] {
            assert!(matches!(Inbox::new(path).leave(b"{}"), Err(InboxError::Unsafe)));
        }
        let missing = Inbox::new(root.path().join("missing")).leave(b"{}");
        assert!(matches!(missing, Err(InboxError::Io(_))));
        for path in [open, below] {
            assert_eq!(std::fs::read_dir(path).unwrap().count(), 0);
        }
    }
}
