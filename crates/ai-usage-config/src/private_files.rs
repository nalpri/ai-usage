//! The configuration files belong to one user. One that is a link, or that has a second name, is refused: what is
//! written to it would also land elsewhere. They are never written in place: a power loss leaves the file as it was or
//! the whole new one.

use std::fs::{DirBuilder, File, Metadata, OpenOptions, Permissions};
use std::io::{self, Read as _, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use rustix::fs::{CWD, Mode, OFlags, RenameFlags};
use rustix::io::Errno;
use uuid::Uuid;

use crate::error::ConfigFault;

/// Far more than a configuration holds, and little enough to read whole.
const MAXIMUM_BYTES: u64 = 128 * 1024 * 1024;
const BYTE_ORDER_MARK: char = '\u{feff}';

/// The text of a private file, or `None` when nothing is there.
pub(crate) fn read_text(path: &Path) -> Result<Option<String>, ConfigFault> {
    let Some(before) = metadata_of(path)? else {
        return Ok(None);
    };
    require_private(path, &before)?;
    let file = open(path, OFlags::NOFOLLOW)?;
    let opened = file.metadata().map_err(ConfigFault::Io)?;
    require_same(path, &opened, &before, "opened")?;
    require_private(path, &opened)?;
    let text = read_bounded(path, file)?;
    let after = require_still_there(path, &opened, metadata_of(path)?)?;
    require_private(path, &after)?;
    Ok(Some(text))
}

/// The text of a file of the installation, which other people may own, link and share.
pub(crate) fn read_shared_text(path: &Path) -> Result<Option<String>, ConfigFault> {
    if metadata_of(path)?.is_none() {
        return Ok(None);
    }
    let file = open(path, OFlags::empty())?;
    let opened = file.metadata().map_err(ConfigFault::Io)?;
    if !opened.is_file() {
        return Err(ConfigFault::NotRegular(path.to_path_buf()));
    }
    let text = read_bounded(path, file)?;
    // Links are followed, as they were to open the file.
    require_still_there(path, &opened, if_there(std::fs::metadata(path))?)?;
    Ok(Some(text))
}

/// Creates a directory that is missing, with what is missing above it, and closes it to other people. A link in its place
/// is refused, and what it points at stays as it is.
pub fn ensure_private_directory(directory: &Path) -> Result<(), ConfigFault> {
    if metadata_of(directory)?.is_some_and(|metadata| !metadata.is_dir()) {
        return Err(ConfigFault::UnsafeDirectory(directory.to_path_buf()));
    }
    create_missing(directory).map_err(ConfigFault::Io)?;
    close_to_others(directory)
}

/// Changes the directory that was opened, since a link may have taken its name after any look at it.
fn close_to_others(directory: &Path) -> Result<(), ConfigFault> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    match rustix::fs::open(directory, flags, Mode::empty()) {
        Ok(opened) => rustix::fs::fchmod(opened, Mode::RWXU).map_err(|error| ConfigFault::Io(error.into())),
        // One that its owner cannot read cannot be opened to be repaired.
        Err(Errno::ACCESS) => {
            std::fs::set_permissions(directory, Permissions::from_mode(0o700)).map_err(ConfigFault::Io)
        }
        Err(Errno::LOOP | Errno::NOTDIR) => Err(ConfigFault::UnsafeDirectory(directory.to_path_buf())),
        Err(error) => Err(ConfigFault::Io(error.into())),
    }
}

fn create_missing(directory: &Path) -> io::Result<()> {
    let is_missing = |path: &&Path| matches!(path.try_exists(), Ok(false));
    let missing: Vec<&Path> = directory.ancestors().take_while(is_missing).collect();
    for path in missing.iter().rev() {
        match DirBuilder::new().mode(0o700).create(path) {
            // Another process that starts at the same moment.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && path.is_dir() => {}
            Err(error) => return Err(error),
            // The umask may have closed it to its owner too.
            Ok(()) => std::fs::set_permissions(path, Permissions::from_mode(0o700))?,
        }
    }
    // The entry of a directory is in its parent. Without it, a file that was flushed would be nowhere.
    missing
        .iter()
        .filter_map(|path| path.parent())
        .try_for_each(sync_directory)
}

fn sync_directory(directory: &Path) -> io::Result<()> {
    #[cfg(test)]
    tests::tell_synced(directory)?;
    File::open(directory)?.sync_all()
}

