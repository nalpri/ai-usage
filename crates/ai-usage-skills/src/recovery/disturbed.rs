//! An edit while somebody else is at its files: a tool that cleans, copies or restores hidden files, an editor that saves,
//! another writer. On top of that the disk fails once, the process is killed, or one after the other.
//!
//! `tests/golden/disturb.js` wrote what the TypeScript application makes of the same. A whole text has the name wherever it
//! gets there, and the next reader is only blocked where that of TypeScript is.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use rustix::io::Errno;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{CLAIM, JOURNAL, Journal, MARKDOWN, Recovery, edit, recover};
use crate::digest::Digest;
use crate::directory::{Directory, moment};
use crate::library::Refusal;

const OLD: &str = "before";
const NEW: &str = "after";

/// What somebody does to a file.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Act {
    None,
    Delete,
    Copy,
    Directory,
    /// Another file takes the name.
    Text,
    /// They had it open.
    Typed,
    Empty,
    Cut,
    /// The first line of the journal comes back.
    Older,
    /// The journal of another operation, over the same text or over another one.
    Other,
    Elsewhere,
    /// The journal of this operation, with another new text.
    Reworded,
}

impl Act {
    /// The answer is what they wrote themselves.
    fn on(self, file: &Path) -> Option<String> {
        let text = fs::read_to_string(file).unwrap_or_default();
        let theirs = format!("theirs: {}", file.extension()?.to_str()?);
        let journal = |change: &[(&str, &str)]| {
            let mut journal: Value = serde_json::from_str(&text).unwrap();
            for (name, value) in change {
                journal[name] = json!(value);
            }
            journal["tempName"] = json!(format!(
                ".SKILL.md.ai-usage.{}.tmp",
                journal["operationId"].as_str().unwrap()
            ));
            format!("{journal}\n")
        };
        let [elsewhere, reworded] = ["elsewhere", "reworded"].map(|text| Digest::of(text.as_bytes()));
        let another = ("operationId", "00000000-0000-0000-0000-000000000002");
        let (written, is_theirs) = match self {
            Self::None => return None,
            Self::Delete => {
                fs::remove_file(file).unwrap();
                return None;
            }
            Self::Directory => {
                fs::remove_file(file).unwrap();
                fs::create_dir(file).unwrap();
                return None;
            }
            Self::Typed => {
                fs::write(file, &theirs).unwrap();
                return Some(theirs);
            }
            Self::Copy => (text, false),
            Self::Text => (theirs, true),
            Self::Empty => (String::new(), false),
            Self::Cut => (text.chars().take(200).collect(), true),
            Self::Older => (journal(&[("phase", "prepared")]), false),
            Self::Other => (journal(&[another]), true),
            Self::Elsewhere => (journal(&[another, ("baseSha256", elsewhere.as_str())]), true),
            Self::Reworded => (journal(&[("newSha256", reworded.as_str())]), true),
        };
        let other = file.with_file_name("other");
        fs::write(&other, &written).unwrap();
        fs::rename(other, file).unwrap();
        is_theirs.then_some(written)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Moment {
    /// Right after the file was claimed.
    Claimed,
    /// Right after the new text was written.
    Written,
    /// Right after the new text got the name.
    Linked,
    /// Before any one of its looks and of its changes.
    Any,
}

#[derive(Clone, Copy, Debug, Deserialize)]
struct Disturbance {
    moment: Moment,
    journal: Act,
    claim: Act,
    temporary: Act,
    markdown: Act,
}

/// A line of `tests/golden/disturbances.json`.
#[derive(Debug, Deserialize)]
struct Line {
    #[serde(flatten)]
    disturbance: Disturbance,
    end: Option<End>,
    killed: Option<Always>,
    refused: Option<Always>,
    misread: Option<Always>,
    always: Option<Always>,
}

/// How an edit ends when nothing else goes wrong.
#[derive(Debug, Deserialize, Eq, PartialEq)]
struct End {
    answer: Answer,
    text: Option<String>,
    is_ready: bool,
    /// The text once somebody has read again.
    after: Option<String>,
}

impl End {
    /// Whether it lacks what TypeScript gets there. A text that has the name by then need not wait for the next reader.
    fn is_less_than(&self, other: &Self) -> bool {
        let always = Always {
            has_name: other.after.is_some(),
            is_ready: other.is_ready,
        };
        always.is_missed(self) || (other.text.is_some() && other.is_ready && self.text.is_none())
    }
}

/// Whether a text always has the name in the end, and whether nothing ever blocks the next reader.
#[derive(Clone, Copy, Debug, Deserialize)]
struct Always {
    has_name: bool,
    is_ready: bool,
}

impl Always {
    fn is_missed(self, end: &End) -> bool {
        (self.has_name && end.after.is_none()) || (self.is_ready && !end.is_ready)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Answer {
    Saved,
    Conflict,
    NotFound,
    TooLarge,
    Failed,
}

/// What the edit meets once it is disturbed.
#[derive(Clone, Copy, Debug)]
enum Fault {
    None,
    /// No change takes effect any more from this one on.
    Killed(usize),
    /// This change fails. With a second number, no change takes effect any more after so many later ones.
    Refused(usize, Option<usize>),
    /// The same for this read.
    Misread(usize, Option<usize>),
}

type AtStep = fn(usize) -> Fault;
type AtTwoSteps = fn(usize, Option<usize>) -> Fault;

const EACH_FAULT: [AtStep; 3] = [
    Fault::Killed,
    |at| Fault::Refused(at, None),
    |at| Fault::Misread(at, None),
];
/// With hard links and without.
const EACH_FAILURE: [(AtTwoSteps, bool); 4] = [
    (Fault::Refused, true),
    (Fault::Refused, false),
    (Fault::Misread, true),
    (Fault::Misread, false),
];

pub(super) struct Place {
    _home: tempfile::TempDir,
    path: PathBuf,
    directory: Directory,
}

impl Place {
    fn new() -> Self {
        Self::of(&json!([{"path": MARKDOWN, "text": OLD}]))
    }

    /// The files that [`state`](Self::state) tells of.
    pub(super) fn of(state: &Value) -> Self {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().canonicalize().unwrap();
        for entry in state.as_array().unwrap() {
            let file = path.join(entry["path"].as_str().unwrap());
            if let Some(text) = entry["text"].as_str() {
                fs::write(file, text).unwrap();
            } else if let Some(same) = entry["same"].as_str() {
                fs::hard_link(path.join(same), file).unwrap();
            } else {
                fs::create_dir(file).unwrap();
            }
        }
        let directory = Directory::at(path.to_str().unwrap()).unwrap();
        Self {
            _home: home,
            path,
            directory,
        }
    }

    /// Whether the next reader is not blocked.
    pub(super) fn is_ready(&self) -> bool {
        matches!(
            moment::quickly(|| recover(&self.directory, &Directory::sync)),
            Ok(Recovery::Ready)
        )
    }

    fn text(&self) -> Option<String> {
        fs::read_to_string(self.path.join(MARKDOWN)).ok()
    }

    /// Every name that means something to a reader, with what it holds or with the other name that the file has.
    pub(super) fn state(&self) -> Value {
        let mut all: Vec<_> = files(&self.path).collect();
        all.sort();
        let mut entries = Vec::new();
        let mut seen = Vec::new();
        for file in all {
            let name = file.file_name().unwrap().to_str().unwrap().to_owned();
            if [".pending", ".kept"].iter().any(|end| name.ends_with(end)) {
                continue;
            }
            let number = file.symlink_metadata().unwrap().ino();
            entries.push(
                if let Some((_, first)) = seen.iter().find(|(other, _)| *other == number) {
                    json!({"path": name, "same": first})
                } else if file.is_dir() {
                    json!({"path": name})
                } else {
                    json!({"path": name, "text": fs::read_to_string(&file).unwrap()})
                },
            );
            seen.push((number, name));
        }
        Value::Array(entries)
    }
}

fn is_temporary(name: &str) -> bool {
    name.starts_with(".SKILL.md.ai-usage.") && name.ends_with(".tmp")
}

fn files(path: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(path).unwrap().map(|entry| entry.unwrap().path())
}

fn temporary_in(path: &Path) -> Option<PathBuf> {
    files(path).find(|file| is_temporary(file.file_name().unwrap().to_str().unwrap()))
}

fn holds(path: &Path, text: &str) -> bool {
    files(path).any(|file| fs::read_to_string(file).is_ok_and(|there| there == text))
}

/// As long as nothing has the name, all that could still get it stays, and the journal that tells of it.
fn is_right_to_go(path: &Path, name: &str) -> bool {
    let is_there = |name: &str| path.join(name).symlink_metadata().is_ok();
    let could_get_it = name == CLAIM || is_temporary(name);
    let tells_of_it = name == JOURNAL && (is_there(CLAIM) || temporary_in(path).is_some());
    is_there(MARKDOWN) || !(could_get_it || tells_of_it)
}

impl Disturbance {
    fn count(&self) -> usize {
        let acts = [self.journal, self.claim, self.temporary, self.markdown];
        acts.into_iter().filter(|act| *act != Act::None).count()
    }

    fn is_now(&self, call: &str, name: &str) -> bool {
        match self.moment {
            Moment::Claimed => call == "renamed" && name == CLAIM,
            Moment::Written => call == "renamed" && is_temporary(name),
            Moment::Linked => call == "linked" && name == MARKDOWN,
            Moment::Any => false,
        }
    }

    /// The answer is all that somebody wrote.
    fn happens(&self, path: &Path) -> Vec<String> {
        let acts = [
            (self.journal, Some(path.join(JOURNAL))),
            (self.claim, Some(path.join(CLAIM))),
            (self.temporary, temporary_in(path)),
        ];
        let mut written: Vec<_> = acts
            .into_iter()
            .filter_map(|(act, file)| act.on(&file.filter(|file| file.is_file())?))
            .collect();
        let markdown = path.join(MARKDOWN);
        if self.markdown != Act::Delete || markdown.is_file() {
            written.extend(self.markdown.on(&markdown));
        }
        // Once the new text has the name, the document and the temporary file are one, and only the last word stays.
        written.retain(|text| holds(path, text));
        written
    }

    /// One edit. The answer is none when the fault, or the disturbance itself, never came. `start` is the look or the change
    /// before which it comes when it has no moment of its own.
    fn meets(&self, fault: Fault, start: usize, has_links: bool) -> Option<Edited> {
        let place = Place::new();
        let written = Rc::new(Cell::new(None));
        let [has_failed, was_killed] = [false, false].map(|is_so| Rc::new(Cell::new(is_so)));
        let disturb = {
            let (disturbance, path, written) = (*self, place.path.clone(), Rc::clone(&written));
            move || written.set(Some(disturbance.happens(&path)))
        };
        // Whoever comes between two looks of one check cannot stop the change that it allows.
        let is_too_late = Rc::new(Cell::new(false));
        let step = {
            let (is_any, disturb, is_too_late) = (self.moment == Moment::Any, disturb.clone(), Rc::clone(&is_too_late));
            let steps = Rc::new(Cell::new(0));
            move |is_change: bool| {
                if is_change {
                    is_too_late.set(false);
                }
                if steps.replace(steps.get() + 1) == start && is_any {
                    disturb();
                    is_too_late.set(!is_change);
                }
            }
        };
        let is_disturbed = {
            let written = Rc::clone(&written);
            move || {
                let texts = written.take();
                let is_disturbed = texts.is_some();
                written.set(texts);
                is_disturbed
            }
        };
        let at_call = {
            let (disturbance, path, failed) = (*self, place.path.clone(), Rc::clone(&has_failed));
            let (step, is_disturbed) = (step.clone(), is_disturbed.clone());
            let mut reads = 0;
            move |call: &str, name: &str| {
                let is_look = matches!(call, "read" | "look up" | "list");
                if is_look {
                    step(false);
                }
                assert!(
                    call != "remove" || is_too_late.get() || is_right_to_go(&path, name),
                    "{name} goes: {disturbance:?}, {fault:?}, {start}"
                );
                if call == "link" && !has_links {
                    return Err(Errno::PERM);
                }
                if !is_disturbed() {
                    if disturbance.is_now(call, name) {
                        disturb();
                    }
                } else if is_look {
                    reads += 1;
                    if matches!(fault, Fault::Misread(at, _) if at + 1 == reads) {
                        failed.set(true);
                        return Err(Errno::IO);
                    }
                }
                Ok(())
            }
        };
        let before_change = {
            let (failed, killed) = (Rc::clone(&has_failed), Rc::clone(&was_killed));
            let [mut changes, mut later] = [0, 0];
            move |_| {
                step(true);
                if !is_disturbed() {
                    return Ok(());
                }
                changes += 1;
                later += usize::from(failed.get());
                killed.set(match fault {
                    Fault::None => false,
                    Fault::Killed(at) => at < changes,
                    Fault::Refused(_, most) | Fault::Misread(_, most) => most.is_some_and(|most| most < later),
                });
                if killed.get() || matches!(fault, Fault::Refused(at, _) if at + 1 == changes) {
                    failed.set(true);
                    return Err(io::Error::other("the disk failed"));
                }
                Ok(())
            }
        };
        let work = || {
            edit(
                &place.directory,
                uuid::Uuid::from_u128(1),
                &Digest::of(OLD.as_bytes()),
                NEW.as_bytes(),
            )
        };
        let result = moment::quickly(|| moment::before_each(before_change, || moment::intercept(at_call, work)));
        let written = written.take()?;
        let has_come = match fault {
            Fault::None => true,
            Fault::Refused(_, None) | Fault::Misread(_, None) => has_failed.get(),
            Fault::Killed(_) | Fault::Refused(..) | Fault::Misread(..) => was_killed.get(),
        };
        has_come.then(|| {
            let answer = match result {
                Ok(None) => Answer::Saved,
                Ok(Some(Refusal::Conflict)) => Answer::Conflict,
                Ok(Some(Refusal::NotFound)) => Answer::NotFound,
                Ok(Some(Refusal::TooLarge)) => Answer::TooLarge,
                Err(_) => Answer::Failed,
            };
            let state = place.state();
            let text = place.text();
            let is_there = |text: &String| assert!(holds(&place.path, text), "{text:?} is gone: {self:?}, {fault:?}");
            // A reader ends what a whole journal tells of, whoever wrote it. So does an edit that has no links.
            let is_for_no_reader = |text: &&String| Journal::parse(text).is_none();
            let texts = written.iter().filter(|text| has_links || is_for_no_reader(text));
            texts.for_each(is_there);
            let path = place.path.clone();
            let at_call = move |call: &str, name: &str| {
                assert!(call != "remove" || is_right_to_go(&path, name), "{name} goes");
                if call == "link" && !has_links {
                    return Err(Errno::PERM);
                }
                Ok(())
            };
            let is_ready = moment::intercept(at_call, || place.is_ready());
            written.iter().filter(is_for_no_reader).for_each(is_there);
            let edited = Edited {
                end: End {
                    answer,
                    text,
                    is_ready,
                    after: place.text(),
                },
                state,
            };
            edited.is_true(self, fault);
            edited
        })
    }

    /// The edit with this fault, at each step that there is.
    fn at_each_step(&self, fault: AtStep, has_links: bool) -> impl Iterator<Item = (Fault, Edited)> {
        (0..).map(fault).map_while(move |fault| {
            let edited = self.meets(fault, 0, has_links)?;
            Some((fault, edited))
        })
    }

    /// The edit with this failure at each step that there is, and then killed at each one after it.
    fn at_each_later_step(&self, fault: AtTwoSteps, has_links: bool) -> impl Iterator<Item = (Fault, Edited)> {
        let steps = (0..).take_while(move |at| self.meets(fault(*at, None), 0, has_links).is_some());
        steps.flat_map(move |at| {
            let faults = (0..).map(move |later| fault(at, Some(later)));
            faults.map_while(move |fault| Some((fault, self.meets(fault, 0, has_links)?)))
        })
    }

    /// The edit with this disturbance before each look and each change that there is.
    fn at_each_start(&self) -> impl Iterator<Item = (usize, Edited)> {
        (0..).map_while(|start| Some((start, self.meets(Fault::None, start, true)?)))
    }
}

#[derive(Debug)]
struct Edited {
    end: End,
    /// What the next reader found.
    state: Value,
}

impl Edited {
    /// The answer tells what became of the text.
    fn is_true(&self, disturbance: &Disturbance, fault: Fault) {
        let End { answer, text, .. } = &self.end;
        let is_true = match answer {
            // Somebody may save right afterwards.
            Answer::Saved => text.as_deref() == Some(NEW) || disturbance.markdown != Act::None,
            Answer::Conflict => text.as_deref() != Some(NEW),
            // As in TypeScript, a document that cannot be read counts as none.
            Answer::NotFound => text.is_none() || matches!(fault, Fault::Misread(..)),
            Answer::TooLarge => false,
            Answer::Failed => true,
        };
        assert!(is_true, "{disturbance:?}, {fault:?}: {:?}", self.end);
    }
}

fn lines() -> Vec<Line> {
    serde_json::from_str(include_str!("../../tests/golden/disturbances.json")).unwrap()
}

/// Has a few threads do this with each of them.
fn with_each<T: Sync>(all: &[T], work: impl Fn(&T) + Sync) {
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                while let Some(one) = all.get(next.fetch_add(1, Ordering::Relaxed)) {
                    work(one);
                }
            });
        }
    });
}

