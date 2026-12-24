//! A file for one person, in a place that this person names. The Rust counterpart of `writePortableFile` of `apps/cli`.
//!
//! It is written beside its place and takes the place when it is whole. A link there is replaced, and what it leads to
//! stays as it is.

use std::fmt;
use std::fs::{OpenOptions, Permissions, create_dir, remove_file, rename, set_permissions};
use std::io::{self, ErrorKind, Write as _};
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
use std::path::Path;

use rustix::io::Errno;
use uuid::Uuid;

const PRIVATE: u32 = 0o600;

#[derive(Debug, thiserror::Error)]
#[error("writeFile {path}: {fault}")]
pub(crate) struct ExportFileError {
    path: String,
    #[source]
    fault: Fault,
}

/// What the system refused.
#[derive(Debug, thiserror::Error)]
struct Fault {
    #[source]
    error: io::Error,
    /// What was tried, and with which paths.
    tried: String,
}

pub(super) fn write_private(path: &str, text: &str) -> Result<(), ExportFileError> {
    publish(path, text).map_err(|fault| ExportFileError {
        path: path.to_owned(),
        fault,
    })
}

fn publish(path: &str, text: &str) -> Result<(), Fault> {
    let directory = directory_of(path);
    make_directories(Path::new(directory)).map_err(Fault::of(|| format!("mkdir '{directory}'")))?;
    let name = format!(".{}.{}.{}.tmp", name_of(path), std::process::id(), Uuid::new_v4());
    let temporary = joined(directory, &name);
    let published = write_and_rename(&temporary, path, text);
    match remove_file(&temporary) {
        // The reference tells what it saw last.
        Err(error) if error.kind() != ErrorKind::NotFound => Err(Fault::of(|| format!("rm '{temporary}'"))(error)),
        _ => published,
    }
}

fn write_and_rename(temporary: &str, path: &str, text: &str) -> Result<(), Fault> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(PRIVATE);
    let mut file = options
        .open(temporary)
        .map_err(Fault::of(|| format!("open '{temporary}'")))?;
    file.write_all(text.as_bytes())
        .map_err(Fault::of(|| "write".to_owned()))?;
    drop(file);
    rename(temporary, path).map_err(Fault::of(|| format!("rename '{temporary}' -> '{path}'")))?;
    // Whatever the umask took away.
    set_permissions(path, Permissions::from_mode(PRIVATE)).map_err(Fault::of(|| format!("chmod '{path}'")))
}

/// Unlike [`std::fs::create_dir_all`], it tells the failure of the last directory and not of one above it.
fn make_directories(directory: &Path) -> io::Result<()> {
    match create_dir(directory) {
        Err(error) if error.kind() == ErrorKind::AlreadyExists && directory.is_dir() => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let Some(parent) = directory.parent().filter(|parent| !parent.as_os_str().is_empty()) else {
                return Err(error);
            };
            match make_directories(parent) {
                Err(error) if error.kind() != ErrorKind::AlreadyExists => return Err(error),
                _ => {}
            }
            match create_dir(directory) {
                // Somebody else made it at the same moment.
                Err(error) if error.kind() == ErrorKind::AlreadyExists && directory.is_dir() => Ok(()),
                made => made,
            }
        }
        made => made,
    }
}

/// `path.dirname` of Node.
fn directory_of(path: &str) -> &str {
    let named = path.trim_end_matches('/');
    match named.rfind('/') {
        None if path.starts_with('/') => "/",
        None => ".",
        Some(0) => "/",
        Some(1) if path.starts_with("//") => "//",
        Some(end) => named.get(..end).unwrap_or_default(),
    }
}

/// `path.basename` of Node.
fn name_of(path: &str) -> &str {
    let named = path.trim_end_matches('/');
    named.rsplit_once('/').map_or(named, |(_, name)| name)
}

/// `path.join` of Node: it knows no links, so `link/..` is where the link is.
fn joined(directory: &str, name: &str) -> String {
    let root = if directory.starts_with('/') { "/" } else { "" };
    let mut parts: Vec<&str> = Vec::new();
    for part in directory.split('/').chain([name]) {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => drop(parts.pop()),
            ".." if !root.is_empty() => {}
            part => parts.push(part),
        }
    }
    format!("{root}{}", parts.join("/"))
}

impl Fault {
    fn of(tried: impl FnOnce() -> String) -> impl FnOnce(io::Error) -> Self {
        move |error| Self { error, tried: tried() }
    }
}

/// In the words of the runtime of the reference.
impl fmt::Display for Fault {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (code, words) = match Errno::from_io_error(&self.error) {
            Some(Errno::ACCESS) => ("EACCES", "permission denied"),
            Some(Errno::BUSY) => ("EBUSY", "resource busy or locked"),
            Some(Errno::EXIST) => ("EEXIST", "file already exists"),
            Some(Errno::FBIG) => ("EFBIG", "file too large"),
            Some(Errno::INVAL) => ("EINVAL", "invalid argument"),
            Some(Errno::IO) => ("EIO", "i/o error"),
            Some(Errno::ISDIR) => ("EISDIR", "illegal operation on a directory"),
            Some(Errno::LOOP) => ("ELOOP", "too many symbolic links encountered"),
            Some(Errno::MFILE) => ("EMFILE", "too many open files"),
            Some(Errno::NAMETOOLONG) => ("ENAMETOOLONG", "name too long"),
            Some(Errno::NOENT) => ("ENOENT", "no such file or directory"),
            Some(Errno::NOSPC) => ("ENOSPC", "no space left on device"),
            Some(Errno::NOTDIR) => ("ENOTDIR", "not a directory"),
            Some(Errno::PERM) => ("EPERM", "operation not permitted"),
            Some(Errno::ROFS) => ("EROFS", "read-only file system"),
            Some(Errno::XDEV) => ("EXDEV", "cross-device link not permitted"),
            _ => return write!(formatter, "{}, {}", self.error, self.tried),
        };
        write!(formatter, "{code}: {words}, {}", self.tried)
    }
}
