//! The files of a history that another program writes. That program may append to them, compress them, move them or
//! delete them at any moment, and it never waits for a reader.

use std::fs::{File, Metadata, OpenOptions};
use std::io;
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};

use rustix::fs::OFlags;
use serde::{Deserialize, Serialize};

/// What could not be read, and why. The text is for the log of this machine: it holds a path.
#[derive(Debug, thiserror::Error)]
#[error("{}: {fault}", path.display())]
pub struct HistoryError {
    pub path: PathBuf,
    #[source]
    pub fault: HistoryFault,
}

#[derive(Debug, thiserror::Error)]
pub enum HistoryFault {
    #[error("the archive is damaged: {0}")]
    Archive(String),
    #[error("the collection was cancelled")]
    Cancelled,
    #[error("something else took its name while it was read")]
    Changed,
    #[error(transparent)]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("not a directory")]
    NotADirectory,
    #[error("not a regular file")]
    NotAFile,
    #[error("the text is no UTF-8")]
    NotUtf8,
    #[error("larger than {0} bytes")]
    TooLarge(u64),
    #[error("more than {0} directories deep")]
    TooDeep(usize),
    #[error("more than {0} files")]
    TooManyFiles(usize),
}

impl HistoryFault {
    pub(crate) fn at(self, path: &Path) -> HistoryError {
        HistoryError {
            path: path.to_path_buf(),
            fault: self,
        }
    }
}

impl HistoryError {
    /// A closed word, for a log that holds no path.
    pub fn reason(&self) -> &'static str {
        match self.fault {
            HistoryFault::Archive(_) => "history-archive-damaged",
            HistoryFault::Cancelled => "collection-cancelled",
            HistoryFault::Changed => "history-replaced",
            HistoryFault::Database(_) => "history-database-unreadable",
            HistoryFault::Io(_) => "history-unreadable",
            HistoryFault::NotADirectory | HistoryFault::NotAFile => "history-of-another-kind",
            HistoryFault::NotUtf8 => "history-not-text",
            HistoryFault::TooLarge(_) => "history-too-large",
            HistoryFault::TooDeep(_) => "history-too-deep",
            HistoryFault::TooManyFiles(_) => "history-too-many-files",
        }
    }

    /// Whether nothing has this name any more.
    pub(crate) fn is_missing(&self) -> bool {
        matches!(&self.fault, HistoryFault::Io(error) if error.kind() == io::ErrorKind::NotFound)
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        matches!(self.fault, HistoryFault::Cancelled)
    }
}

/// What tells that a file is the one that was read before.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct Stamp {
    pub(crate) size: u64,
    /// Nanoseconds since 1970.
    pub(crate) modified: i64,
}

impl Stamp {
    /// Of a regular file. A link has none, whatever it leads to.
    pub(crate) fn of(path: &Path) -> Option<Self> {
        let metadata = path.symlink_metadata().ok()?;
        metadata.is_file().then(|| Self {
            size: metadata.size(),
            modified: modified(&metadata),
        })
    }
}

fn modified(metadata: &Metadata) -> i64 {
    // A file from after 2262 is as old as any other one that late.
    metadata
        .mtime()
        .saturating_mul(1_000_000_000)
        .saturating_add(metadata.mtime_nsec())
}

/// A regular file that is open, and still has to have its name when it was read.
pub(crate) struct OpenFile {
    pub(crate) file: File,
    pub(crate) size: u64,
    identity: (u64, u64),
}

impl OpenFile {
    pub(crate) fn open(path: &Path, most_bytes: u64) -> Result<Self, HistoryFault> {
        let before = regular(path)?;
        if before.size() > most_bytes {
            return Err(HistoryFault::TooLarge(most_bytes));
        }
        let flags = (OFlags::NOFOLLOW | OFlags::NONBLOCK).bits().cast_signed();
        let file = OpenOptions::new().read(true).custom_flags(flags).open(path)?;
        let opened = file.metadata()?;
        if !opened.is_file() || identity(&opened) != identity(&before) {
            return Err(HistoryFault::Changed);
        }
        Ok(Self {
            file,
            size: opened.size(),
            identity: identity(&opened),
        })
    }

    /// What was read counts only if this succeeds.
    pub(crate) fn is_still_at(&self, path: &Path) -> Result<(), HistoryFault> {
        let after = path.symlink_metadata()?;
        if identity(&after) == self.identity {
            Ok(())
        } else {
            Err(HistoryFault::Changed)
        }
    }
}

/// The path of a database that is no link itself. SQLite refuses a link anywhere in a path when it is told to follow none,
/// and the directory may well be reached through one.
pub(crate) fn database_path(path: &Path) -> io::Result<PathBuf> {
    let (Some(directory), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::ErrorKind::InvalidFilename.into());
    };
    Ok(directory.canonicalize()?.join(name))
}

fn identity(metadata: &Metadata) -> (u64, u64) {
    (metadata.dev(), metadata.ino())
}

fn regular(path: &Path) -> Result<Metadata, HistoryFault> {
    let metadata = path.symlink_metadata()?;
    if metadata.is_file() {
        Ok(metadata)
    } else {
        Err(HistoryFault::NotAFile)
    }
}

/// How far a search goes.
#[derive(Clone, Copy, Debug)]
pub(crate) struct WalkLimits {
    pub(crate) depth: usize,
    /// The files it keeps, the latest ones.
    pub(crate) files: usize,
    /// The files it looks at before it gives up.
    pub(crate) visited_files: usize,
}

#[derive(Debug, Default)]
pub(crate) struct NewestFiles {
    pub(crate) paths: Vec<PathBuf>,
    /// The names of the files that were left out.
    pub(crate) omitted: Vec<String>,
}

