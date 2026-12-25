//! The log of what a program of the product did: one JSON object on a line for each execution, once it ended.
//!
//! Such an event holds closed words, numbers, and the few [texts](text) that its program gives it: identifiers, dates and
//! versions. A path, a prompt, an account or the message of an error is none of them.
//!
//! Nothing waits for the log, and nothing fails with it. A thread of its own writes the [files](files), and what finds no
//! room meanwhile is lost and counted. A program that has a journal gets a [copy](copy) of the events there.

pub mod copy;
mod files;
pub mod settings;
mod text;

use std::collections::{BTreeMap, VecDeque};
use std::fmt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Once, PoisonError};
use std::time::{Duration, Instant};

use jiff::Timestamp;
use serde::ser::{Serialize, SerializeMap as _, Serializer};
use uuid::Uuid;

use crate::aside::aside;
use crate::clock::Clock;
use copy::Copying;
use files::{AppendError, Files};
use text::Text;

/// The events that may wait for the disk.
const WAITING: usize = 128;
/// How long the end of a program waits for its last events to be written.
const LAST_EVENTS: Duration = Duration::from_secs(2);
/// The same for the copies of them, in the same time.
const LAST_COPIES: Duration = Duration::from_secs(1);
/// The same loss is not told again before.
const TOLD_AGAIN: Duration = Duration::from_secs(30);
/// The most texts of a list.
const LONGEST_LIST: usize = 128;

/// The program that writes.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    instance_id: Text,
    runtime_mode: &'static str,
    service_name: &'static str,
    service_version: &'static str,
    surface: &'static str,
}

impl Origin {
    /// `surface` is the kind of program. `node_environment` is what `NODE_ENV` says.
    pub fn new(surface: &'static str, instance_id: &str, node_environment: Option<&str>) -> Self {
        Self {
            instance_id: Text::of(instance_id),
            runtime_mode: match node_environment {
                Some("production") => "production",
                Some("test") => "test",
                Some(_) | None => "development",
            },
            service_name: "ai-usage",
            service_version: env!("CARGO_PKG_VERSION"),
            surface,
        }
    }
}

/// What an event says about its execution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Note {
    Flag(bool),
    Count(u64),
    Change(i64),
    /// In milliseconds.
    Took(Duration),
    Word(&'static str),
    Text(Text),
    Texts {
        texts: Vec<Text>,
        /// There were more.
        is_cut: bool,
    },
}

impl Note {
    /// An identifier, a date or a version. Whoever calls it knows that the text says nothing of a person.
    pub fn text(text: &str) -> Self {
        Self::Text(Text::of(text))
    }

    /// The same for several, in their order and each of them once.
    pub fn texts<'a>(texts: impl IntoIterator<Item = &'a str>) -> Self {
        let mut texts: Vec<&str> = texts.into_iter().collect();
        texts.sort_unstable();
        texts.dedup();
        Self::Texts {
            is_cut: texts.len() > LONGEST_LIST,
            texts: texts.into_iter().take(LONGEST_LIST).map(Text::of).collect(),
        }
    }

    fn is_cut(&self) -> bool {
        match self {
            Self::Flag(_) | Self::Count(_) | Self::Change(_) | Self::Took(_) | Self::Word(_) => false,
            Self::Text(text) => text.is_cut(),
            Self::Texts { texts, is_cut } => *is_cut || texts.iter().any(Text::is_cut),
        }
    }
}

impl From<bool> for Note {
    fn from(flag: bool) -> Self {
        Self::Flag(flag)
    }
}

impl From<Duration> for Note {
    fn from(duration: Duration) -> Self {
        Self::Took(duration)
    }
}

impl From<u64> for Note {
    fn from(count: u64) -> Self {
        Self::Count(count)
    }
}

impl From<i64> for Note {
    fn from(change: i64) -> Self {
        Self::Change(change)
    }
}

impl From<&'static str> for Note {
    fn from(word: &'static str) -> Self {
        Self::Word(word)
    }
}

