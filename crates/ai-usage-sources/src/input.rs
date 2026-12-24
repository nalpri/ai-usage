//! The files of a history that another program writes. That program may append to them, compress them, move them or
//! delete them at any moment, and it never waits for a reader.

use std::fs::{DirEntry, File, Metadata, ReadDir};
use std::io;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};

use ai_usage_domain::text_order::{TextOrder, TextOrderError};
use rustix::fs::{Mode, OFlags};
use tokio_util::sync::CancellationToken;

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
    #[error("more than {0} histories")]
    TooManyFiles(usize),
    #[error(transparent)]
    TextOrder(#[from] TextOrderError),
}

/// Fails once the collection is cancelled.
pub(crate) fn go_on(cancellation: &CancellationToken) -> Result<(), HistoryFault> {
    if cancellation.is_cancelled() {
        return Err(HistoryFault::Cancelled);
    }
    Ok(())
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
            HistoryFault::TextOrder(_) => "text-order",
            HistoryFault::TooManyFiles(_) => "history-too-many-files",
        }
    }

    /// What the log of events calls the step that failed, when the histories could not be listed.
    pub fn listing_step(&self) -> &'static str {
        match self.fault {
            HistoryFault::TooDeep(_) => "walkFiles.depthLimit",
            HistoryFault::TooManyFiles(_) => "walkFiles.completenessLimit",
            HistoryFault::Archive(_)
            | HistoryFault::Cancelled
            | HistoryFault::Changed
            | HistoryFault::Database(_)
            | HistoryFault::Io(_)
            | HistoryFault::NotADirectory
            | HistoryFault::NotAFile
            | HistoryFault::NotUtf8
            | HistoryFault::TextOrder(_)
            | HistoryFault::TooLarge(_) => "readDir",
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
///
/// A program can give a file back the size and the date that it had. It cannot choose the moment of its last change, nor
/// the number of the file that takes the place of another one.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Stamp {
    pub(crate) size: u64,
    /// Nanoseconds since 1970, as the next one.
    pub(crate) modified: i64,
    pub(crate) changed: i64,
    pub(crate) inode: u64,
}

impl Stamp {
    /// Of a regular file. A link has none, whatever it leads to.
    pub(crate) fn of(path: &Path) -> Option<Self> {
        let metadata = path.symlink_metadata().ok()?;
        metadata.is_file().then(|| Self {
            size: metadata.size(),
            modified: modified(&metadata),
            changed: nanoseconds(metadata.ctime(), metadata.ctime_nsec()),
            inode: metadata.ino(),
        })
    }
}

fn modified(metadata: &Metadata) -> i64 {
    nanoseconds(metadata.mtime(), metadata.mtime_nsec())
}

/// As the reference compares the dates of files. Two that are less than some hundred nanoseconds apart are one.
#[allow(clippy::cast_precision_loss, reason = "it is rounded there too")]
pub(crate) fn modified_ms(metadata: &Metadata) -> f64 {
    metadata.mtime() as f64 * 1000.0 + metadata.mtime_nsec() as f64 / 1e6
}

