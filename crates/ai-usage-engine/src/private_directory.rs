//! A directory that only the user of the engine may open.

use std::fs::{DirBuilder, Metadata, Permissions};
use std::io;
use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

const MODE: u32 = 0o700;

#[derive(Debug, thiserror::Error)]
pub(crate) enum PrivateDirectoryError {
    /// A link, a file, or the directory of somebody else.
    #[error("{} must be a directory of the current user, reached without a link", .0.display())]
    Unsafe(PathBuf),
    #[error(transparent)]
    Io(#[from] io::Error),
}

fn is_own(metadata: &Metadata) -> bool {
    metadata.is_dir() && metadata.uid() == rustix::process::getuid().as_raw()
}

/// Fails unless it is a directory of this user that nobody else may open, and no link leads to it.
pub(crate) fn check(path: &Path) -> Result<(), PrivateDirectoryError> {
    check_that(path, |mode| mode & 0o077 == 0)
}

fn check_that(path: &Path, is_private: impl Fn(u32) -> bool) -> Result<(), PrivateDirectoryError> {
    let metadata = std::fs::symlink_metadata(path)?;
    if is_own(&metadata) && is_private(metadata.mode()) && std::fs::canonicalize(path)? == path {
        Ok(())
    } else {
        Err(PrivateDirectoryError::Unsafe(path.to_owned()))
    }
}

/// Makes the directory when it is missing. One that is there has to be private already, like the one it is in: others may
/// have put something into it, so taking their rights away now would not be enough.
pub(crate) fn require(path: &Path) -> Result<(), PrivateDirectoryError> {
    if let Some(parent) = path.parent() {
        check(parent)?;
    }
    match DirBuilder::new().mode(MODE).create(path) {
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error.into()),
        Ok(()) | Err(_) => {}
    }
    check_that(path, |mode| mode & 0o777 == MODE)
}

/// Makes the directory when it is missing, and takes the rights of others away when it is not.
pub(crate) fn ensure(path: &Path) -> Result<(), PrivateDirectoryError> {
    DirBuilder::new().mode(MODE).recursive(true).create(path)?;
    let before = std::fs::symlink_metadata(path)?;
    if !is_own(&before) || std::fs::canonicalize(path)? != path {
        return Err(PrivateDirectoryError::Unsafe(path.to_owned()));
    }
    if before.mode() & 0o7777 != MODE {
        std::fs::set_permissions(path, Permissions::from_mode(MODE))?;
    }
    let after = std::fs::symlink_metadata(path)?;
    if is_own(&after) && after.mode() & 0o777 == MODE && (after.dev(), after.ino()) == (before.dev(), before.ino()) {
        Ok(())
    } else {
        Err(PrivateDirectoryError::Unsafe(path.to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_directory_becomes_private_and_a_link_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().mode() & 0o777;

        let made = root.join("state/engine");
        ensure(&made).unwrap();
        assert_eq!((mode(&made), mode(&root.join("state"))), (0o700, 0o700));

        let open = root.join("open");
        DirBuilder::new().mode(0o755).create(&open).unwrap();
        ensure(&open).unwrap();
        assert_eq!(mode(&open), 0o700);

        let link = root.join("link");
        std::os::unix::fs::symlink(&open, &link).unwrap();
        assert!(matches!(ensure(&link), Err(PrivateDirectoryError::Unsafe(_))));
        assert!(matches!(
            ensure(&link.join("below")),
            Err(PrivateDirectoryError::Unsafe(_))
        ));
        std::fs::write(root.join("file"), "").unwrap();
        assert!(matches!(ensure(&root.join("file")), Err(PrivateDirectoryError::Io(_))));
    }

    #[test]
    fn a_directory_that_has_to_be_private_is_made_but_never_changed() {
        let place = tempfile::tempdir().unwrap();
        let root = place.path().canonicalize().unwrap().join("state");
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().mode() & 0o777;
        let is_refused = |path: &Path| matches!(require(path), Err(PrivateDirectoryError::Unsafe(_)));

        let inbox = root.join("inbox");
        require(&inbox).unwrap();
        assert_eq!(mode(&inbox), 0o700);
        require(&inbox).unwrap();
        for open in [0o755, 0o500] {
            std::fs::set_permissions(&inbox, Permissions::from_mode(open)).unwrap();
            assert!(is_refused(&inbox));
            assert_eq!(mode(&inbox), open);
        }
        std::fs::set_permissions(&inbox, Permissions::from_mode(0o700)).unwrap();
        std::os::unix::fs::symlink(&inbox, root.join("link")).unwrap();
        assert!(is_refused(&root.join("link")));
        std::fs::set_permissions(&root, Permissions::from_mode(0o755)).unwrap();
        assert!(is_refused(&inbox) && is_refused(&root.join("other")));
        assert!(!root.join("other").exists());
    }
}