impl Serialize for Note {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Flag(flag) => serializer.serialize_bool(*flag),
            Self::Count(count) => serializer.serialize_u64(*count),
            Self::Change(change) => serializer.serialize_i64(*change),
            Self::Took(duration) => in_milliseconds(duration, serializer),
            Self::Word(word) => serializer.serialize_str(word),
            Self::Text(text) => text.serialize(serializer),
            Self::Texts { texts, is_cut: _ } => texts.serialize(serializer),
        }
    }
}

/// In the order in which they were noted first.
#[derive(Clone, Debug, Default)]
struct Notes(Vec<(&'static str, Note)>);

impl Notes {
    fn add(&mut self, name: &'static str, note: Note) {
        match self.0.iter_mut().find(|(known, _)| *known == name) {
            Some((_, known)) => *known = note,
            None => self.0.push((name, note)),
        }
    }

    fn get(&self, name: &str) -> Option<&Note> {
        self.0.iter().find_map(|(known, note)| (*known == name).then_some(note))
    }

    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Says when something of them is cut.
    fn end(&mut self) {
        if self.0.iter().any(|(_, note)| note.is_cut()) {
            self.add("observabilityTruncated", true.into());
        }
    }
}

impl Serialize for Notes {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (name, note) in &self.0 {
            map.serialize_entry(name, note)?;
        }
        map.end()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Outcome {
    Success,
    /// It did a part of what it was to do.
    Degraded,
    Failure,
    /// It was told to stop.
    Interrupted,
    TimedOut,
}

/// Why an execution failed, in closed words.
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
pub struct Cause {
    tag: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    operation: Option<&'static str>,
}

impl Cause {
    /// `tag` names the kind of error.
    pub const fn new(tag: &'static str) -> Self {
        Self {
            tag,
            code: None,
            operation: None,
        }
    }

    #[must_use]
    pub const fn with_code(self, code: &'static str) -> Self {
        let code = Some(code);
        Self { code, ..self }
    }

    /// `operation` names what failed.
    #[must_use]
    pub const fn with_operation(self, operation: &'static str) -> Self {
        let operation = Some(operation);
        Self { operation, ..self }
    }
}

/// Something that a program does, which is told when it ended. One that is dropped before was interrupted.
#[derive(Debug)]
#[must_use = "its event is written when it ends"]
pub struct Execution {
    boundary: &'static str,
    log: EventLog,
    notes: Notes,
    since: Instant,
    started_at: Timestamp,
    steps: Within,
    /// How it ended, once it did.
    ended: Option<(Outcome, Option<Cause>)>,
}

impl Execution {
    #[must_use = "its event is written when it ends"]
    pub fn with(mut self, name: &'static str, note: impl Into<Note>) -> Self {
        self.note(name, note);
        self
    }

    pub fn note(&mut self, name: &'static str, note: impl Into<Note>) {
        self.notes.add(name, note.into());
    }

    /// Begins a part of it that is measured too.
    pub fn step(&self, name: &'static str) -> Step {
        self.steps.step(name)
    }

    /// For whoever does a part of it elsewhere.
    pub fn within(&self) -> Within {
        self.steps.clone()
    }

    pub fn end(mut self, outcome: Outcome, cause: Option<Cause>) {
        self.ended = Some((outcome, cause));
    }
}

impl Drop for Execution {
    fn drop(&mut self) {
        let Some(log) = &self.log.0 else {
            return;
        };
        let (outcome, error) = self.ended.unwrap_or_else(|| (unended(), None));
        let id = Uuid::new_v4();
        let trace_id = Uuid::new_v4().simple().to_string();
        let services = self.steps.ended(&trace_id);
        self.notes.end();
        let event = Event {
            schema_version: 2,
            event: "wide-event",
            boundary: self.boundary,
            emitted_at: format!("{:.3}", log.clock.now()),
            event_id: id.to_string(),
            span_id: span_id(),
            started_at: format!("{:.3}", self.started_at),
            trace_id: &trace_id,
            outcome,
            duration_ms: self.since.elapsed(),
            error,
            resource: &log.origin,
            annotations: &self.notes,
            services,
        };
        // It is made of texts and numbers, which always have a JSON.
        if let Ok(line) = serde_json::to_string(&event) {
            let copy = log.copying.and_then(|copying| copying.of(&event, &line));
            if let Some(writing) = &log.files {
                writing.add(line);
            }
            if let Some(copy) = copy {
                log.journal.add(&copy, outcome);
            }
        }
    }
}

/// How something ended that nobody ended.
fn unended() -> Outcome {
    if std::thread::panicking() {
        Outcome::Failure
    } else {
        Outcome::Interrupted
    }
}

/// A part of an execution. One that is dropped before it ended was interrupted.
#[derive(Debug)]
#[must_use = "it is measured until it ends"]
pub struct Step {
    notes: Notes,
    outcome: Option<Outcome>,
    since: Instant,
    /// Where its own parts belong.
    within: Within,
}

impl Step {
    pub fn note(&mut self, name: &'static str, note: impl Into<Note>) {
        self.notes.add(name, note.into());
    }

    /// For whoever does a part of this one.
    pub fn within(&self) -> Within {
        self.within.clone()
    }

    pub fn end(mut self, outcome: Outcome) {
        self.outcome = Some(outcome);
    }
}

impl Drop for Step {
    fn drop(&mut self) {
        self.notes.end();
        let ended = EndedStep {
            outcome: self.outcome.unwrap_or_else(unended),
            took: self.since.elapsed(),
            notes: std::mem::take(&mut self.notes),
        };
        if let Some(index) = self.within.parent
            && let Some(begun) = self.within.steps().get_mut(index)
        {
            begun.ended = Some(ended);
        }
    }
}

/// The place of a step: in an execution, or in another step.
#[derive(Clone, Debug, Default)]
pub struct Within {
    /// The number of the step it stands for, if it is one.
    parent: Option<usize>,
    begun: Arc<Mutex<Vec<BegunStep>>>,
}

#[derive(Debug)]
struct BegunStep {
    name: &'static str,
    parent: Option<usize>,
    ended: Option<EndedStep>,
}

#[derive(Debug)]
struct EndedStep {
    outcome: Outcome,
    took: Duration,
    notes: Notes,
}

impl Within {
    pub fn step(&self, name: &'static str) -> Step {
        let mut steps = self.steps();
        let index = steps.len();
        steps.push(BegunStep {
            name,
            parent: self.parent,
            ended: None,
        });
        drop(steps);
        Step {
            notes: Notes::default(),
            outcome: None,
            since: Instant::now(),
            within: Self {
                parent: Some(index),
                begun: Arc::clone(&self.begun),
            },
        }
    }

    fn steps(&self) -> MutexGuard<'_, Vec<BegunStep>> {
        self.begun.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The steps that ended, each one with its own. One whose parent did not end stands for itself.
    fn ended(&self, trace_id: &str) -> Vec<Service> {
        let mut roots = Vec::new();
        let mut steps = std::mem::take(&mut *self.steps());
        let mut children: BTreeMap<usize, Vec<Service>> = BTreeMap::new();
        // A step begins after its parent, so it is met before it from the end.
        while let Some(BegunStep { name, parent, ended }) = steps.pop() {
            let mut own = children.remove(&steps.len()).unwrap_or_default();
            own.reverse();
            let home = match parent {
                Some(parent) if steps.get(parent).is_some_and(|parent| parent.ended.is_some()) => {
                    children.entry(parent).or_default()
                }
                Some(_) | None => &mut roots,
            };
            if let Some(EndedStep { outcome, took, notes }) = ended {
                home.push(Service {
                    name,
                    trace_id: trace_id.to_owned(),
                    span_id: span_id(),
                    outcome,
                    duration_ms: took,
                    annotations: notes,
                    children: own,
                });
            }
        }
        roots.reverse();
        roots
    }
}

fn span_id() -> String {
    let mut id = Uuid::new_v4().simple().to_string();
    id.truncate(16);
    id
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Event<'a> {
    schema_version: u8,
    event: &'static str,
    boundary: &'static str,
    emitted_at: String,
    event_id: String,
    span_id: String,
    started_at: String,
    trace_id: &'a str,
    outcome: Outcome,
    #[serde(serialize_with = "in_milliseconds")]
    duration_ms: Duration,
    error: Option<Cause>,
    resource: &'a Origin,
    annotations: &'a Notes,
    services: Vec<Service>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Service {
    name: &'static str,
    trace_id: String,
    span_id: String,
    outcome: Outcome,
    #[serde(serialize_with = "in_milliseconds")]
    duration_ms: Duration,
    #[serde(skip_serializing_if = "Notes::is_empty")]
    annotations: Notes,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    children: Vec<Self>,
}

fn in_milliseconds<S: Serializer>(duration: &Duration, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_f64(milliseconds(*duration))
}

/// The one number of a duration, wherever it is told.
fn milliseconds(duration: Duration) -> f64 {
    let whole = Duration::from_secs(duration.as_secs()).as_secs_f64() * 1000.0;
    whole + f64::from(duration.subsec_nanos()) / 1_000_000.0
}

/// Why events are lost.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum LossReason {
    /// There is no directory for them.
    NoDirectory,
    AppendFailure,
    /// Another program holds the files.
    LockTimeout,
    QueueFull,
    /// Not an event is lost: files that are too old were not deleted.
    SweepFailure,
}

impl fmt::Display for LossReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::NoDirectory => {
                "directory-unresolved No log directory could be resolved; wide events are not written to files."
            }
            Self::AppendFailure => "append-failure Wide-event file append failed.",
            Self::LockTimeout => "lock-timeout Wide-event file lock acquisition timed out.",
            Self::QueueFull => "queue-full Wide-event file queue is full; the record was dropped.",
            Self::SweepFailure => "sweep-failure Wide-event file retention sweep failed.",
        })
    }
}

