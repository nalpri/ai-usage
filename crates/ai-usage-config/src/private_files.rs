//! The configuration files belong to one user. One that is a link, or that has a second name, is refused: what is
//! written to it would also land elsewhere.

use std::fs::{File, Metadata};
use std::io::{self, Read as _};
use std::os::unix::fs::MetadataExt as _;
use std::path::Path;

use rustix::fs::{Mode, OFlags};

use crate::error::ConfigFault;

/// Far more than a configuration holds, and little enough to read whole.
const MAXIMUM_BYTES: u64 = 128 * 1024 * 1024;
const BYTE_ORDER_MARK: char = '\u{feff}';

/// The text of a private file, or `None` when nothing is there.
pub(crate) fn read_text(path: &Path) -> Result<Option<String>, ConfigFault> {
    if !path.exists() {
        return Ok(None);
    }
    let Some(before) = metadata_of(path)? else {
        return Ok(None);
    };
    require_private(path, &before)?;
    let descriptor = rustix::fs::open(
        path,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|error| ConfigFault::Io(error.into()))?;
    let file = File::from(descriptor);
    let opened = file.metadata().map_err(ConfigFault::Io)?;
    require_private(path, &opened)?;
    if (opened.dev(), opened.ino()) != (before.dev(), before.ino()) {
        return Err(ConfigFault::UnsafeFile(path.to_path_buf()));
    }
    read_bounded(file).map(Some)
}

/// The text of a file of the installation, which other people may own, link and share.
pub(crate) fn read_shared_text(path: &Path) -> Result<Option<String>, ConfigFault> {
    if !path.exists() {
        return Ok(None);
    }
    let file = File::open(path).map_err(ConfigFault::Io)?;
    read_bounded(file).map(Some)
}

fn read_bounded(file: File) -> Result<String, ConfigFault> {
    let mut bytes = Vec::new();
    file.take(MAXIMUM_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(ConfigFault::Io)?;
    if u64::try_from(bytes.len()).unwrap_or(u64::MAX) > MAXIMUM_BYTES {
        return Err(ConfigFault::TooLarge(MAXIMUM_BYTES));
    }
    let text = String::from_utf8(bytes).map_err(|_| ConfigFault::NotText)?;
    Ok(match text.strip_prefix(BYTE_ORDER_MARK) {
        Some(rest) => rest.to_owned(),
        None => text,
    })
}

/// The metadata of the path itself, never of what a link points at.
fn metadata_of(path: &Path) -> Result<Option<Metadata>, ConfigFault> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(ConfigFault::Io(error)),
    }
}

fn require_private(path: &Path, metadata: &Metadata) -> Result<(), ConfigFault> {
    if metadata.is_file() && metadata.nlink() == 1 {
        Ok(())
    } else {
        Err(ConfigFault::UnsafeFile(path.to_path_buf()))
    }
}
