//! A file that only the user of the engine may open.

use std::fs::Metadata;
use std::os::unix::fs::MetadataExt as _;
use std::path::Path;

use rustix::process::getuid;

/// The device and the number of the file on it.
pub(crate) type Identity = (u64, u64);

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

/// Takes the file away unless another one has its name now, or somebody else could read or change it.
pub(crate) fn remove(path: &Path, judged: Identity) -> bool {
    let is_judged = |found: Metadata| is_private_file(&found) && identity(&found) == judged;
    std::fs::symlink_metadata(path).is_ok_and(is_judged) && std::fs::remove_file(path).is_ok()
}