/// All that differs is told at once.
#[derive(Default)]
struct Findings(Mutex<BTreeSet<String>>);

impl Findings {
    fn add(&self, finding: String) {
        self.0.lock().unwrap().insert(finding);
    }

    fn are_none(self) {
        let findings = self.0.into_inner().unwrap();
        let all: Vec<_> = findings.iter().map(String::as_str).collect();
        assert!(all.is_empty(), "{} findings:\n{}", all.len(), all.join("\n"));
    }
}

/// Everything that an edit may leave to the next reader, once.
pub(super) fn every_state() -> Vec<Value> {
    let states = Mutex::new(BTreeMap::new());
    with_each(&lines(), |line| {
        let keep = |edited: Edited| {
            let state = edited.state;
            states.lock().unwrap().insert(state.to_string(), state);
        };
        let disturbance = &line.disturbance;
        if disturbance.moment == Moment::Any {
            disturbance.at_each_start().for_each(|(_, edited)| keep(edited));
            if disturbance.count() == 0 {
                let failures = EACH_FAILURE.into_iter();
                failures
                    .flat_map(|(fault, has_links)| disturbance.at_each_later_step(fault, has_links))
                    .for_each(|(_, edited)| keep(edited));
            }
            return;
        }
        for has_links in [true, false] {
            if let Some(edited) = disturbance.meets(Fault::None, 0, has_links) {
                keep(edited);
            }
            if disturbance.count() < 2 {
                let faults = EACH_FAULT.into_iter();
                faults
                    .flat_map(|fault| disturbance.at_each_step(fault, has_links))
                    .for_each(|(_, edited)| keep(edited));
            }
        }
    });
    states.into_inner().unwrap().into_values().collect()
}

