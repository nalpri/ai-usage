//! A file that only the user of the engine may open.

use std::fs::{File, Metadata, OpenOptions};
use std::io;
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::Path;

use rustix::fs::OFlags;
use rustix::process::getuid;

/// The device and the number of the file on it.
pub(crate) type Identity = (u64, u64);

/// What tells that a file is the one that was looked at, and holds what it held then. Whoever writes to it can give it back
/// its size and its date, and not the moment of its last change.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Seen {
    pub(crate) identity: Identity,
    pub(crate) size: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Seen {
    pub(crate) fn of(metadata: &Metadata) -> Self {
        Self {
            identity: identity(metadata),
            size: metadata.size(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        }
    }

    pub(crate) fn is_still_at(&self, path: &Path) -> bool {
        path.symlink_metadata().is_ok_and(|found| Self::of(&found) == *self)
    }
}

pub(crate) fn identity(metadata: &Metadata) -> Identity {
    (metadata.dev(), metadata.ino())
}

pub(crate) fn is_private_file(metadata: &Metadata) -> bool {
    metadata.is_file() && metadata.nlink() == 1 && is_own(metadata) && is_closed_to_others(metadata)
}

pub(crate) fn is_own(metadata: &Metadata) -> bool {
    metadata.uid() == getuid().as_raw()
}

pub(crate) fn is_closed_to_others(metadata: &Metadata) -> bool {
    metadata.mode() & 0o077 == 0
}

/// Opens a file to read it.
pub(crate) fn open(path: &Path) -> io::Result<File> {
    // A pipe that nobody writes to would never be opened, and a link may lead anywhere.
    let flags = OFlags::NOFOLLOW | OFlags::NONBLOCK;
    OpenOptions::new()
        .read(true)
        .custom_flags(flags.bits().cast_signed())
        .open(path)
}

/// Takes the file away unless another one has its name now, or somebody else could read or change it.
pub(crate) fn remove(path: &Path, judged: Identity) -> bool {
    let is_judged = |found: Metadata| is_private_file(&found) && identity(&found) == judged;
    std::fs::symlink_metadata(path).is_ok_and(is_judged) && std::fs::remove_file(path).is_ok()
}
