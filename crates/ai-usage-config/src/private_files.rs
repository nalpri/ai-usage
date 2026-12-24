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

/// Opens a path without waiting, which a pipe would otherwise do until somebody writes to it.
fn open(path: &Path, flags: OFlags) -> Result<File, ConfigFault> {
    let flags = flags | OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC;
    match rustix::fs::open(path, flags, Mode::empty()) {
        Ok(descriptor) => Ok(File::from(descriptor)),
        Err(error) => Err(ConfigFault::Io(error.into())),
    }
}

fn read_bounded(path: &Path, file: File) -> Result<String, ConfigFault> {
    let mut bytes = Vec::new();
    file.take(MAXIMUM_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(ConfigFault::Io)?;
    if u64::try_from(bytes.len()).unwrap_or(u64::MAX) > MAXIMUM_BYTES {
        return Err(ConfigFault::TooLarge {
            path: path.to_path_buf(),
            maximum: MAXIMUM_BYTES,
        });
    }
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
    use tempfile::TempDir;

    use super::*;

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