#[test]
fn a_text_has_the_name_and_blocks_nobody_wherever_typescript_gets_there() {
    let findings = Findings::default();
    let lines = lines();
    assert!(lines.len() > 700, "{}", lines.len());
    with_each(&lines, |line| {
        let Some(expected) = &line.end else {
            return;
        };
        let end = line.disturbance.meets(Fault::None, 0, true).unwrap().end;
        if end.is_less_than(expected) {
            findings.add(format!("{:?}: {end:?} and not {expected:?}", line.disturbance));
        }
    });
    findings.are_none();
}

#[test]
fn neither_a_kill_nor_a_failing_disk_leaves_more_to_block_than_in_typescript() {
    let findings = Findings::default();
    with_each(&lines(), |line| {
        for (fault, always) in EACH_FAULT.into_iter().zip([line.killed, line.refused, line.misread]) {
            let Some(always) = always else {
                continue;
            };
            for (fault, Edited { end, .. }) in line.disturbance.at_each_step(fault, true) {
                if always.is_missed(&end) {
                    findings.add(format!("{:?}, {fault:?}: {end:?}", line.disturbance));
                }
            }
        }
    });
    findings.are_none();
}

#[test]
fn a_kill_while_a_failure_is_undone_leaves_a_whole_text_to_the_next_reader() {
    let findings = Findings::default();
    let count = AtomicUsize::new(0);
    let undisturbed = lines()
        .into_iter()
        .map(|line| line.disturbance)
        .find(|disturbance| disturbance.moment == Moment::Any && disturbance.count() == 0)
        .unwrap();
    with_each(&EACH_FAILURE, |(fault, has_links)| {
        for (fault, Edited { end, .. }) in undisturbed.at_each_later_step(*fault, *has_links) {
            count.fetch_add(1, Ordering::Relaxed);
            if !(end.is_ready && matches!(end.after.as_deref(), Some(OLD | NEW))) {
                findings.add(format!("{fault:?}, {has_links}: {end:?}"));
            }
        }
    });
    findings.are_none();
    assert!(count.load(Ordering::Relaxed) > 500, "{count:?}");
}

#[test]
fn one_file_that_changes_before_any_step_costs_no_more_than_in_typescript() {
    let findings = Findings::default();
    with_each(&lines(), |line| {
        let Some(always) = line.always else {
            return;
        };
        for (start, Edited { end, .. }) in line.disturbance.at_each_start() {
            if always.is_missed(&end) {
                findings.add(format!("{:?} at {start}: {end:?}", line.disturbance));
            }
        }
    });
    findings.are_none();
}

/// TypeScript never gives the name back there.
#[test]
fn without_hard_links_the_old_text_gets_its_name_back_at_every_step() {
    let findings = Findings::default();
    with_each(&lines(), |line| {
        let is_alone = line.disturbance.count() == 0;
        if line.disturbance.count() > 1 || matches!(line.disturbance.moment, Moment::Linked | Moment::Any) {
            return;
        }
        for (fault, Edited { end, .. }) in EACH_FAULT
            .into_iter()
            .flat_map(|fault| line.disturbance.at_each_step(fault, false))
        {
            if is_alone && !(end.is_ready && end.after.as_deref() == Some(OLD)) {
                findings.add(format!("{:?}, {fault:?}: {end:?}", line.disturbance));
            }
        }
    });
    findings.are_none();
}