/// The files below `root` that `is_wanted` takes by their name, and of too many of them the ones that were changed last.
///
/// No link is followed. What disappears while this looks is left out, and any other failure stops the search. When there
/// is no `root` there are no files. A name that is no UTF-8 is none of a history.
pub(crate) fn newest_files(
    root: &Path,
    limits: WalkLimits,
    is_wanted: impl Fn(&str) -> bool,
) -> Result<NewestFiles, HistoryError> {
    let mut found: Vec<(i64, PathBuf)> = Vec::new();
    let mut omitted = Vec::new();
    let mut keep_newest = |found: &mut Vec<(i64, PathBuf)>| {
        found.sort_unstable_by(|(left, left_path), (right, right_path)| {
            right.cmp(left).then_with(|| left_path.cmp(right_path))
        });
        let names = found.drain(limits.files.min(found.len())..);
        omitted.extend(names.filter_map(|(_, path)| Some(path.file_name()?.to_str()?.to_owned())));
    };
    if !root.exists() {
        return Ok(NewestFiles::default());
    }
    let mut visited = 0;
    let mut directories = vec![(0, root.to_path_buf())];
    while let Some((depth, directory)) = directories.pop() {
        if depth > limits.depth {
            return Err(HistoryFault::TooDeep(limits.depth).at(&directory));
        }
        let entries = match entries_of(&directory) {
            Ok(entries) => entries,
            Err(HistoryFault::Io(error)) if error.kind() == io::ErrorKind::NotFound && depth > 0 => continue,
            Err(fault) => return Err(fault.at(&directory)),
        };
        for (name, metadata) in entries {
            if metadata.is_dir() {
                directories.push((depth + 1, directory.join(name)));
            } else if metadata.is_file() && is_wanted(&name) {
                visited += 1;
                if visited > limits.visited_files {
                    return Err(HistoryFault::TooManyFiles(limits.visited_files).at(root));
                }
                found.push((modified(&metadata), directory.join(name)));
                if found.len() >= limits.files.saturating_mul(2).max(1) {
                    keep_newest(&mut found);
                }
            }
        }
    }
    keep_newest(&mut found);
    Ok(NewestFiles {
        paths: found.into_iter().map(|(_, path)| path).collect(),
        omitted,
    })
}

fn entries_of(directory: &Path) -> Result<Vec<(String, Metadata)>, HistoryFault> {
    if !directory.symlink_metadata()?.is_dir() {
        return Err(HistoryFault::NotADirectory);
    }
    let mut entries = Vec::new();
    for entry in directory.read_dir()? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        match entry.metadata() {
            Ok(metadata) => entries.push((name, metadata)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(entries)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::time::{Duration, UNIX_EPOCH};

    use tempfile::TempDir;

    use super::*;

    const LIMITS: WalkLimits = WalkLimits {
        depth: 2,
        files: 100,
        visited_files: 100,
    };

    fn is_history(name: &str) -> bool {
        name.ends_with(".jsonl")
    }

    fn write(root: &Path, name: &str, seconds: u64) {
        let path = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, name).unwrap();
        let file = OpenOptions::new().write(true).open(&path).unwrap();
        file.set_modified(UNIX_EPOCH + Duration::from_secs(seconds)).unwrap();
    }

    #[test]
    fn the_files_that_changed_last_are_kept() {
        let root = TempDir::new().unwrap();
        for index in 0..20 {
            write(root.path(), &format!("{}/{index}.jsonl", index % 3), 1000 + index);
        }
        write(root.path(), "newest.txt", 9000);
        let limits = WalkLimits { files: 4, ..LIMITS };
        let found = newest_files(root.path(), limits, is_history).unwrap();
        let mut names: Vec<_> = found.paths.iter().map(|path| path.file_name().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["16.jsonl", "17.jsonl", "18.jsonl", "19.jsonl"]);
        assert_eq!(found.omitted.len(), 16);
    }

    #[test]
    fn a_search_has_an_end() {
        let root = TempDir::new().unwrap();
        for name in ["a/b/1.jsonl", "a/b/2.jsonl", "a/b/no history"] {
            write(root.path(), name, 1);
        }
        let fault = |limits| newest_files(root.path(), limits, is_history).unwrap_err().fault;
        assert!(newest_files(root.path(), LIMITS, is_history).is_ok());
        assert!(matches!(
            fault(WalkLimits { depth: 1, ..LIMITS }),
            HistoryFault::TooDeep(1)
        ));
        let few = WalkLimits {
            visited_files: 1,
            ..LIMITS
        };
        assert!(matches!(fault(few), HistoryFault::TooManyFiles(1)));
    }

    #[test]
    fn no_link_is_followed() {
        let root = TempDir::new().unwrap();
        write(root.path(), "real/1.jsonl", 1);
        let linked = root.path().join("linked");
        symlink(root.path().join("real"), &linked).unwrap();
        symlink(root.path().join("real/1.jsonl"), root.path().join("2.jsonl")).unwrap();
        let found = newest_files(root.path(), LIMITS, is_history).unwrap();
        assert_eq!(found.paths, [root.path().join("real/1.jsonl")]);
        let failure = newest_files(&linked, LIMITS, is_history).unwrap_err();
        assert!(matches!(failure.fault, HistoryFault::NotADirectory));
        assert!(matches!(
            OpenFile::open(&root.path().join("2.jsonl"), 100).err(),
            Some(HistoryFault::NotAFile)
        ));
        assert!(
            newest_files(&root.path().join("nowhere"), LIMITS, is_history)
                .unwrap()
                .paths
                .is_empty()
        );
    }
}
