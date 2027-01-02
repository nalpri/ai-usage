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
    match sync_directory(parent) {
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => Ok(()),
        synced => synced.map_err(|error| PrivateFileError::io(parent, error)),
    }
}

pub(crate) fn sync_directory(directory: &Path) -> io::Result<()> {
    #[cfg(test)]
    watched::tell(directory)?;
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

/// Tells the tests what is synced. Nothing else shows a sync that is missing, but for a power loss.
#[cfg(test)]
pub(crate) mod watched {
    use std::cell::RefCell;
    use std::io;
    use std::path::{Path, PathBuf};

    struct Watch {
        synced: Vec<PathBuf>,
        fails: Box<dyn Fn(&Path) -> bool>,
    }

    thread_local! {
        static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
    }

    pub(crate) fn tell(path: &Path) -> io::Result<()> {
        WATCH.with_borrow_mut(|watch| {
            let Some(watch) = watch else {
                return Ok(());
            };
            watch.synced.push(path.to_path_buf());
            if (watch.fails)(path) {
                return Err(io::Error::other("the disk is gone"));
            }
            Ok(())
        })
    }

    /// What `work` syncs on this thread, in its order. The sync of a path that `fails` says so of fails.
    pub(crate) fn synced_by<T>(fails: impl Fn(&Path) -> bool + 'static, work: impl FnOnce() -> T) -> (T, Vec<PathBuf>) {
        WATCH.set(Some(Watch {
            synced: Vec::new(),
            fails: Box::new(fails),
        }));
        let done = work();
        (done, WATCH.take().map(|watch| watch.synced).unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::watched::synced_by;
    use super::*;

    /// A file that was synced is lost all the same when the directory that names it was not.
    #[test]
    fn whatever_is_made_for_a_store_outlives_a_power_loss() {
        let directory = TempDir::new().unwrap();
        let root = directory.path().to_path_buf();
        let database = root.join("one/two/usage.sqlite");
        let (prepared, synced) = synced_by(|_| false, || prepare(&database));
        prepared.unwrap();
        // The parent of each directory that was made, then the one of the file.
        assert_eq!(synced, [root.clone(), root.join("one"), root.join("one/two")]);

        let (prepared, synced) = synced_by(|_| false, || prepare(&database));
        prepared.unwrap();
        assert_eq!(synced, Vec::<PathBuf>::new(), "nothing was made");

        for failing in ["", "one", "one/two"] {
            let directory = TempDir::new().unwrap();
            let failing = directory.path().join(failing).components().collect::<PathBuf>();
            let database = directory.path().join("one/two/usage.sqlite");
            let (prepared, _) = synced_by(move |path| path == failing, || prepare(&database));
            let refused = prepared.unwrap_err().to_string();
            assert!(refused.contains("the disk is gone"), "{refused}");
        }
    }

    /// Its owner may enter it and not list it. Then it cannot be synced either, and the store is opened all the same.
    #[test]
    fn a_directory_that_cannot_be_opened_stops_no_store() {
        let directory = TempDir::new().unwrap();
        let parent = directory.path().join("closed");
        DirBuilder::new().create(&parent).unwrap();
        set_mode(&parent, 0o300).unwrap();
        let prepared = prepare(&parent.join("store/usage.sqlite"));
        set_mode(&parent, 0o700).unwrap();
        prepared.unwrap();
        assert!(parent.join("store/usage.sqlite").exists());
    }
}