/// How many events were lost since the start.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Losses {
    /// They were not tried.
    pub dropped: u64,
    pub failed: u64,
}

/// Where a program says something while it works, such as its standard error. Nothing here waits.
pub trait Console: Send + Sync {
    /// Takes the lines of an event that ended so, and answers with `false` when there is no room for them.
    fn copy(&self, lines: &str, outcome: Outcome) -> bool;

    /// Takes a line about the log.
    fn say(&self, line: &str);

    /// Waits for the events that it took to be written, but not beyond `until`. It gives up those that are left, and answers
    /// with how many it lost of all that it took.
    fn lost(&self, until: Instant) -> Losses;
}

struct Journal {
    console: Box<dyn Console>,
    dropped: AtomicU64,
}

impl Journal {
    fn add(&self, copy: &str, outcome: Outcome) {
        if !self.console.copy(copy, outcome) {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn tell_of(&self, reason: LossReason, Losses { dropped, failed }: Losses) {
        let line = format!("[wide-event:file] {reason} dropped={dropped} failed={failed}");
        self.console.say(&line);
    }
}

/// Where executions are told.
#[derive(Clone, Debug, Default)]
pub struct EventLog(Option<Arc<Log>>);

struct Log {
    clock: Clock,
    copying: Option<Copying>,
    files: Option<Arc<Writing>>,
    journal: Arc<Journal>,
    origin: Origin,
    over: Once,
}

impl fmt::Debug for Log {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("Log").finish_non_exhaustive()
    }
}

impl EventLog {
    /// Writes nothing.
    pub fn none() -> Self {
        Self(None)
    }