/// Puts a private file where there is none. When somebody else's is there it stays, and the answer is `false`.
pub(crate) fn create(path: &Path, text: &str) -> Result<bool, ConfigFault> {
    publish_by(rename_to_new, path, text)
}

/// Puts a new file in the place of a private one, or where there is none.
pub(crate) fn replace(path: &Path, text: &str) -> Result<(), ConfigFault> {
    if let Some(metadata) = metadata_of(path)? {
        require_private(path, &metadata)?;
    }
    publish_by(|temporary, path| rustix::fs::rename(temporary, path), path, text).map(drop)
}

type Rename = fn(&Path, &Path) -> Result<(), Errno>;

/// Writes the file beside its place and publishes it whole. The answer is `false` when `rename` found a file there.
fn publish_by(rename: Rename, path: &Path, text: &str) -> Result<bool, ConfigFault> {
    // Nobody could read it again. The lines of a file that people edit can take far more room than what it was read from.
    require_readable(path, text.len())?;
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(format!(".{}.{}.tmp", std::process::id(), Uuid::new_v4()));
    let temporary = PathBuf::from(temporary);
    let published = write_synced(&temporary, text).and_then(|()| match rename(&temporary, path) {
        Ok(()) => Ok(true),
        Err(Errno::EXIST) => Ok(false),
        // Not every system and file system can. Then only the lock keeps two writers apart. A hard link would replace
        // nothing either, but a process that is killed before it removes the first name leaves a file that is refused.
        Err(Errno::INVAL | Errno::NOTSUP | Errno::NOSYS) => std::fs::rename(&temporary, path).map(|()| true),
        Err(error) => Err(error.into()),
    });
    // After a rename there is nothing to remove, and a failure to write is the one to tell.
    drop(std::fs::remove_file(&temporary));
    let is_new = published.map_err(ConfigFault::Io)?;
    // Also for the file of somebody else, who may not have come that far.
    path.parent().map_or(Ok(()), sync_directory).map_err(ConfigFault::Io)?;
    Ok(is_new)
}

fn rename_to_new(temporary: &Path, path: &Path) -> Result<(), Errno> {
    rustix::fs::renameat_with(CWD, temporary, CWD, path, RenameFlags::NOREPLACE)
}

fn write_synced(path: &Path, text: &str) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    file.set_permissions(Permissions::from_mode(0o600))?;
    file.write_all(text.as_bytes())?;
    #[cfg(test)]
    tests::tell_synced(path)?;
    file.sync_all()
}

/// Opens a path without waiting, which a pipe would otherwise do until somebody writes to it.
fn open(path: &Path, flags: OFlags) -> Result<File, ConfigFault> {
    let flags = flags | OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC;
    match rustix::fs::open(path, flags, Mode::empty()) {
        Ok(descriptor) => Ok(File::from(descriptor)),
        Err(error) => Err(ConfigFault::Io(error.into())),
    }
}

fn require_readable(path: &Path, length: usize) -> Result<(), ConfigFault> {
    if u64::try_from(length).is_ok_and(|length| length <= MAXIMUM_BYTES) {
        return Ok(());
    }
    Err(ConfigFault::TooLarge {
        path: path.to_path_buf(),
        maximum: MAXIMUM_BYTES,
    })
}

