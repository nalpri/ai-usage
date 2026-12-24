//! The directories a start creates on the way to its store, and what it owes them.
//!
//! A start that goes on has made the entry of each one durable. A start that is refused before that removes them,
//! deepest first. One that something else already wrote into, or that is no longer the one it created, stays, and the
//! refusal says so. A directory that another start created is that start's to sync.

use std::fs::DirBuilder;
use std::io;
use std::os::unix::fs::DirBuilderExt as _;
use std::path::{Path, PathBuf};

use super::LeaseError;
use super::files::{Directory, Identity, Target, resolved, stat_unless_absent};
use crate::private_store::sync_parent_unless_closed;

/// A directory that this start created, under its canonical path: a link repointed later leads nowhere else.
struct Created {
    identity: Identity,
    parent: PathBuf,
    path: PathBuf,
}

/// Finds the database a lease is for, and creates the directories it needs.
pub(super) fn prepare_target(database: &Path) -> Result<Target, LeaseError> {
    let database = resolved(database)?;
    let directory = database.parent().unwrap_or(Path::new("/"));
    let mut created = Vec::new();
    let is_store_created = create_missing(directory, &mut created).map_err(|error| remove_after(error, &created))?;
    check_target(&database, is_store_created, &created).map_err(|error| remove_after(error, &created))
}

fn check_target(database: &Path, is_store_created: bool, created: &[Created]) -> Result<Target, LeaseError> {
    let target = Target::inspect(database)?.ok_or_else(|| {
        LeaseError::refused("Usage engine database directory could not be prepared for writer exclusion.")
    })?;
    if is_store_created && !created.last().is_some_and(|store| is_same(store, &target.directory)) {
        return Err(LeaseError::refused(format!(
            "Usage engine store directory was replaced during start: {}",
            target.directory.path.display()
        )));
    }
    for directory in created.iter().rev() {
        sync_parent_unless_closed(&directory.path).map_err(|error| {
            LeaseError::refused(format!(
                "Usage engine store directory could not be synced to disk: {}: {error}",
                target.directory.path.display()
            ))
        })?;
    }
    Ok(target)
}

fn is_same(created: &Created, directory: &Directory) -> bool {
    created.path == directory.path && created.identity == directory.identity
}

/// Creates the missing directories down to `directory`, each with its own call, which tells this start's from those of
/// a peer. Returns whether `directory` itself is this start's.
fn create_missing(directory: &Path, created: &mut Vec<Created>) -> Result<bool, LeaseError> {
    let mut missing = Vec::new();
    for ancestor in directory.ancestors() {
        if stat_unless_absent(ancestor)?.is_some() {
            break;
        }
        missing.push(ancestor);
    }
    let mut is_last_created = false;
    // Where the next directory has to be, from the first one this start created down.
    let mut expected_parent: Option<PathBuf> = None;
    for path in missing.into_iter().rev() {
        is_last_created = match DirBuilder::new().mode(0o700).create(path) {
            Ok(()) => true,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && path.is_dir() => false,
            Err(error) => return Err(LeaseError::io(path, error)),
        };
        if is_last_created {
            let record = record_created(path, expected_parent.as_deref())?;
            expected_parent = Some(record.path.clone());
            created.push(record);
        } else if let (Some(parent), Some(name)) = (&mut expected_parent, path.file_name()) {
            parent.push(name);
        }
    }
    Ok(is_last_created)
}

fn record_created(path: &Path, expected_parent: Option<&Path>) -> Result<Created, LeaseError> {
    let changed = || {
        LeaseError::refused(format!(
            "Usage engine store directory changed during start; its created directories remain: {}",
            path.display()
        ))
    };
    let metadata = stat_unless_absent(path)?
        .filter(std::fs::Metadata::is_dir)
        .ok_or_else(changed)?;
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(changed());
    };
    let parent = std::fs::canonicalize(parent).map_err(|error| LeaseError::io(parent, error))?;
    if expected_parent.is_some_and(|expected| expected != parent) {
        return Err(changed());
    }
    Ok(Created {
        identity: Identity::of(&metadata),
        path: parent.join(name),
        parent,
    })
}

/// Removes what a refused start created, and returns the refusal.
fn remove_after(error: LeaseError, created: &[Created]) -> LeaseError {
    match created.iter().rev().try_for_each(remove_created) {
        Ok(()) => error,
        Err(second) => error.not_undone("Usage engine start failed and its store directories remain.", second),
    }
}

fn remove_created(created: &Created) -> Result<(), LeaseError> {
    let Some(current) = stat_unless_absent(&created.path)? else {
        return Ok(());
    };
    let parent = std::fs::canonicalize(&created.parent).map_err(|error| LeaseError::io(&created.parent, error))?;
    if !(current.is_dir() && created.identity.is_of(&current) && parent == created.parent) {
        return Err(LeaseError::refused(format!(
            "Usage engine store directory changed during start; its created directories remain: {}",
            created.path.display()
        )));
    }
    match std::fs::remove_dir(&created.path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(LeaseError::io(&created.path, error)),
        Ok(()) | Err(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{MetadataExt as _, symlink};

    use tempfile::TempDir;

    use super::*;

    fn refusal() -> LeaseError {
        LeaseError::refused("refused")
    }

    #[test]
    fn a_refused_start_removes_the_directories_it_created() {
        let directory = TempDir::new().unwrap();
        let root = directory.path().canonicalize().unwrap();
        fs::create_dir(root.join("there")).unwrap();
        let store = root.join("there/one/two");
        let mut created = Vec::new();
        assert!(create_missing(&store, &mut created).unwrap());
        assert_eq!(fs::metadata(&store).unwrap().mode() & 0o777, 0o700);
        assert_eq!(remove_after(refusal(), &created).to_string(), "refused");
        assert!(!root.join("there/one").exists());
        assert!(root.join("there").exists());
    }

    #[test]
    fn a_directory_that_is_no_longer_the_start_s_own_stays_and_is_told() {
        let changes: [fn(&Path); 3] = [
            |store| fs::write(store.join("file"), "").unwrap(),
            |store| {
                fs::rename(store, store.with_file_name("moved")).unwrap();
                fs::create_dir(store).unwrap();
            },
            |store| {
                fs::rename(store, store.with_file_name("moved")).unwrap();
                symlink("moved", store).unwrap();
            },
        ];
        for change in changes {
            let directory = TempDir::new().unwrap();
            let store = directory.path().canonicalize().unwrap().join("one/two");
            let mut created = Vec::new();
            create_missing(&store, &mut created).unwrap();
            change(&store);
            assert!(matches!(
                remove_after(refusal(), &created),
                LeaseError::NotUndone { .. }
            ));
            assert!(fs::symlink_metadata(&store).is_ok());
        }
    }

    #[test]
    fn nothing_is_created_over_what_is_no_directory() {
        let directory = TempDir::new().unwrap();
        let file = directory.path().join("file");
        fs::write(&file, "").unwrap();
        assert!(prepare_target(&file.join("store/usage-store.sqlite")).is_err());
        assert!(prepare_target(&file.join("usage-store.sqlite")).is_err());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}