/// Whatever comes after 2262 is one moment.
const fn nanoseconds(seconds: i64, rest: i64) -> i64 {
    seconds.saturating_mul(1_000_000_000).saturating_add(rest)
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
        let (Some(directory), Some(name)) = (path.parent(), path.file_name()) else {
            return Err(HistoryFault::NotAFile);
        };
        // Neither the file nor its directory may be a link, at the very moment that they are opened.
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let directory =
            rustix::fs::open(directory, flags | OFlags::DIRECTORY, Mode::empty()).map_err(io::Error::from)?;
        let file = File::from(rustix::fs::openat(&directory, name, flags, Mode::empty()).map_err(io::Error::from)?);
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
    /// The files that it goes over before it gives up. Only those that are wanted count, for a harness may keep many others
    /// beside them.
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
    cancellation: &CancellationToken,
    is_wanted: impl Fn(&str) -> bool,
) -> Result<NewestFiles, HistoryError> {
    if !root.exists() {
        return Ok(NewestFiles::default());
    }
    let mut newest = Newest {
        most: limits.files,
        order: TextOrder::new().map_err(|error| HistoryFault::from(error).at(root))?,
        found: Vec::new(),
        omitted: Vec::new(),
    };
    let mut visited = 0;
    let mut directories = vec![(0, root.to_path_buf())];
    while let Some((depth, directory)) = directories.pop() {
        go_on(cancellation).map_err(|fault| fault.at(&directory))?;
        if depth > limits.depth {
            return Err(HistoryFault::TooDeep(limits.depth).at(&directory));
        }
        let entries = match entries_of(&directory) {
            Ok(entries) => entries,
            Err(HistoryFault::Io(error)) if error.kind() == io::ErrorKind::NotFound && depth > 0 => continue,
            Err(fault) => return Err(fault.at(&directory)),
        };
        for entry in entries {
            go_on(cancellation).map_err(|fault| fault.at(&directory))?;
            let Some((name, metadata)) = entry
                .map_or_else(unless_gone, |entry| named(&entry))
                .map_err(|fault| fault.at(&directory))?
            else {
                continue;
            };
            if metadata.is_dir() {
                directories.push((depth + 1, directory.join(name)));
            } else if metadata.is_file() && is_wanted(&name) {
                visited += 1;
                if visited > limits.visited_files {
                    return Err(HistoryFault::TooManyFiles(limits.visited_files).at(root));
                }
                newest.add(modified_ms(&metadata), directory.join(name));
            }
        }
    }
    Ok(newest.finish())
}

/// The files that were changed last, of the ones that were found until now.
struct Newest {
    most: usize,
    order: TextOrder,
    found: Vec<(f64, PathBuf)>,
    omitted: Vec<String>,
}

impl Newest {
    fn add(&mut self, modified: f64, path: PathBuf) {
        self.found.push((modified, path));
        if self.found.len() >= self.most.saturating_mul(2).max(1) {
            self.leave_out();
        }
    }

    fn leave_out(&mut self) {
        let order = &self.order;
        self.found.sort_by(|(left, left_path), (right, right_path)| {
            let by_path = || order.compare(&left_path.to_string_lossy(), &right_path.to_string_lossy());
            right
                .total_cmp(left)
                .then_with(by_path)
                .then_with(|| left_path.cmp(right_path))
        });
        let names = self.found.drain(self.most.min(self.found.len())..);
        self.omitted
            .extend(names.filter_map(|(_, path)| Some(path.file_name()?.to_str()?.to_owned())));
    }

    fn finish(mut self) -> NewestFiles {
        self.leave_out();
        NewestFiles {
            paths: self.found.into_iter().map(|(_, path)| path).collect(),
            omitted: self.omitted,
        }
    }
}

/// What a directory holds, which is no link itself. What disappears while this looks is left out, and so is a name that is
/// no UTF-8.
pub(crate) fn list(directory: &Path) -> Result<Vec<(String, Metadata)>, HistoryFault> {
    let entries = entries_of(directory)?;
    let known = |entry: io::Result<DirEntry>| entry.map_or_else(unless_gone, |entry| named(&entry)).transpose();
    entries.filter_map(known).collect()
}

fn entries_of(directory: &Path) -> Result<ReadDir, HistoryFault> {
    if !directory.symlink_metadata()?.is_dir() {
        return Err(HistoryFault::NotADirectory);
    }
    Ok(directory.read_dir()?)
}

fn named(entry: &DirEntry) -> Result<Option<(String, Metadata)>, HistoryFault> {
    let Ok(name) = entry.file_name().into_string() else {
        return Ok(None);
    };
    entry
        .metadata()
        .map_or_else(unless_gone, |metadata| Ok(Some((name, metadata))))
}

