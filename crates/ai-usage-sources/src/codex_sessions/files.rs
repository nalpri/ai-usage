//! Which files hold the Sessions. Codex writes a history as `rollout-….jsonl`, compresses it later to the same name with
//! `.zst`, and moves it to another directory when the person archives the Session. It does all this while others read.

use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use ai_usage_domain::text::utf16_order;
use tokio_util::sync::CancellationToken;

use super::{Budget, CodexPlaces};
use crate::input::{HistoryError, NewestFiles, WalkLimits, newest_files};

const PLAIN: &str = ".jsonl";
const ARCHIVE: &str = ".zst";

pub(super) struct ListedFiles {
    /// One file for each history, in the order of their paths.
    pub(super) paths: Vec<PathBuf>,
    /// The names of the files that were too many.
    pub(super) omitted: Vec<String>,
    /// Why the archived ones are not among them.
    pub(super) archive_failure: Option<HistoryError>,
}

impl ListedFiles {
    /// Whether there may be a history that is neither among the paths nor among what could not be read.
    pub(super) const fn is_incomplete(&self) -> bool {
        self.archive_failure.is_some() || !self.omitted.is_empty()
    }
}

/// Fails when the active histories cannot be listed, or when it is cancelled. Without the archived ones, only they are
/// missing.
pub(super) fn list(
    places: &CodexPlaces,
    budget: &Budget,
    cancellation: &CancellationToken,
) -> Result<ListedFiles, HistoryError> {
    let active = newest(&places.sessions, budget, cancellation)?;
    let (archived, archive_failure) = match newest(&places.archived_sessions, budget, cancellation) {
        Ok(archived) => (archived, None),
        Err(failure) if failure.is_cancelled() => return Err(failure),
        Err(failure) => (NewestFiles::default(), Some(failure)),
    };
    Ok(ListedFiles {
        paths: one_of_each(active.paths.into_iter().chain(archived.paths), &places.sessions),
        omitted: active.omitted.into_iter().chain(archived.omitted).collect(),
        archive_failure,
    })
}

/// One file for each active history, in the order of their paths, and how many histories have none among them.
///
/// Of a history with a file too many, no other one stands in for the file that counts.
pub(super) fn list_active(
    sessions: &Path,
    budget: &Budget,
    cancellation: &CancellationToken,
) -> Result<(Vec<PathBuf>, usize), HistoryError> {
    let NewestFiles { mut paths, omitted } = newest(sessions, budget, cancellation)?;
    let omitted_as = |suffix: &str| -> HashSet<&str> {
        let stems = omitted.iter().filter_map(|name| name.strip_suffix(suffix));
        stems.collect()
    };
    let (plain, archives) = (omitted_as(PLAIN), omitted_as(&format!("{PLAIN}{ARCHIVE}")));
    paths.retain(|path| {
        let stem = stem_of_path(path);
        !plain.contains(stem) && !(is_archive(path) && archives.contains(stem))
    });
    let listed = one_of_each(paths.into_iter(), sessions);
    let known: HashSet<&str> = listed.iter().map(|path| stem_of_path(path)).collect();
    let missing = plain.union(&archives).filter(|stem| !known.contains(*stem)).count();
    Ok((listed, missing))
}

fn newest(root: &Path, budget: &Budget, cancellation: &CancellationToken) -> Result<NewestFiles, HistoryError> {
    let limits = WalkLimits {
        depth: budget.depth,
        files: budget.files,
        visited_files: budget.visited_files,
    };
    newest_files(root, limits, cancellation, |name| stem_of(name).is_some())
}

/// A plain file is the one that Codex writes to, and the archive beside it may be half written. An active file is newer
/// than an archived one.
fn one_of_each(paths: impl Iterator<Item = PathBuf>, active: &Path) -> Vec<PathBuf> {
    let rank = |path: &Path| (is_archive(path), !path.starts_with(active));
    let mut kept: HashMap<String, PathBuf> = HashMap::new();
    for path in in_order(paths.collect()) {
        let Some(stem) = path.file_name().and_then(OsStr::to_str).and_then(stem_of) else {
            continue;
        };
        if kept.get(stem).is_none_or(|other| rank(&path) < rank(other)) {
            kept.insert(stem.to_owned(), path);
        }
    }
    in_order(kept.into_values().collect())
}

fn in_order(mut paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths.sort_by(|left, right| match (left.to_str(), right.to_str()) {
        (Some(left), Some(right)) => utf16_order(left, right),
        _ => left.cmp(right),
    });
    paths
}

pub(super) fn is_archive(path: &Path) -> bool {
    path.as_os_str().as_encoded_bytes().ends_with(ARCHIVE.as_bytes())
}

/// The name of a history, without what tells how it is written. `None` for the name of anything else.
pub(super) fn stem_of(name: &str) -> Option<&str> {
    name.strip_suffix(ARCHIVE).unwrap_or(name).strip_suffix(PLAIN)
}

