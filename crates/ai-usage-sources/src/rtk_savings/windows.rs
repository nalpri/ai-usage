//! Which Session a command belongs to: of those that ran in its directory at its time, the shortest one.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai_usage_domain::instant::Instant;

/// A Session is known from its first record to its last one. Commands come a little before and after those.
const PADDING_MS: i64 = 2 * 60_000;

/// Where and when a Session ran.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Window {
    directory: String,
    /// Milliseconds since 1970, as the next one, and both belong to the window.
    start: i64,
    end: i64,
}

impl Window {
    /// `None` when it is not known where the Session ran, or when. One without an end is as short as they get.
    pub fn of(directory: &str, start: Option<Instant>, end: Option<Instant>) -> Option<Self> {
        let start = start?.ms();
        let end = end.map_or(start, Instant::ms);
        (!directory.is_empty()).then(|| Self {
            directory: normalized(directory),
            start: start.min(end) - PADDING_MS,
            end: start.max(end) + PADDING_MS,
        })
    }
}

/// The windows, each with the place it was given in. That place decides between two that are as short.
pub(super) struct Windows<'a> {
    by_directory: BTreeMap<&'a str, Vec<(usize, &'a Window)>>,
    /// Those that a command of each directory may belong to, by their place below.
    seen: HashMap<String, usize>,
    timelines: Vec<Timeline>,
    /// Many directories lie in the same ones, and share a timeline.
    of_directories: HashMap<Vec<&'a str>, usize>,
}

impl<'a> Windows<'a> {
    pub(super) fn new(windows: &'a [Option<Window>]) -> Self {
        let mut by_directory: BTreeMap<&str, Vec<_>> = BTreeMap::new();
        for (place, window) in windows.iter().enumerate() {
            if let Some(window) = window {
                by_directory.entry(&window.directory).or_default().push((place, window));
            }
        }
        Self {
            by_directory,
            seen: HashMap::new(),
            timelines: Vec::new(),
            of_directories: HashMap::new(),
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.by_directory.is_empty()
    }

    /// The place of the shortest window with a directory that is this one, or holds it, or lies in it.
    pub(super) fn narrowest(&mut self, directory: &str, time: i64) -> Option<usize> {
        let timeline = match self.seen.get(directory) {
            Some(timeline) => *timeline,
            None => {
                let timeline = self.timeline_of(directory);
                self.seen.insert(directory.to_owned(), timeline);
                timeline
            }
        };
        self.timelines.get(timeline)?.at(time)
    }

    fn timeline_of(&mut self, directory: &str) -> usize {
        let related: Vec<&str> = if directory.is_empty() {
            Vec::new()
        } else {
            let directory = normalized(directory);
            let directories = self.by_directory.keys().copied();
            directories.filter(|other| is_related(&directory, other)).collect()
        };
        if let Some(timeline) = self.of_directories.get(&related) {
            return *timeline;
        }
        let windows = related.iter().filter_map(|directory| self.by_directory.get(directory));
        self.timelines.push(Timeline::of(windows.flatten().copied()));
        let timeline = self.timelines.len() - 1;
        self.of_directories.insert(related, timeline);
        timeline
    }
}

/// The shortest window at each moment: whenever that changes, the moment and the place of the new one.
struct Timeline(Vec<(i64, Option<usize>)>);

impl Timeline {
    fn of<'a>(windows: impl Iterator<Item = (usize, &'a Window)>) -> Self {
        let mut changes: Vec<(i64, bool, (i64, usize))> = Vec::new();
        for (place, window) in windows {
            let rank = (window.end - window.start, place);
            changes.push((window.start, true, rank));
            changes.push((window.end + 1, false, rank));
        }
        changes.sort_unstable();
        let mut open: BTreeSet<(i64, usize)> = BTreeSet::new();
        let mut shortest: Vec<(i64, Option<usize>)> = Vec::new();
        for (at, opens, rank) in changes {
            if opens {
                open.insert(rank);
            } else {
                open.remove(&rank);
            }
            let place = open.first().map(|(_, place)| *place);
            match shortest.last_mut() {
                Some(last) if last.0 == at => last.1 = place,
                Some(last) if last.1 == place => {}
                _ => shortest.push((at, place)),
            }
        }
        Self(shortest)
    }

    fn at(&self, time: i64) -> Option<usize> {
        let after = self.0.partition_point(|(from, _)| *from <= time);
        self.0.get(after.checked_sub(1)?)?.1
    }
}

fn is_related(left: &str, right: &str) -> bool {
    left == right || is_below(left, right) || is_below(right, left)
}

/// A directory that is written with a slash at its end holds nothing, as in the TypeScript application.
fn is_below(directory: &str, other: &str) -> bool {
    let rest = directory.strip_prefix(other);
    rest.is_some_and(|rest| rest.starts_with('/'))
}

/// The path as `path.normalize` of Node.js writes it: without empty parts and dots, but with its slash at the end.
fn normalized(path: &str) -> String {
    let is_absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => drop(parts.pop()),
            ".." if is_absolute => {}
            _ => parts.push(part),
        }
    }
    if parts.is_empty() {
        let is_directory = path.ends_with('/');
        let nowhere = if is_directory { "./" } else { "." };
        return if is_absolute { "/" } else { nowhere }.to_owned();
    }
    let first = if is_absolute { "/" } else { "" };
    let last = if path.ends_with('/') { "/" } else { "" };
    format!("{first}{}{last}", parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_is_written_as_node_writes_it() {
        for (path, expected) in [
            ("/work/alpha", "/work/alpha"),
            ("/work//alpha/./src/", "/work/alpha/src/"),
            ("/work/alpha/../beta", "/work/beta"),
            ("/work/..", "/"),
            ("/../../work", "/work"),
            ("//", "/"),
            ("work/..", "."),
            ("work/../", "./"),
            ("../../work/..", "../.."),
            ("./work", "work"),
            ("...", "..."),
        ] {
            assert_eq!(normalized(path), expected, "{path}");
        }
    }
}
