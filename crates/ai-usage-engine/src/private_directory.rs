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

/// Makes the directory when it is missing, and takes the rights of others away when it is not.
pub(crate) fn ensure(path: &Path) -> Result<(), PrivateDirectoryError> {
    DirBuilder::new().mode(MODE).recursive(true).create(path)?;
    let is_own = |metadata: &Metadata| metadata.is_dir() && metadata.uid() == rustix::process::getuid().as_raw();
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
}