fn read_bounded(path: &Path, file: File) -> Result<String, ConfigFault> {
    let mut bytes = Vec::new();
    file.take(MAXIMUM_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(ConfigFault::Io)?;
    require_readable(path, bytes.len())?;
    let text = String::from_utf8(bytes).map_err(|_| ConfigFault::NotText)?;
    Ok(match text.strip_prefix(BYTE_ORDER_MARK) {
        Some(rest) => rest.to_owned(),
        None => text,
    })
}

/// The metadata of the path itself, never of what a link points at. `None` means that nothing has this name. A link that
/// leads nowhere has it, and a path that cannot be looked at may have it.
pub(crate) fn metadata_of(path: &Path) -> Result<Option<Metadata>, ConfigFault> {
    if_there(std::fs::symlink_metadata(path))
}

/// Nothing is there below a plain file either.
fn if_there(metadata: io::Result<Metadata>) -> Result<Option<Metadata>, ConfigFault> {
    match metadata {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => Ok(None),
        Err(error) => Err(ConfigFault::Io(error)),
    }
}

fn changed(path: &Path, moment: &'static str) -> ConfigFault {
    ConfigFault::Changed {
        path: path.to_path_buf(),
        moment,
    }
}

fn require_same(path: &Path, opened: &Metadata, named: &Metadata, moment: &'static str) -> Result<(), ConfigFault> {
    if (opened.dev(), opened.ino()) == (named.dev(), named.ino()) {
        Ok(())
    } else {
        Err(changed(path, moment))
    }
}

/// Whoever replaced the file while it was read wrote what should have been read. `named` is what the path leads to now.
fn require_still_there(path: &Path, opened: &Metadata, named: Option<Metadata>) -> Result<Metadata, ConfigFault> {
    let named = named.ok_or_else(|| changed(path, "read"))?;
    require_same(path, opened, &named, "read")?;
    Ok(named)
}

/// An opened file that has no name left was replaced, which is not unsafe. The path is looked at again after the reading.
fn require_private(path: &Path, metadata: &Metadata) -> Result<(), ConfigFault> {
    if metadata.is_file() && metadata.nlink() <= 1 {
        Ok(())
    } else {
        Err(ConfigFault::UnsafeFile(path.to_path_buf()))
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use tempfile::TempDir;

    use super::*;

    type Write = fn(&Path);
    type Sync = Box<dyn FnMut(&Path) -> io::Result<()>>;

    thread_local! {
        static SYNC: RefCell<Option<Sync>> = const { RefCell::new(None) };
    }

    /// Nothing else shows a sync that is missing, but for a power loss.
    pub(super) fn tell_synced(path: &Path) -> io::Result<()> {
        SYNC.with_borrow_mut(|sync| sync.as_mut().map_or(Ok(()), |sync| sync(path)))
    }

    /// What `work` syncs on this thread, each with what `target` holds at that moment.
    fn synced_by(target: &Path, work: impl FnOnce()) -> Vec<(PathBuf, Option<String>)> {
        let synced = std::rc::Rc::new(RefCell::new(Vec::new()));
        let (told, target) = (synced.clone(), target.to_path_buf());
        SYNC.set(Some(Box::new(move |path| {
            told.borrow_mut()
                .push((path.to_path_buf(), std::fs::read_to_string(&target).ok()));
            Ok(())
        })));
        work();
        SYNC.set(None);
        synced.take()
    }

    /// A rename can reach the disk before the text does, and then the file would be empty after a power loss.
    #[test]
    fn a_new_text_is_on_the_disk_before_it_takes_the_place_of_the_old_one() {
        let directory = TempDir::new().unwrap();
        let root = directory.path().to_path_buf();
        let path = root.join("config/ai-usage/machine.json");
        let store = path.parent().unwrap().to_path_buf();
        let made = synced_by(&path, || ensure_private_directory(&store).unwrap());
        // The entry of each directory that was made is in the one above.
        assert_eq!(made, [(root.join("config"), None), (root, None)]);

        let writes: [(&str, Write); 2] = [
            ("old", |path| assert!(create(path, "old").unwrap())),
            ("new", |path| replace(path, "new").unwrap()),
        ];
        let mut before: Option<String> = None;
        for (text, write) in writes {
            let synced = synced_by(&path, || write(&path));
            let [(file, at_file), (named, at_named)] = <[_; 2]>::try_from(synced).unwrap();
            assert_eq!(file.extension().unwrap(), "tmp");
            assert_eq!(at_file, before);
            assert_eq!((named, at_named.as_deref()), (store.clone(), Some(text)));
            before = at_named;
        }
    }

    #[test]
    fn a_text_that_could_not_be_synced_leaves_the_old_one() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("machine.json");
        for before in [None, Some("old")] {
            SYNC.set(Some(Box::new(|_| Err(io::Error::other("the disk is gone")))));
            let (created, replaced) = (create(&path, "new"), replace(&path, "new"));
            SYNC.set(None);
            for refused in [created.map(drop), replaced] {
                assert!(matches!(refused, Err(ConfigFault::Io(_))));
            }
            assert_eq!(read_text(&path).unwrap().as_deref(), before);
            let count = std::fs::read_dir(directory.path()).unwrap().count();
            assert_eq!(count, usize::from(before.is_some()));
            if before.is_none() {
                create(&path, "old").unwrap();
            }
        }
    }

    #[test]
    fn a_file_that_is_there_is_never_replaced() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("machine.json");
        let created: Vec<String> = std::thread::scope(|scope| {
            let path = &path;
            let write = |index: usize| move || create(path, &index.to_string()).unwrap().then_some(index);
            let writers: Vec<_> = (0..8).map(|index| scope.spawn(write(index))).collect();
            let created = writers.into_iter().filter_map(|writer| writer.join().unwrap());
            created.map(|index| index.to_string()).collect()
        });
        assert_eq!(created, [std::fs::read_to_string(&path).unwrap()]);
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
        assert_eq!(std::fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
    }

    #[test]
    fn a_file_is_created_where_the_system_cannot_rename_without_replacing() {
        let without: [Rename; 3] = [
            |_, _| Err(Errno::INVAL),
            |_, _| Err(Errno::NOTSUP),
            |_, _| Err(Errno::NOSYS),
        ];
        for rename in without {
            let directory = TempDir::new().unwrap();
            let path = directory.path().join("machine.json");
            assert!(publish_by(rename, &path, "{}").unwrap());
            assert_eq!(read_text(&path).unwrap().as_deref(), Some("{}"));
            assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
        }
        let directory = TempDir::new().unwrap();
        let refused = publish_by(|_, _| Err(Errno::IO), &directory.path().join("machine.json"), "{}");
        assert!(matches!(refused, Err(ConfigFault::Io(_))));
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_text_that_nobody_could_read_again_is_not_written() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("config.json");
        std::fs::write(&path, "{}").unwrap();
        let longest = usize::try_from(MAXIMUM_BYTES).unwrap();
        let refused = replace(&path, &" ".repeat(longest + 1));
        assert!(matches!(refused, Err(ConfigFault::TooLarge { .. })));
        assert_eq!(read_text(&path).unwrap().as_deref(), Some("{}"));
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_directory_is_opened_to_its_owner_and_closed_to_others() {
        for mode in [0o300, 0o500, 0o755] {
            let root = TempDir::new().unwrap();
            let directory = root.path().join("directory");
            std::fs::create_dir(&directory).unwrap();
            std::fs::set_permissions(&directory, Permissions::from_mode(mode)).unwrap();
            ensure_private_directory(&directory).unwrap();
            assert_eq!(std::fs::metadata(&directory).unwrap().mode() & 0o777, 0o700, "{mode:o}");
        }
    }

    #[test]
    fn a_directory_that_became_a_link_is_left_as_it_is() {
        let root = TempDir::new().unwrap();
        let elsewhere = root.path().join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        std::fs::set_permissions(&elsewhere, Permissions::from_mode(0o755)).unwrap();
        let directory = root.path().join("directory");
        std::os::unix::fs::symlink(&elsewhere, &directory).unwrap();
        let refused = close_to_others(&directory);
        assert!(matches!(refused, Err(ConfigFault::UnsafeDirectory(_))));
        assert_eq!(std::fs::metadata(&elsewhere).unwrap().mode() & 0o777, 0o755);
    }

    #[test]
    fn a_file_replaced_while_it_is_read_is_refused() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("config.json");
        let replacement = directory.path().join("replacement.json");
        std::fs::write(&path, "{}").unwrap();
        std::fs::write(&replacement, "{}").unwrap();
        let opened = File::open(&path).unwrap().metadata().unwrap();
        let now = || metadata_of(&path).unwrap();
        let is_changed = |answer| matches!(answer, Err(ConfigFault::Changed { moment: "read", .. }));
        require_still_there(&path, &opened, now()).unwrap();

        let second_name = directory.path().join("second.json");
        std::fs::hard_link(&path, &second_name).unwrap();
        let named = require_still_there(&path, &opened, now()).unwrap();
        assert!(matches!(
            require_private(&path, &named),
            Err(ConfigFault::UnsafeFile(_))
        ));
        std::fs::remove_file(&second_name).unwrap();

        std::fs::rename(&replacement, &path).unwrap();
        assert!(is_changed(require_still_there(&path, &opened, now())));
        std::fs::remove_file(&path).unwrap();
        assert!(is_changed(require_still_there(&path, &opened, now())));
    }
}
