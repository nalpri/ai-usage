//! The files of a store belong to one user: the directory has mode 0700, the database and its sidecars 0600, and none
//! of them is a link. A store that is anything else is refused, and a reader does not repair it.

use std::fs::Metadata;
use std::io;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};

pub const PRIVATE_DIRECTORY_MODE: u32 = 0o700;
pub const PRIVATE_FILE_MODE: u32 = 0o600;

#[derive(Debug, thiserror::Error)]
pub enum PrivateFileError {
    #[error("usage-store directory is unsafe: {}", .0.display())]
    UnsafeDirectory(PathBuf),
    #[error("usage-store file is unsafe: {}", .0.display())]
    UnsafeFile(PathBuf),
    #[error("usage-store path is not owner-only: {}", .0.display())]
    NotOwnerOnly(PathBuf),
    #[error("usage-store path is not owned by the current user: {}", .0.display())]
    ForeignOwner(PathBuf),
    #[error("usage-store database is unavailable")]
    DatabaseUnavailable,
    #[error("usage-store identity changed while it was opened")]
    IdentityChanged,
    #[error("{}: {source}", path.display())]
    Io { path: PathBuf, source: io::Error },
}

impl PrivateFileError {
    /// Whether other users could have changed what the store holds.
    pub fn is_unsafe(&self) -> bool {
        matches!(
            self,
            Self::UnsafeDirectory(_) | Self::UnsafeFile(_) | Self::NotOwnerOnly(_)
        )
    }

    pub fn io(path: &Path, source: io::Error) -> Self {
        Self::Io {
            path: path.to_path_buf(),
            source,
        }
    }
}

/// Which files a path named when it was inspected.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StoreIdentity {
    database: FileIdentity,
    directory: FileIdentity,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct FileIdentity {
    device: u64,
    inode: u64,
}

impl FileIdentity {
    fn of(metadata: &Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        }
    }
}

/// The metadata of the path itself, never of what a link points at. `None` when nothing is there. A path that leads
/// through a file is wrong, and fails.
pub fn metadata_of(path: &Path) -> Result<Option<Metadata>, PrivateFileError> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(PrivateFileError::io(path, error)),
    }
}

/// The write-ahead log and the shared memory SQLite keeps beside a database.
pub fn sidecars_of(database: &Path) -> [PathBuf; 2] {
    ["-wal", "-shm"].map(|suffix| {
        let mut name = database.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    })
}

/// Checks the directory, the database and its sidecars, and changes none of them.
pub fn inspect(database: &Path) -> Result<StoreIdentity, PrivateFileError> {
    let directory = database.parent().unwrap_or(Path::new("."));
    let directory_metadata = metadata_of(directory)?
        .filter(Metadata::is_dir)
        .ok_or_else(|| PrivateFileError::UnsafeDirectory(directory.to_path_buf()))?;
    require_private(directory, &directory_metadata, PRIVATE_DIRECTORY_MODE)?;

    let database_metadata = metadata_of(database)?.ok_or(PrivateFileError::DatabaseUnavailable)?;
    require_private_file(database, &database_metadata)?;
    for sidecar in sidecars_of(database) {
        if let Some(metadata) = metadata_of(&sidecar)? {
            require_private_file(&sidecar, &metadata)?;
        }
    }
    Ok(StoreIdentity {
        database: FileIdentity::of(&database_metadata),
        directory: FileIdentity::of(&directory_metadata),
    })
}

/// Fails when the path no longer names the files that were inspected. It narrows an accidental replacement during the
/// open, and is no protection from a process of the same user that swaps the file and puts it back.
pub fn require_unchanged(database: &Path, inspected: StoreIdentity) -> Result<(), PrivateFileError> {
    if inspect(database)? == inspected {
        Ok(())
    } else {
        Err(PrivateFileError::IdentityChanged)
    }
}

fn require_private_file(path: &Path, metadata: &Metadata) -> Result<(), PrivateFileError> {
    require_plain_file(path, metadata)?;
    require_private(path, metadata, PRIVATE_FILE_MODE)
}

/// Fails for anything but a file with one name.
pub fn require_plain_file(path: &Path, metadata: &Metadata) -> Result<(), PrivateFileError> {
    if metadata.is_file() && metadata.nlink() <= 1 {
        Ok(())
    } else {
        Err(PrivateFileError::UnsafeFile(path.to_path_buf()))
    }
}

fn require_private(path: &Path, metadata: &Metadata, mode: u32) -> Result<(), PrivateFileError> {
    if metadata.uid() != rustix::process::getuid().as_raw() {
        return Err(PrivateFileError::ForeignOwner(path.to_path_buf()));
    }
    if metadata.mode() & 0o7777 != mode {
        return Err(PrivateFileError::NotOwnerOnly(path.to_path_buf()));
    }
    Ok(())
}