pub(super) fn stem_of_path(path: &Path) -> &str {
    path.file_name()
        .and_then(OsStr::to_str)
        .and_then(stem_of)
        .unwrap_or_default()
}

/// The ids that the Session of a file may have. The name ends with the id, which holds dashes itself.
pub(super) fn session_ids_in(name: &str) -> impl Iterator<Item = &str> {
    let stem = stem_of(name).unwrap_or(name);
    let ends = stem.match_indices('-').filter_map(|(at, _)| stem.get(at + 1..));
    std::iter::once(stem).chain(ends)
}

/// Reads a file, or what Codex made of it since it was listed: compressed, archived, or both. The answer tells where it
/// was. `read` begins anew each time.
pub(super) fn read_where_it_went<Read>(
    listed: &Path,
    archived_sessions: &Path,
    mut read: impl FnMut(&Path) -> Result<Read, HistoryError>,
) -> Result<(PathBuf, Read), HistoryError> {
    let missing = match read(listed) {
        Ok(read) => return Ok((listed.to_path_buf(), read)),
        Err(error) if error.is_missing() => error,
        Err(error) => return Err(error),
    };
    for path in where_it_may_be(listed, archived_sessions) {
        match read(&path) {
            Ok(read) => return Ok((path, read)),
            Err(error) if error.is_missing() => {}
            Err(error) => return Err(error),
        }
    }
    Err(missing)
}

fn where_it_may_be(listed: &Path, archived_sessions: &Path) -> Vec<PathBuf> {
    let mut places = Vec::new();
    if !is_archive(listed) {
        let mut compressed = listed.as_os_str().to_owned();
        compressed.push(ARCHIVE);
        places.push(PathBuf::from(compressed));
    }
    if listed.parent() != Some(archived_sessions) {
        let plain = format!("{}{PLAIN}", stem_of_path(listed));
        places.push(archived_sessions.join(&plain));
        places.push(archived_sessions.join(plain + ARCHIVE));
    }
    places
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::io::Read as _;

    use tempfile::TempDir;

    use super::*;
    use crate::input::{HistoryFault, OpenFile};

    fn read(path: &Path) -> Result<String, HistoryError> {
        let read = || -> Result<String, HistoryFault> {
            let mut text = String::new();
            OpenFile::open(path, 1000)?.file.read_to_string(&mut text)?;
            Ok(text)
        };
        read().map_err(|fault| fault.at(path))
    }

    #[test]
    fn a_history_is_found_where_codex_moved_it() {
        let home = TempDir::new().unwrap();
        let archived = home.path().join("archived");
        fs::create_dir(&archived).unwrap();
        let listed = home.path().join("rollout-1.jsonl");
        assert!(read_where_it_went(&listed, &archived, read).unwrap_err().is_missing());
        // The last one first, so that each goes before the one that was there.
        for place in [
            "archived/rollout-1.jsonl.zst",
            "archived/rollout-1.jsonl",
            "rollout-1.jsonl.zst",
            "rollout-1.jsonl",
        ] {
            let path = home.path().join(place);
            fs::write(&path, place).unwrap();
            let found = read_where_it_went(&listed, &archived, read).unwrap();
            assert_eq!(found, (path, place.to_owned()));
        }
    }

    #[test]
    fn a_history_is_not_searched_behind_a_link() {
        let home = TempDir::new().unwrap();
        let elsewhere = home.path().join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        fs::write(elsewhere.join("rollout-1.jsonl"), "of somebody else").unwrap();
        let archived = home.path().join("archived");
        std::os::unix::fs::symlink(&elsewhere, &archived).unwrap();
        let failure = read_where_it_went(&home.path().join("rollout-1.jsonl"), &archived, read).unwrap_err();
        assert_eq!(failure.path, archived.join("rollout-1.jsonl"));
    }

    #[test]
    fn a_history_that_cannot_be_read_is_not_searched_elsewhere() {
        let home = TempDir::new().unwrap();
        let listed = home.path().join("rollout-1.jsonl");
        fs::create_dir(&listed).unwrap();
        fs::write(home.path().join("rollout-1.jsonl.zst"), "another").unwrap();
        let failure = read_where_it_went(&listed, home.path(), read).unwrap_err();
        assert_eq!(failure.path, listed);
        assert!(!failure.is_missing());
    }

    #[test]
    fn a_name_may_end_with_an_id_that_holds_dashes() {
        let ids: Vec<&str> = session_ids_in("rollout-2026-a1-b2.jsonl.zst").collect();
        assert_eq!(ids, ["rollout-2026-a1-b2", "2026-a1-b2", "a1-b2", "b2"]);
        assert_eq!(stem_of("a.jsonl.zst.jsonl"), Some("a.jsonl.zst"));
        assert_eq!(stem_of("a.zst"), None);
    }
}
