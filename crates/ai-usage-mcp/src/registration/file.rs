//! The files and the directory of a client, which other programs may change at any moment. What was decided from one look
//! at them holds only as long as they are still the same.

use std::fs::{Metadata, OpenOptions};
use std::io::{self, ErrorKind, Read as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};

use rustix::fs::{Access, OFlags, access};

use super::{Failure, OF_A_DIRECTORY, Reason};

/// Far more than a configuration holds.
pub(super) const LARGEST: u64 = 1024 * 1024;

/// What took the name of a file since it was looked at may be a link that leads elsewhere, or a pipe that would be waited
/// for.
const NO_LINK_NO_WAIT: OFlags = OFlags::NOFOLLOW.union(OFlags::NONBLOCK);

/// What has a name.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Seen {
    Nothing,
    File(Identity),
    /// A link, a directory or a device.
    SomethingElse,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Identity {
    device: u64,
    inode: u64,
    modified: (i64, i64),
    /// The permissions, and nothing else of it.
    pub(super) mode: u32,
    pub(super) size: u64,
}

impl Identity {
    fn of(metadata: &Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            mode: metadata.mode() & 0o777,
            size: metadata.size(),
        }
    }
}

pub(super) fn look(path: &Path) -> io::Result<Seen> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(Seen::File(Identity::of(&metadata))),
        Ok(_) => Ok(Seen::SomethingElse),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Seen::Nothing),
        Err(error) => Err(error),
    }
}

pub(super) fn require_same(path: &Path, seen: Seen) -> io::Result<()> {
    if look(path)? == seen { Ok(()) } else { Err(changed()) }
}

/// What the file holds, if it is the one that was seen, and stays it.
pub(super) fn read(path: &Path, seen: Identity) -> io::Result<Vec<u8>> {
    let flags = NO_LINK_NO_WAIT.bits().cast_signed();
    let file = OpenOptions::new().read(true).custom_flags(flags).open(path)?;
    let is_same = || Ok::<bool, io::Error>(Identity::of(&file.metadata()?) == seen);
    let mut content = Vec::new();
    if !is_same()? {
        return Err(changed());
    }
    (&file).take(LARGEST).read_to_end(&mut content)?;
    if is_same()? { Ok(content) } else { Err(changed()) }
}

/// Fails if this program may not write there. Nothing is opened for that.
pub(super) fn require_writable(path: &Path) -> io::Result<()> {
    Ok(access(path, Access::WRITE_OK)?)
}

fn changed() -> io::Error {
    io::Error::other("it changed after it was looked at")
}

/// A directory that is no link, and is not reached through one.
pub(super) struct Directory {
    pub(super) path: PathBuf,
    device: u64,
    inode: u64,
}

impl Directory {
    pub(super) fn look(path: &Path) -> Result<Self, Failure> {
        let of_system = |error: io::Error| Failure::of_system(&error, OF_A_DIRECTORY);
        // The name itself first: a link that leads nowhere is a link, and not a directory that is missing.
        let metadata = std::fs::symlink_metadata(path).map_err(of_system)?;
        if metadata.is_symlink() {
            return Err(Reason::DirectoryUnsafe.into());
        }
        if !metadata.is_dir() {
            return Err(Reason::DirectoryNotADirectory.into());
        }
        if path.canonicalize().map_err(of_system)? != path {
            return Err(Reason::DirectoryUnsafe.into());
        }
        Ok(Self {
            path: path.to_owned(),
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }

    pub(super) fn require_same(&self) -> io::Result<()> {
        let metadata = std::fs::symlink_metadata(&self.path)?;
        let is_same = metadata.is_dir() && (metadata.dev(), metadata.ino()) == (self.device, self.inode);
        if is_same && self.path.canonicalize()? == self.path {
            Ok(())
        } else {
            Err(changed())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::process::Command;
    use std::sync::mpsc::channel;
    use std::time::Duration;

    use super::super::OF_A_READ;
    use super::*;

    /// What happens to a file. Beside it is another one with the same text.
    type Change = fn(&Path, &Path) -> io::Result<()>;

    const CHANGES: [(&str, Change); 5] = [
        ("it holds something else", |file, _| fs::write(file, "{ }")),
        ("others may read it", |file, _| {
            fs::set_permissions(file, fs::Permissions::from_mode(0o644))
        }),
        ("another one took its place", |file, other| fs::rename(other, file)),
        ("it is a link", |file, other| {
            fs::remove_file(file)?;
            symlink(other, file)
        }),
        ("it is gone", |file, _| fs::remove_file(file)),
    ];

    #[test]
    fn a_file_that_became_another_one_is_not_read_or_replaced() {
        for (about, change) in CHANGES {
            let directory = tempfile::tempdir().unwrap();
            let [file, other] = ["file", "other"].map(|name| directory.path().join(name));
            for path in [&file, &other] {
                fs::write(path, "{}").unwrap();
                fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
            }
            let seen = look(&file).unwrap();
            let Seen::File(identity) = seen else {
                panic!("{about}: {seen:?}");
            };
            assert_eq!(read(&file, identity).unwrap(), b"{}", "{about}");
            require_same(&file, seen).unwrap();

            change(&file, &other).unwrap();
            assert!(read(&file, identity).is_err(), "{about}");
            assert!(require_same(&file, seen).is_err(), "{about}");
        }
    }

    #[test]
    fn a_link_is_not_followed_and_a_pipe_not_waited_for() {
        let directory = tempfile::tempdir().unwrap();
        let [file, link, pipe] = ["file", "link", "pipe"].map(|name| directory.path().join(name));
        fs::write(&file, "{}").unwrap();
        symlink(&file, &link).unwrap();
        assert!(Command::new("mkfifo").arg(&pipe).status().unwrap().success());
        let Seen::File(seen) = look(&file).unwrap() else {
            panic!("no file");
        };

        let refused = Failure::of_system(&read(&link, seen).unwrap_err(), OF_A_READ).text("");
        assert!(refused.contains("(target-not-regular-file, ELOOP)"), "{refused}");

        // Nobody has the other end of it.
        let (tell, told) = channel();
        std::thread::spawn(move || tell.send(read(&pipe, seen).is_err() && require_writable(&pipe).is_ok()));
        assert!(told.recv_timeout(Duration::from_secs(60)).unwrap());
    }

    #[test]
    fn a_directory_that_became_another_one_is_not_written_to() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let path = root.join("directory");
        fs::create_dir(&path).unwrap();
        let directory = Directory::look(&path).unwrap();
        directory.require_same().unwrap();
        fs::rename(&path, root.join("moved")).unwrap();
        assert!(directory.require_same().is_err(), "it is gone");
        symlink("moved", &path).unwrap();
        assert!(directory.require_same().is_err(), "it is a link to where it is now");
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(directory.require_same().is_err(), "another one took its place");
    }
}