    /// Writes to files in `directory`, which is made with the first event, and copies to the console. It is also told what
    /// is lost.
    pub fn start(
        directory: Option<PathBuf>,
        copying: Option<Copying>,
        origin: Origin,
        clock: Clock,
        console: impl Console + 'static,
    ) -> Self {
        let journal = Arc::new(Journal {
            console: Box::new(console),
            dropped: AtomicU64::new(0),
        });
        if directory.is_none() {
            journal.tell_of(LossReason::NoDirectory, Losses::default());
        }
        let files = directory.map(|directory| {
            let writing = Arc::new(Writing {
                has_changed: Condvar::new(),
                journal: Arc::clone(&journal),
                queue: Mutex::default(),
            });
            let written = Arc::clone(&writing);
            // Without this thread the events are lost, and counted.
            drop(
                std::thread::Builder::new()
                    .name("event-log".to_owned())
                    .spawn(move || written.write(Files::in_directory(&directory, clock))),
            );
            writing
        });
        Self(Some(Arc::new(Log {
            clock,
            copying,
            files,
            journal,
            origin,
            over: Once::new(),
        })))
    }

    /// Begins an execution. `boundary` names its kind.
    pub fn begin(&self, boundary: &'static str) -> Execution {
        Execution {
            boundary,
            log: self.clone(),
            notes: Notes::default(),
            since: Instant::now(),
            started_at: self.0.as_ref().map_or(Timestamp::UNIX_EPOCH, |log| log.clock.now()),
            steps: Within::default(),
            ended: None,
        }
    }

