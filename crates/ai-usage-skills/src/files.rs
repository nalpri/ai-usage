//! Files that are read whole, and a directory that stays the same one whatever takes its name.
//!
//! No link is followed at the end of a path. What is written goes through a [`Directory`], which was opened and then found
//! to be the one at its path: a link that takes the place of the directory, or of one above it, changes nothing for whoever
//! holds it.

use std::fs::File;
use std::io::{self, Read as _};
use std::os::fd::OwnedFd;

use rustix::fs::{AtFlags, FileType, Mode, OFlags, Stat};
use rustix::io::Errno;
use serde_json::Value;

use crate::path;

/// Opens without waiting, which a pipe would otherwise do until somebody writes to it.
const READING: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);

/// A directory that nobody may list can still be written to by name.
#[cfg(target_os = "linux")]
const REACHING: OFlags = OFlags::PATH;
#[cfg(not(target_os = "linux"))]
const REACHING: OFlags = OFlags::RDONLY;

/// Which file a name stands for. Another file has another one for as long as this one is there.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Identity {
    pub(crate) device: rustix::fs::Dev,
    pub(crate) inode: u64,
}

impl Identity {
    pub(crate) fn of(stat: &Stat) -> Self {
        Self {
            device: stat.st_dev,
            inode: stat.st_ino,
        }
    }
}

pub(crate) fn kind_of(stat: &Stat) -> FileType {
    FileType::from_raw_mode(stat.st_mode)
}

/// Whether a document is of the version that is known here. Every file that both applications write says it.
pub(crate) fn is_first_version(document: &Value) -> bool {
    document.get("version").and_then(Value::as_f64) == Some(1.0)
}

/// What a file held, up to so many bytes.
#[derive(Debug)]
pub(crate) enum Contents {
    Whole {
        bytes: Vec<u8>,
        identity: Identity,
    },
    /// The bytes that were asked for, of more.
    Longer(Vec<u8>),
    Missing,
    /// A link, a directory, or anything else that is no file.
    NoFile,
    Unreadable,
}

/// Reads a file that is no link. The path to it may go through links.
pub(crate) fn read(path: &str, most: usize) -> Contents {
    read_opened(rustix::fs::open(path, READING, Mode::empty()), most)
}

fn read_opened(opened: Result<OwnedFd, Errno>, most: usize) -> Contents {
    let file = match opened {
        Ok(file) => file,
        Err(Errno::NOENT) => return Contents::Missing,
        Err(Errno::LOOP | Errno::NXIO) => return Contents::NoFile,
        Err(_) => return Contents::Unreadable,
    };
    let Ok(stat) = rustix::fs::fstat(&file) else {
        return Contents::Unreadable;
    };
    if kind_of(&stat) != FileType::RegularFile {
        return Contents::NoFile;
    }
    let mut bytes = Vec::new();
    let one_more = u64::try_from(most).unwrap_or(u64::MAX).saturating_add(1);
    if File::from(file).take(one_more).read_to_end(&mut bytes).is_err() {
        return Contents::Unreadable;
    }
    if bytes.len() > most {
        bytes.truncate(most);
        return Contents::Longer(bytes);
    }
    Contents::Whole {
        bytes,
        identity: Identity::of(&stat),
    }
}

/// Something that a directory has.
pub(crate) struct Entry {
    pub(crate) name: String,
    /// Of itself, and not of what a link leads to.
    pub(crate) kind: std::fs::FileType,
}

/// What a directory has, in the order in which the disk tells it.
pub(crate) fn entries(directory: &str) -> io::Result<impl Iterator<Item = io::Result<Entry>>> {
    Ok(std::fs::read_dir(directory)?.map(|entry| {
        let entry = entry?;
        Ok(Entry {
            name: entry.file_name().to_string_lossy().into_owned(),
            kind: entry.file_type()?,
        })
    }))
}

/// A directory of its own, whatever takes its name later.
#[derive(Debug)]
pub(crate) struct Directory {
    handle: OwnedFd,
    /// A test lets it make so many changes and then none, as if the process was killed there.
    #[cfg(test)]
    changes_left: std::cell::Cell<Option<usize>>,
}

impl Directory {
    /// The directory at a path that has no link in it. One that a link leads to by now is refused.
    pub(crate) fn at(canonical: &str) -> io::Result<Self> {
        let flags = REACHING | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let handle = rustix::fs::open(canonical, flags, Mode::empty())?;
        let opened = Identity::of(&rustix::fs::fstat(&handle)?);
        // A link above it may have led elsewhere when it was opened. It is not the same directory then, or there still is
        // a link.
        let is_there = path::canonical(canonical)? == canonical;
        if is_there && Identity::of(&rustix::fs::lstat(canonical)?) == opened {
            Ok(Self {
                handle,
                #[cfg(test)]
                changes_left: std::cell::Cell::new(None),
            })
        } else {
            Err(io::Error::other("another directory took its place"))
        }
    }

    pub(crate) fn read(&self, name: &str, most: usize) -> Contents {
        read_opened(rustix::fs::openat(&self.handle, name, READING, Mode::empty()), most)
    }

