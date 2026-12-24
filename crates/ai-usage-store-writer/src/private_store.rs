//! Making the directory and the files of a store, private to their owner and durable from the start.

use std::fs::{DirBuilder, File, OpenOptions, Permissions};
use std::io;
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_store::private_files::{
    PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE, PrivateFileError, metadata_of, require_plain_file, sidecars_of,
};

/// Creates what is missing of the store's directory and of the database file, and takes back from other users what is
/// there. A link, or a file with a second name, is refused.
pub(crate) fn prepare(database: &Path) -> Result<(), PrivateFileError> {
    let directory = database.parent().unwrap_or(Path::new("."));
    match metadata_of(directory)? {
        Some(metadata) if !metadata.is_dir() => {
            return Err(PrivateFileError::UnsafeDirectory(directory.to_path_buf()));
        }
        Some(_) => {}
        None => {
            create_directories(directory, sync_parent_unless_closed)?;
        }
    }
    set_mode(directory, PRIVATE_DIRECTORY_MODE)?;

    let mut is_database_there = false;
    let [log, shared_memory] = sidecars_of(database);
    for file in [database, &log, &shared_memory] {
        if let Some(metadata) = metadata_of(file)? {
            require_plain_file(file, &metadata)?;
            set_mode(file, PRIVATE_FILE_MODE)?;
            is_database_there |= file == database;
        }
    }
    if !is_database_there {
        create_file(database)?;
        sync_directory(directory).map_err(|error| PrivateFileError::io(directory, error))?;
    }
    Ok(())
}

/// Creates each missing directory and makes its entry durable: a power loss must not drop the one that holds a store.
///
/// Tells whether `directory` itself was made here. Another one that came meanwhile is somebody else's.
pub(crate) fn create_directories(
    directory: &Path,
    sync_parent_of: impl Fn(&Path) -> Result<(), PrivateFileError>,
) -> Result<bool, PrivateFileError> {
    let mut is_made = false;
    let mut missing: Vec<PathBuf> = Vec::new();
    for ancestor in directory.ancestors() {
        if ancestor.as_os_str().is_empty() || metadata_of(ancestor)?.is_some() {
            break;
        }
        missing.push(ancestor.to_path_buf());
    }
    for created in missing.iter().rev() {
        match DirBuilder::new().mode(PRIVATE_DIRECTORY_MODE).create(created) {
            Ok(()) => {
                sync_parent_of(created)?;
                is_made = created == directory;
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(PrivateFileError::io(created, error)),
        }
    }
    Ok(is_made)
}

/// Syncs the directory that holds `path`. One this process may not open is left to the syncs of the files themselves.
pub(crate) fn sync_parent_unless_closed(path: &Path) -> Result<(), PrivateFileError> {
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    match File::open(parent) {
        Ok(directory) => directory
            .sync_all()
            .map_err(|error| PrivateFileError::io(parent, error)),
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => Ok(()),
        Err(error) => Err(PrivateFileError::io(parent, error)),
    }
}

pub(crate) fn sync_directory(directory: &Path) -> io::Result<()> {
    File::open(directory)?.sync_all()
}

fn create_file(path: &Path) -> Result<(), PrivateFileError> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(PRIVATE_FILE_MODE)
        .open(path)
        .map(drop)
        .map_err(|error| PrivateFileError::io(path, error))
}

pub(crate) fn set_mode(path: &Path, mode: u32) -> Result<(), PrivateFileError> {
    std::fs::set_permissions(path, Permissions::from_mode(mode)).map_err(|error| PrivateFileError::io(path, error))
}