    /// Takes no more events, waits a moment for those that were told to be written, and tells what was lost.
    pub fn finish(&self) {
        if let Some(log) = &self.0 {
            log.over.call_once(|| log.finish());
        }
    }

    /// The same for a program that listens to signals meanwhile.
    pub async fn finished(&self) {
        let log = self.clone();
        aside(move || log.finish()).await;
    }
}

impl Log {
    fn finish(&self) {
        let last_copies = Instant::now() + LAST_COPIES;
        let losses = self.files.as_ref().map(|writing| writing.finish(LAST_EVENTS));
        let mut unsaid = self.journal.console.lost(last_copies);
        unsaid.dropped += self.journal.dropped.load(Ordering::Relaxed);
        if [losses.unwrap_or_default(), unsaid] == [Losses::default(); 2] {
            return;
        }
        let Losses { dropped, failed } = losses.unwrap_or_default();
        // The TypeScript programs stop writing for a while after a write that hung, which they call an open circuit.
        let circuit = if losses.is_some() { ",circuit=closed" } else { "" };
        let Losses {
            dropped: unsaid,
            failed: unwritten,
        } = unsaid;
        self.journal.console.say(&format!(
            "[wide-event] delivery summary file(dropped={dropped},failed={failed}{circuit}) \
             console(dropped={unsaid},failed={unwritten})"
        ));
    }
}

struct Writing {
    has_changed: Condvar,
    journal: Arc<Journal>,
    queue: Mutex<Queue>,
}

#[derive(Default)]
struct Queue {
    is_closed: bool,
    /// One was taken from the lines, and is not on the disk yet.
    is_writing: bool,
    lines: VecDeque<String>,
    losses: Losses,
    told: BTreeMap<LossReason, Instant>,
}

impl Writing {
    fn add(&self, line: String) {
        let mut queue = self.queue();
        if queue.is_closed {
            queue.losses.dropped += 1;
        } else if queue.lines.len() + usize::from(queue.is_writing) >= WAITING {
            queue.losses.dropped += 1;
            self.tell_of(LossReason::QueueFull, queue);
        } else {
            queue.lines.push_back(line);
            self.has_changed.notify_all();
        }
    }

    fn write(&self, mut files: Files) {
        let mut queue = self.queue();
        loop {
            let Some(mut line) = queue.lines.pop_front() else {
                if queue.is_closed {
                    return;
                }
                queue = self.has_changed.wait(queue).unwrap_or_else(PoisonError::into_inner);
                continue;
            };
            queue.is_writing = true;
            drop(queue);
            line.push('\n');
            let appended = files.append(line.as_bytes());
            queue = self.queue();
            queue.is_writing = false;
            let reason = match appended {
                Ok(()) => None,
                Err(AppendError::Unswept) => Some(LossReason::SweepFailure),
                Err(AppendError::Locked) => Some(LossReason::LockTimeout),
                Err(AppendError::Refused(_)) => Some(LossReason::AppendFailure),
            };
            queue.losses.failed += u64::from(matches!(
                reason,
                Some(LossReason::LockTimeout | LossReason::AppendFailure)
            ));
            self.has_changed.notify_all();
            if let Some(reason) = reason {
                self.tell_of(reason, queue);
                queue = self.queue();
            }
        }
    }