    /// What a name stands for, itself and not what it leads to.
    pub(crate) fn entry(&self, name: &str) -> io::Result<Option<Stat>> {
        match rustix::fs::statat(&self.handle, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => Ok(Some(stat)),
            Err(Errno::NOENT) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub(crate) fn open(&self, name: &str) -> io::Result<File> {
        Ok(rustix::fs::openat(&self.handle, name, READING, Mode::empty())?.into())
    }

    /// Makes a file that nobody else can read, where there is nothing.
    pub(crate) fn create(&self, name: &str) -> io::Result<File> {
        #[cfg(test)]
        self.count_change()?;
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        Ok(rustix::fs::openat(&self.handle, name, flags, Mode::RUSR | Mode::WUSR)?.into())
    }

    /// Gives a file a second name, where there is nothing. The answer is `false` when something is there.
    pub(crate) fn link(&self, name: &str, second: &str) -> io::Result<bool> {
        #[cfg(test)]
        self.count_change()?;
        match rustix::fs::linkat(&self.handle, name, &self.handle, second, AtFlags::empty()) {
            Ok(()) => Ok(true),
            Err(Errno::EXIST) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// Takes a name away while it still stands for this file.
    pub(crate) fn remove(&self, name: &str, identity: Identity) -> io::Result<bool> {
        #[cfg(test)]
        self.count_change()?;
        if self.entry(name)?.is_none_or(|stat| Identity::of(&stat) != identity) {
            return Ok(false);
        }
        match rustix::fs::unlinkat(&self.handle, name, AtFlags::empty()) {
            Ok(()) => Ok(true),
            Err(Errno::NOENT) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// The names that it has now stay after a power loss.
    pub(crate) fn sync(&self) -> io::Result<()> {
        #[cfg(test)]
        self.count_change()?;
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
        let readable = rustix::fs::openat(&self.handle, ".", flags, Mode::empty())?;
        Ok(rustix::fs::fsync(readable)?)
    }

    #[cfg(test)]
    pub(crate) fn stop_after(&self, changes: usize) {
        self.changes_left.set(Some(changes));
    }

    #[cfg(test)]
    fn count_change(&self) -> io::Result<()> {
        let left = self.changes_left.get();
        if left == Some(0) {
            return Err(io::Error::other("the process was killed"));
        }
        self.changes_left.set(left.map(|left| left - 1));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;

    fn text(path: &std::path::Path) -> &str {
        path.to_str().unwrap()
    }

    #[test]
    fn a_file_is_read_up_to_its_limit() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("file");
        fs::write(&file, "abcdef").unwrap();
        assert!(matches!(read(text(&file), 6), Contents::Whole { bytes, .. } if bytes == b"abcdef"));
        assert!(matches!(read(text(&file), 5), Contents::Longer(bytes) if bytes == b"abcde"));
    }

    #[test]
    fn what_is_no_file_is_not_read() {
        let directory = tempfile::tempdir().unwrap();
        let at = |name: &str| text(&directory.path().join(name)).to_owned();
        fs::write(at("file"), "a").unwrap();
        symlink(at("file"), at("link")).unwrap();
        rustix::fs::mkfifoat(rustix::fs::CWD, at("pipe"), Mode::RUSR | Mode::WUSR).unwrap();
        fs::write(at("closed"), "a").unwrap();
        fs::set_permissions(at("closed"), fs::Permissions::from_mode(0o0)).unwrap();
        assert!(matches!(read(&at("link"), 9), Contents::NoFile));
        assert!(matches!(read(&at("pipe"), 9), Contents::NoFile));
        assert!(matches!(read(&at(""), 9), Contents::NoFile));
        assert!(matches!(read(&at("closed"), 9), Contents::Unreadable));
        assert!(matches!(read(&at("file/below"), 9), Contents::Unreadable));
        assert!(matches!(read(&at("none"), 9), Contents::Missing));
    }

    #[test]
    fn a_directory_behind_a_link_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("real/inner")).unwrap();
        symlink(root.join("real"), root.join("link")).unwrap();
        assert!(Directory::at(text(&root.join("real/inner"))).is_ok());
        assert!(Directory::at(text(&root.join("link"))).is_err());
        assert!(Directory::at(text(&root.join("link/inner"))).is_err());
    }

    #[test]
    fn a_directory_stays_the_one_that_was_opened() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let [place, moved, elsewhere] = ["place", "moved", "elsewhere"].map(|name| root.join(name));
        fs::create_dir(&place).unwrap();
        fs::create_dir(&elsewhere).unwrap();
        fs::write(place.join("a"), "").unwrap();
        fs::write(elsewhere.join("a"), "").unwrap();
        let directory = Directory::at(text(&place)).unwrap();
        fs::rename(&place, &moved).unwrap();
        symlink(&elsewhere, &place).unwrap();
        assert!(directory.link("a", "b").unwrap());
        assert!(!directory.link("a", "b").unwrap());
        let identity = Identity::of(&directory.entry("a").unwrap().unwrap());
        assert!(directory.remove("a", identity).unwrap());
        directory.sync().unwrap();
        assert!(moved.join("b").exists() && !moved.join("a").exists());
        assert!(elsewhere.join("a").exists() && !elsewhere.join("b").exists());
    }

    #[test]
    fn only_the_file_that_was_seen_is_removed() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let directory = Directory::at(text(&root)).unwrap();
        // Kept, so that its number is not given to the next one.
        let first = directory.create("a").unwrap();
        let identity = Identity::of(&rustix::fs::fstat(&first).unwrap());
        fs::remove_file(root.join("a")).unwrap();
        assert!(!directory.remove("a", identity).unwrap());
        fs::write(root.join("a"), "").unwrap();
        assert!(!directory.remove("a", identity).unwrap());
        assert!(root.join("a").exists());
        assert_eq!(directory.create("a").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
    }
}
