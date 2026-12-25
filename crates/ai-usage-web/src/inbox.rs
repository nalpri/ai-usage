//! The files that this server hands to the engine.

use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, Write as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_control::command::FileInput;
use ai_usage_control::identity::HandoffId;
use tokio_util::sync::CancellationToken;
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
    #[error("nobody waits for the file any more")]
    Left,
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// What tells whether it is the same file, with the same content.
type Identity = (u64, u64, u64, (i64, i64), (i64, i64), u64);

impl Inbox {
    pub(crate) const fn new(directory: PathBuf) -> Self {
        Self(directory)
    }

    /// Leaves a file of this user alone. It is on the disk, whole, when this returns, or not there at all, as when
    /// `is_left` says meanwhile that nobody waits for it.
    pub(crate) fn leave(&self, bytes: &[u8], is_left: &CancellationToken) -> Result<Handoff, InboxError> {
        require_waiting(is_left)?;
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
        let made = file.metadata()?;
        // A new file is of whoever this process is.
        let written = if made.uid() == directory.uid() {
            write(&mut file, &path, bytes, is_left)
        } else {
            Err(InboxError::Unsafe)
        };
        match written {
            Ok(written) => Ok(Handoff { id, path, written }),
            Err(error) => {
                take_away(&path, &made);
                Err(error)
            }
        }
    }
}

fn write(file: &mut File, path: &Path, bytes: &[u8], is_left: &CancellationToken) -> Result<Identity, InboxError> {
    file.write_all(bytes)?;
    require_waiting(is_left)?;
    file.sync_all()?;
    require_waiting(is_left)?;
    let written = file.metadata()?;
    if written.nlink() != 1 || identity(&std::fs::symlink_metadata(path)?) != identity(&written) {
        return Err(InboxError::Changed);
    }
    Ok(identity(&written))
}

fn require_waiting(is_left: &CancellationToken) -> Result<(), InboxError> {
    if is_left.is_cancelled() {
        Err(InboxError::Left)
    } else {
        Ok(())
    }
}

/// Removes the file that was made there. Another one that has its name by now stays, and one with a second name too.
fn take_away(path: &Path, made: &Metadata) {
    let is_it = std::fs::symlink_metadata(path)
        .is_ok_and(|found| (found.dev(), found.ino(), found.nlink()) == (made.dev(), made.ino(), 1));
    if is_it {
        drop(std::fs::remove_file(path));
    }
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
    pub(crate) fn path(&self) -> &Path {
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

    use super::*;

    fn leave(inbox: &Inbox) -> Result<Handoff, InboxError> {
        inbox.leave(b"{}", &CancellationToken::new())
    }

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
        let handoff = leave(&inbox).unwrap();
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

        let handoff = leave(&inbox).unwrap();
        std::fs::write(handoff.path(), "[]").unwrap();
        assert!(matches!(handoff.withdraw(), Err(InboxError::Changed)));
        assert!(handoff.path().exists());
    }

    #[test]
    fn a_file_that_nobody_waits_for_is_not_left() {
        let root = tempfile::tempdir().unwrap();
        let inbox = directory(root.path(), "inbox", 0o700);
        let is_left = CancellationToken::new();
        is_left.cancel();
        let left = Inbox::new(inbox.clone()).leave(b"{}", &is_left);
        assert!(matches!(left, Err(InboxError::Left)));
        let path = inbox.join("a.upload");
        let mut file = File::create(&path).unwrap();
        let written = write(&mut file, &path, b"{}", &is_left);
        assert!(matches!(written, Err(InboxError::Left)));
        take_away(&path, &file.metadata().unwrap());
        assert_eq!(std::fs::read_dir(inbox).unwrap().count(), 0);
    }

    #[test]
    fn a_file_that_another_one_replaced_or_that_has_a_second_name_is_not_handed_over() {
        let root = tempfile::tempdir().unwrap();
        let inbox = directory(root.path(), "inbox", 0o700);
        let changes: [fn(&Path, &Path); 2] = [
            |path, beside| {
                std::fs::write(beside, "of another").unwrap();
                std::fs::rename(beside, path).unwrap();
            },
            |path, beside| std::fs::hard_link(path, beside).unwrap(),
        ];
        for (name, change) in ["replaced", "linked"].into_iter().zip(changes) {
            let path = inbox.join(name);
            let mut file = File::create(&path).unwrap();
            change(&path, &inbox.join(format!("{name}-beside")));
            let written = write(&mut file, &path, b"{}", &CancellationToken::new());
            assert!(matches!(written, Err(InboxError::Changed)), "{name}");
            take_away(&path, &file.metadata().unwrap());
            assert!(path.exists(), "{name}");
        }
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
            assert!(matches!(leave(&Inbox::new(path)), Err(InboxError::Unsafe)));
        }
        let missing = leave(&Inbox::new(root.path().join("missing")));
        assert!(matches!(missing, Err(InboxError::Io(_))));
        for path in [open, below] {
            assert_eq!(std::fs::read_dir(path).unwrap().count(), 0);
        }
    }
}