    fn tell_of(&self, reason: LossReason, mut queue: MutexGuard<'_, Queue>) {
        if queue.told.get(&reason).is_some_and(|told| told.elapsed() < TOLD_AGAIN) {
            return;
        }
        queue.told.insert(reason, Instant::now());
        let losses = queue.losses;
        drop(queue);
        self.journal.tell_of(reason, losses);
    }

    /// Gives all that was lost.
    fn finish(&self, patience: Duration) -> Losses {
        let mut queue = self.queue();
        queue.is_closed = true;
        self.has_changed.notify_all();
        let is_busy = |queue: &mut Queue| queue.is_writing || !queue.lines.is_empty();
        let waited = self.has_changed.wait_timeout_while(queue, patience, is_busy);
        let (mut queue, _) = waited.unwrap_or_else(PoisonError::into_inner);
        let left = queue.lines.drain(..).count() + usize::from(queue.is_writing);
        queue.losses.dropped += u64::try_from(left).unwrap_or(u64::MAX);
        queue.losses
    }

    fn queue(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    impl<Say: Fn(&str) -> bool + Send + Sync> Console for Say {
        fn copy(&self, lines: &str, _: Outcome) -> bool {
            self(lines)
        }

        fn say(&self, line: &str) {
            self(line);
        }

        fn lost(&self, _: Instant) -> Losses {
            Losses::default()
        }
    }

    fn log_in(directory: &std::path::Path) -> EventLog {
        let clock = Clock::frozen("2026-12-24T04:14:40.179Z".parse().unwrap());
        let origin = Origin::new("engine", "10000000-0000-4000-8000-000000000001", None);
        EventLog::start(Some(directory.to_owned()), None, origin, clock, |lines: &str| {
            panic!("{lines}")
        })
    }

    /// The events of a log that is over. What differs each time is only looked at.
    fn events(log: &EventLog, directory: &std::path::Path) -> Vec<Value> {
        fn forget(part: &mut Value) {
            for (member, digits) in [("eventId", 36), ("spanId", 16), ("traceId", 32)] {
                if let Some(id) = part.get_mut(member) {
                    assert_eq!(id.take().as_str().map(str::len), Some(digits));
                }
            }
            assert!(part["durationMs"].take().as_f64().is_some_and(|took| took >= 0.0));
            for member in ["services", "children"] {
                let parts = part.get_mut(member).and_then(Value::as_array_mut);
                parts.into_iter().flatten().for_each(forget);
            }
        }
        log.finish();
        let text = std::fs::read_to_string(directory.join("wide-events-2026-12-24.ndjson")).unwrap();
        assert!(text.ends_with('\n'));
        let mut events: Vec<Value> = text.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
        events.iter_mut().for_each(forget);
        events
    }

    #[test]
    fn an_event_tells_an_execution_and_its_steps() {
        let directory = tempfile::tempdir().unwrap();
        let directory = directory.path().join("logs");
        let log = log_in(&directory);
        let mut execution = log
            .begin("source.run")
            .with("queueDelayMs", 8_u64)
            .with("changed", false);
        let outer = execution.step("source.execute");
        let mut inner = outer.within().step("quota.refresh");
        inner.note("claudeCodeVersion", Note::text("2.1.0"));
        inner.end(Outcome::Degraded);
        drop(outer.within().step("quota.refresh"));
        outer.end(Outcome::Success);
        execution.note("changed", true);
        execution.note("warningCodes", Note::texts(["b", "a", "b"]));
        execution.end(Outcome::Failure, Some(Cause::new("UsageStoreError").with_code("busy")));

        let inner = json!({
            "name": "quota.refresh", "traceId": null, "spanId": null, "outcome": "degraded", "durationMs": null,
            "annotations": {"claudeCodeVersion": "2.1.0"},
        });
        let dropped = json!({
            "name": "quota.refresh", "traceId": null, "spanId": null, "outcome": "interrupted", "durationMs": null,
        });
        let expected = json!({
            "schemaVersion": 2,
            "event": "wide-event",
            "boundary": "source.run",
            "emittedAt": "2026-12-24T04:14:40.179Z",
            "eventId": null,
            "spanId": null,
            "startedAt": "2026-12-24T04:14:40.179Z",
            "traceId": null,
            "outcome": "failure",
            "durationMs": null,
            "error": {"tag": "UsageStoreError", "code": "busy"},
            "resource": {
                "instanceId": "10000000-0000-4000-8000-000000000001",
                "runtimeMode": "development",
                "serviceName": "ai-usage",
                "serviceVersion": "0.1.0",
                "surface": "engine",
            },
            "annotations": {"queueDelayMs": 8, "changed": true, "warningCodes": ["a", "b"]},
            "services": [{
                "name": "source.execute", "traceId": null, "spanId": null, "outcome": "success", "durationMs": null,
                "children": [inner, dropped],
            }],
        });
        let events = events(&log, &directory);
        // The order of the members counts too.
        assert_eq!(
            events.iter().map(Value::to_string).collect::<Vec<_>>(),
            [expected.to_string()]
        );
    }

    #[test]
    fn what_nobody_ended_was_interrupted_and_a_panic_is_a_failure() {
        let directory = tempfile::tempdir().unwrap();
        let log = log_in(directory.path());
        let running = log.begin("source.run");
        let step = running.step("source.execute");
        // A part goes on after the whole, and is not told.
        drop(running);
        drop(step);
        let panicking = log.begin("engine.command");
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            let _held = panicking;
            panic!("a failure of the test");
        }));
        assert!(panicked.is_err());
        let events = events(&log, directory.path());
        let told = |event: &Value| {
            (
                event["boundary"].clone(),
                event["outcome"].clone(),
                event["services"].clone(),
            )
        };
        let expected = [("source.run", "interrupted"), ("engine.command", "failure")];
        assert_eq!(
            events.iter().map(told).collect::<Vec<_>>(),
            expected.map(|(boundary, outcome)| (json!(boundary), json!(outcome), json!([])))
        );
    }

    #[test]
    fn an_origin_says_how_its_program_runs() {
        for (named, expected) in [
            (None, "development"),
            (Some("staging"), "development"),
            (Some("test"), "test"),
            (Some("production"), "production"),
        ] {
            assert_eq!(Origin::new("engine", "one", named).runtime_mode, expected);
        }
    }

    #[test]
    fn an_event_says_when_something_of_it_is_cut() {
        let directory = tempfile::tempdir().unwrap();
        let log = log_in(directory.path());
        let (long, whole) = ("a".repeat(5000), "a".repeat(4096));
        let many: Vec<String> = (0..200).map(|index| format!("{index:03}")).collect();
        let mut execution = log.begin("source.run");
        execution.note("whole", Note::text(&whole));
        let mut step = execution.step("source.execute");
        step.note("whole", 1_u64);
        let mut part = step.within().step("quota.refresh");
        part.note("claudeCodeVersion", Note::text(&long));
        part.end(Outcome::Success);
        step.end(Outcome::Success);
        execution.end(Outcome::Success, None);
        let codes = Note::texts(many.iter().map(String::as_str));
        log.begin("source.run")
            .with("warningCodes", codes)
            .end(Outcome::Success, None);

        let events = events(&log, directory.path());
        assert_eq!(events[0]["annotations"], json!({"whole": whole}));
        let step = &events[0]["services"][0];
        assert_eq!(step["annotations"], json!({"whole": 1}));
        let part = &step["children"][0]["annotations"];
        assert_eq!(
            part,
            &json!({"claudeCodeVersion": whole, "observabilityTruncated": true})
        );
        assert_eq!(
            events[1]["annotations"],
            json!({"warningCodes": many[..LONGEST_LIST], "observabilityTruncated": true})
        );
    }

    #[test]
    fn a_disk_that_fails_or_hangs_holds_nobody_up_and_is_told() {
        let directory = tempfile::tempdir().unwrap();
        let (tell, told) = std::sync::mpsc::channel();
        let start = |place: Option<PathBuf>| {
            let (tell, origin) = (tell.clone(), Origin::new("engine", "one", Some("test")));
            let clock = Clock::frozen(Timestamp::UNIX_EPOCH);
            EventLog::start(place, None, origin, clock, move |lines: &str| {
                tell.send(lines.to_owned()).is_ok()
            })
        };
        let begin_and_end = |log: &EventLog| log.begin("migration").end(Outcome::Success, None);

        let log = start(None);
        begin_and_end(&log);
        log.finish();
        assert_eq!(
            told.try_iter().collect::<Vec<_>>(),
            [
                "[wide-event:file] directory-unresolved No log directory could be resolved; wide events are not written \
              to files. dropped=0 failed=0"
            ]
        );

        // Not even the user who may do everything makes a directory below a file.
        std::fs::write(directory.path().join("file"), "").unwrap();
        let log = start(Some(directory.path().join("file/logs")));
        begin_and_end(&log);
        begin_and_end(&log);
        log.finish();
        begin_and_end(&log);
        // It has said what was lost.
        log.finish();
        assert_eq!(
            told.try_iter().collect::<Vec<_>>(),
            [
                "[wide-event:file] append-failure Wide-event file append failed. dropped=0 failed=1",
                "[wide-event] delivery summary file(dropped=0,failed=2,circuit=closed) console(dropped=0,failed=0)",
            ]
        );

        // Another program keeps the lock, so the first line waits for it.
        std::fs::write(
            directory.path().join("wide-events.lock"),
            format!("{}\n", std::process::id()),
        )
        .unwrap();
        let log = start(Some(directory.path().to_owned()));
        let since = Instant::now();
        for _ in 0..WAITING + 10 {
            begin_and_end(&log);
        }
        assert!(since.elapsed() < Duration::from_millis(900), "{:?}", since.elapsed());
        let full =
            "[wide-event:file] queue-full Wide-event file queue is full; the record was dropped. dropped=1 failed=0";
        assert_eq!(told.try_recv().unwrap(), full);
        std::fs::remove_file(directory.path().join("wide-events.lock")).unwrap();
        log.finish();
        assert_eq!(
            told.try_iter().collect::<Vec<_>>(),
            ["[wide-event] delivery summary file(dropped=10,failed=0,circuit=closed) console(dropped=0,failed=0)"]
        );
        let text = std::fs::read_to_string(directory.path().join("wide-events-1970-01-01.ndjson")).unwrap();
        assert_eq!(text.lines().count(), WAITING);
    }

    #[test]
    fn a_journal_gets_the_lines_of_the_files_whether_there_are_files_or_not() {
        let directory = tempfile::tempdir().unwrap();
        let copying = Copying {
            format: copy::Format::Json,
            level: copy::Level::Warn,
        };
        let (tell, told) = std::sync::mpsc::channel();
        let start = |place: Option<PathBuf>, most: usize| {
            let (tell, origin) = (tell.clone(), Origin::new("engine", "one", Some("test")));
            let clock = Clock::frozen(Timestamp::UNIX_EPOCH);
            let room = Mutex::new(most);
            EventLog::start(place, Some(copying), origin, clock, move |lines: &str| {
                let mut room = room.lock().unwrap();
                let has_room = *room > 0;
                if has_room {
                    *room -= 1;
                    tell.send(lines.to_owned()).unwrap();
                }
                has_room
            })
        };
        let log = start(Some(directory.path().to_owned()), 10);
        log.begin("migration").end(Outcome::Success, None);
        log.begin("publication").end(Outcome::Failure, None);
        log.finish();
        let text = std::fs::read_to_string(directory.path().join("wide-events-1970-01-01.ndjson")).unwrap();
        let [first, second] = text.lines().collect::<Vec<_>>()[..] else {
            panic!("{text}");
        };
        assert!(first.contains("migration"));
        assert_eq!(told.try_iter().collect::<Vec<_>>(), [second]);

        // What finds no room there is counted.
        let log = start(None, 3);
        for _ in 0..4 {
            log.begin("publication").end(Outcome::Failure, None);
        }
        assert_eq!(told.try_iter().count(), 3);
        let Some(inner) = &log.0 else {
            panic!("it copies");
        };
        assert_eq!(inner.journal.dropped.load(Ordering::Relaxed), 2);
    }
}
