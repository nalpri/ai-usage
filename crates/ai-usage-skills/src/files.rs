//! Files that are read whole, and what a directory has. No link is followed at the end of a path.

use std::io;
use std::os::fd::OwnedFd;

use rustix::fs::{FileType, Mode, OFlags, Stat};
use rustix::io::Errno;
use serde_json::Value;

use crate::directory::before_call;

/// Opens without waiting, which a pipe would otherwise do until somebody writes to it.
pub(crate) const READING: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);

/// Which file a name stands for. Another file has another one for as long as this one is there.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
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
    read_opened(rustix::fs::open(path, READING, Mode::empty()), path, most)
}

/// Reads what was opened for [`READING`] by this name.
pub(crate) fn read_opened(opened: Result<OwnedFd, Errno>, name: &str, most: usize) -> Contents {
    let file = match opened {
        Ok(file) => file,
        Err(Errno::NOENT) => return Contents::Missing,
        Err(Errno::LOOP | Errno::NXIO) => return Contents::NoFile,
        Err(_) => return Contents::Unreadable,
    };
    let Ok(stat) = before_call("stat", &[name]).and_then(|()| rustix::fs::fstat(&file)) else {
        return Contents::Unreadable;
    };
    if kind_of(&stat) != FileType::RegularFile {
        return Contents::NoFile;
    }
    let mut bytes = vec![0; most.saturating_add(1)];
    let mut count = 0;
    while let Some(rest) = bytes.get_mut(count..).filter(|rest| !rest.is_empty()) {
        match before_call("read", &[name]).and_then(|()| rustix::io::pread(&file, rest, count as u64)) {
            Ok(0) => break,
            Ok(read) => count += read,
            Err(Errno::INTR) => {}
            Err(_) => return Contents::Unreadable,
        }
    }
    bytes.truncate(count.min(most));
    if count > most {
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
}