fn unless_gone<Found>(error: io::Error) -> Result<Option<Found>, HistoryFault> {
    if error.kind() == io::ErrorKind::NotFound {
        return Ok(None);
    }
    Err(error.into())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::cell::Cell;
    use std::fs::{self, OpenOptions};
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

    fn newest(root: &Path, limits: WalkLimits) -> Result<NewestFiles, HistoryError> {
        newest_files(root, limits, &CancellationToken::new(), is_history)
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
        let found = newest(root.path(), limits).unwrap();
        let mut names: Vec<_> = found.paths.iter().map(|path| path.file_name().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["16.jsonl", "17.jsonl", "18.jsonl", "19.jsonl"]);
        assert_eq!(found.omitted.len(), 16);
    }

    #[test]
    fn files_of_almost_one_moment_are_told_apart_by_their_names() {
        let root = TempDir::new().unwrap();
        let limits = WalkLimits { files: 1, ..LIMITS };
        for (later, kept) in [(1, "a.jsonl"), (1000, "z.jsonl")] {
            for (name, rest) in [("a.jsonl", 0), ("z.jsonl", later)] {
                write(root.path(), name, 0);
                let file = OpenOptions::new().write(true).open(root.path().join(name)).unwrap();
                file.set_modified(UNIX_EPOCH + Duration::new(1_790_000_000, rest))
                    .unwrap();
            }
            let found = newest(root.path(), limits).unwrap();
            assert_eq!(found.paths, [root.path().join(kept)], "{later} ns");
        }
    }

    #[test]
    fn a_search_has_an_end() {
        let root = TempDir::new().unwrap();
        for name in [
            "a/b/1.jsonl",
            "a/b/2.jsonl",
            "a/b/no history",
            "a/no history",
            "no history",
        ] {
            write(root.path(), name, 1);
        }
        let error = |limits| newest(root.path(), limits).unwrap_err();
        // What is no history may be there in any number.
        let enough = WalkLimits {
            visited_files: 2,
            ..LIMITS
        };
        assert!(newest(root.path(), enough).is_ok());
        let shallow = error(WalkLimits { depth: 1, ..LIMITS });
        assert!(matches!(shallow.fault, HistoryFault::TooDeep(1)));
        assert_eq!(shallow.listing_step(), "walkFiles.depthLimit");
        let few = error(WalkLimits {
            visited_files: 1,
            ..LIMITS
        });
        assert!(matches!(few.fault, HistoryFault::TooManyFiles(1)));
        assert_eq!(few.listing_step(), "walkFiles.completenessLimit");
    }

    #[test]
    fn a_search_that_is_cancelled_opens_nothing_more() {
        // At its first history, with another one left, or at its last, with a directory left that holds nothing.
        let root = TempDir::new().unwrap();
        write(root.path(), "1.jsonl", 1);
        fs::create_dir(root.path().join("nothing")).unwrap();
        write(root.path(), "2.jsonl", 1);
        for last in [1, 2] {
            let cancellation = CancellationToken::new();
            let seen = Cell::new(0);
            let cancel = |name: &str| {
                seen.set(seen.get() + 1);
                if seen.get() == last {
                    cancellation.cancel();
                }
                is_history(name)
            };
            let failure = newest_files(root.path(), LIMITS, &cancellation, cancel).unwrap_err();
            assert!(failure.is_cancelled(), "{last}");
            assert_eq!(seen.get(), last);
        }
    }

    #[test]
    fn no_link_is_followed() {
        let root = TempDir::new().unwrap();
        write(root.path(), "real/1.jsonl", 1);
        let linked = root.path().join("linked");
        symlink(root.path().join("real"), &linked).unwrap();
        symlink(root.path().join("real/1.jsonl"), root.path().join("2.jsonl")).unwrap();
        let found = newest(root.path(), LIMITS).unwrap();
        assert_eq!(found.paths, [root.path().join("real/1.jsonl")]);
        let failure = newest(&linked, LIMITS).unwrap_err();
        assert!(matches!(failure.fault, HistoryFault::NotADirectory));
        assert!(matches!(
            OpenFile::open(&root.path().join("2.jsonl"), 100).err(),
            Some(HistoryFault::NotAFile)
        ));
        assert!(newest(&root.path().join("nowhere"), LIMITS).unwrap().paths.is_empty());
    }
}
