//! Which Session a command belongs to: of those that ran in its directory at its time, the shortest one.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Bound;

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

/// How long a window is, and the place it was given in, which decides between two that are as long.
type Rank = (i64, usize);

/// The windows, by the place each was given in.
///
/// A window stands in the timeline of its own directory, and in one for each directory above it in which RTK ran. So what
/// is kept grows with the Sessions, and not with the directories in which there were commands.
pub(super) struct Windows<'a> {
    by_directory: BTreeMap<&'a str, Vec<(usize, &'a Window)>>,
    timelines: Vec<Timeline>,
    /// The timeline of the windows with exactly this directory, once a command below it asked.
    of_one: HashMap<&'a str, usize>,
    /// The timeline of a directory and all that lies in it.
    of_all_in: HashMap<String, Option<usize>>,
    /// The timelines that have the windows a command of each directory may belong to.
    seen: HashMap<String, Vec<usize>>,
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
            timelines: Vec::new(),
            of_one: HashMap::new(),
            of_all_in: HashMap::new(),
            seen: HashMap::new(),
        }
    }

    /// The place of the shortest window with a directory that is this one, or holds it, or lies in it.
    pub(super) fn narrowest(&mut self, directory: &str, time: i64) -> Option<usize> {
        if !self.seen.contains_key(directory) {
            let timelines = self.timelines_of(directory);
            self.seen.insert(directory.to_owned(), timelines);
        }
        let timelines = self.seen.get(directory)?.iter();
        let shortest = timelines.filter_map(|timeline| self.timelines.get(*timeline)?.at(time));
        shortest.min().map(|(_, place)| place)
    }

    fn timelines_of(&mut self, directory: &str) -> Vec<usize> {
        if directory.is_empty() {
            return Vec::new();
        }
        let directory = normalized(directory);
        // A directory that is written with a slash at its end holds nothing, as in the TypeScript application.
        let above = directory
            .match_indices('/')
            .map(|(slash, _)| directory.split_at(slash).0);
        let mut timelines: Vec<usize> = above.filter_map(|above| self.timeline_of_one(above)).collect();
        timelines.extend(self.timeline_of_all_in(directory));
        timelines
    }

    fn timeline_of_one(&mut self, directory: &str) -> Option<usize> {
        let (directory, windows) = self.by_directory.get_key_value(directory)?;
        let timelines = &mut self.timelines;
        let timeline = self.of_one.entry(directory);
        Some(*timeline.or_insert_with(|| {
            timelines.push(Timeline::of(windows.iter().copied()));
            timelines.len() - 1
        }))
    }

    fn timeline_of_all_in(&mut self, directory: String) -> Option<usize> {
        if let Some(timeline) = self.of_all_in.get(&directory) {
            return *timeline;
        }
        let below = format!("{directory}/");
        let from_below = (Bound::Included(below.as_str()), Bound::Unbounded);
        let in_it = self.by_directory.range::<str, _>(from_below);
        let in_it = in_it.take_while(|(other, _)| other.starts_with(&below));
        let of_it = self.by_directory.get(directory.as_str()).into_iter();
        let mut windows = of_it
            .chain(in_it.map(|(_, windows)| windows))
            .flatten()
            .copied()
            .peekable();
        let timeline = windows.peek().is_some().then(|| {
            self.timelines.push(Timeline::of(windows));
            self.timelines.len() - 1
        });
        self.of_all_in.insert(directory, timeline);
        timeline
    }
}

/// The shortest window at each moment: whenever that changes, the moment and the new one.
struct Timeline(Vec<(i64, Option<Rank>)>);

impl Timeline {
    fn of<'a>(windows: impl Iterator<Item = (usize, &'a Window)>) -> Self {
        let mut changes: Vec<(i64, bool, Rank)> = Vec::new();
        for (place, window) in windows {
            let rank = (window.end - window.start, place);
            changes.push((window.start, true, rank));
            changes.push((window.end + 1, false, rank));
        }
        changes.sort_unstable();
        let mut open: BTreeSet<Rank> = BTreeSet::new();
        let mut shortest: Vec<(i64, Option<Rank>)> = Vec::new();
        for (at, opens, rank) in changes {
            if opens {
                open.insert(rank);
            } else {
                open.remove(&rank);
            }
            let first = open.first().copied();
            match shortest.last_mut() {
                Some(last) if last.0 == at => last.1 = first,
                Some(last) if last.1 == first => {}
                _ => shortest.push((at, first)),
            }
        }
        Self(shortest)
    }

    fn at(&self, time: i64) -> Option<Rank> {
        let after = self.0.partition_point(|(from, _)| *from <= time);
        self.0.get(after.checked_sub(1)?)?.1
    }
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

    /// Ten thousand directories below one with ten thousand Sessions would keep them ten thousand times otherwise.
    #[test]
    fn what_is_kept_grows_with_the_sessions_alone() {
        let at = |minute: i64| Instant::from_ms(minute * 60_000);
        let above = (0..200).map(|number| Window::of("/work", at(number * 10), at(number * 10 + 5)));
        let below =
            (0..200).map(|number| Window::of(&format!("/work/{number}"), at(number * 10 + 1), at(number * 10 + 2)));
        let sessions: Vec<_> = above.chain(below).collect();
        let mut windows = Windows::new(&sessions);
        for number in 0..200 {
            let directory = format!("/work/{number}/src");
            let minute = i64::try_from(number).unwrap() * 10;
            assert_eq!(windows.narrowest(&directory, minute * 60_000), Some(200 + number));
            assert_eq!(windows.narrowest(&directory, (minute + 7) * 60_000), Some(number));
            assert_eq!(
                windows.narrowest(&directory, (minute + 8) * 60_000),
                (number < 199).then_some(number + 1)
            );
        }
        let kept: usize = windows.timelines.iter().map(|timeline| timeline.0.len()).sum();
        assert!(kept <= 4 * sessions.len(), "{kept}");
    }
}
