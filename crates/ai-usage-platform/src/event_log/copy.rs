//! The copy of the events on standard error: which of them, and in which form. The forms are those of
//! `packages/effect-runtime/src/node/console-sink.ts`, byte for byte.

use std::fmt::{self, Write as _};
use std::time::Duration;

use serde_json::Value;

use super::text::is_blank;
use super::{Event, Note, Notes, Outcome, Service, milliseconds};

const RED: &str = "\u{1b}[31m";
const YELLOW: &str = "\u{1b}[33m";
const GREEN: &str = "\u{1b}[32m";
const RESET: &str = "\u{1b}[0m";

/// What the web server says of a list of Sessions that it read.
const SESSIONS_READ: &str = "web.sessions.read";

/// The longest value that is shown whole.
const LONGEST_VALUE: usize = 120;

/// Which events are copied.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Level {
    /// Every one, with all it says.
    Debug,
    #[default]
    Info,
    /// Those that did not succeed.
    Warn,
    /// Those that failed.
    Error,
}

impl Level {
    pub fn named(name: &str) -> Option<Self> {
        Some(match name {
            "debug" => Self::Debug,
            "info" => Self::Info,
            "warn" => Self::Warn,
            "error" => Self::Error,
            _ => return None,
        })
    }

    fn has(self, outcome: Outcome) -> bool {
        match self {
            Self::Debug | Self::Info => true,
            Self::Warn => outcome != Outcome::Success,
            Self::Error => outcome == Outcome::Failure,
        }
    }

    /// The notes of a part that are shown.
    fn most_notes(self) -> usize {
        if self == Self::Debug { 64 } else { 12 }
    }

    /// The steps of an event that are shown.
    fn most_steps(self) -> usize {
        if self == Self::Debug { 256 } else { 32 }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Format {
    /// The lines of the files.
    Json,
    /// A few lines for each event, for whoever looks at a terminal.
    Pretty,
}

impl Format {
    pub fn named(name: &str) -> Option<Self> {
        Some(match name {
            "json" => Self::Json,
            "pretty" => Self::Pretty,
            _ => return None,
        })
    }
}

/// How a program copies its events.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Copying {
    pub format: Format,
    pub level: Level,
}

impl Copying {
    /// The copy of an event, whose line in the files is `line`.
    pub(super) fn of(self, event: &Event<'_>, line: &str) -> Option<String> {
        if !self.level.has(event.outcome) {
            return None;
        }
        Some(match self.format {
            Format::Json => line.to_owned(),
            Format::Pretty => pretty(event, self.level),
        })
    }
}

fn pretty(event: &Event<'_>, level: Level) -> String {
    let is_debug = level == Level::Debug;
    let has_gone_wrong = event.outcome != Outcome::Success;
    // `2026-12-24T04:14:40.179Z`, without its day.
    let time = event.emitted_at.split_once('T').map_or("", |(_, time)| time);
    // The web server has a form of its own.
    let is_of_web = event.resource.surface == "web";
    let is_of_sessions = is_of_web && event.boundary == SESSIONS_READ;
    let mut head = format!(
        "{time}  {}  {}  {}ms",
        symbol(event.outcome),
        if is_of_sessions { "sessions" } else { event.boundary },
        tenths(event.duration_ms),
    );
    if is_of_sessions {
        for word in summary_of_sessions(event.annotations) {
            head.push_str("  ");
            head.push_str(&word);
        }
    }
    let _written = write!(head, "  event={:.8}", event.event_id);
    let mut lines = vec![head];
    if is_debug || has_gone_wrong || !is_told_by_its_step(event) {
        let mut tree = Tree {
            left: level.most_steps(),
            level,
            lines: &mut lines,
            only_wrong: has_gone_wrong && !is_debug,
            with_parts: is_debug || has_gone_wrong,
        };
        tree.add(&event.services, "", true);
    }
    if is_of_web && has_gone_wrong {
        let kind = event.annotations.get("failureKind");
        lines.extend(kind.map(|kind| format!("failureKind={}", shown(kind))));
    }
    if let Some(cause) = event.error {
        let mut line = format!("error {}", cause.tag);
        for (mark, word) in [('/', cause.code), ('@', cause.operation)] {
            if let Some(word) = word {
                line.push(mark);
                line.push_str(word);
            }
        }
        lines.push(line);
    }
    if (is_debug || has_gone_wrong && !is_of_web) && !event.annotations.is_empty() {
        lines.push(format!("annotations {}", Fields(event.annotations, level)));
    }
    if is_debug {
        let from = event.resource;
        lines.push(format!(
            "resource {}/{} {}@{} instance={}",
            from.surface,
            from.runtime_mode,
            from.service_name,
            from.service_version,
            cut(from.instance_id.as_str().to_owned())
        ));
    }
    lines.join("\n")
}

/// How much of a list the web server gave.
fn summary_of_sessions(notes: &Notes) -> impl Iterator<Item = String> {
    let count = |name, label| {
        let note = notes.get(name)?;
        matches!(note, Note::Count(_)).then(|| format!("{label}={}", shown(note)))
    };
    let is_there_more = match notes.get("hasMore") {
        Some(Note::Flag(true)) => Some("more".to_owned()),
        Some(Note::Flag(false)) => Some("complete".to_owned()),
        _ => None,
    };
    [
        count("itemCount", "items"),
        count("sessionCount", "sessions"),
        is_there_more,
    ]
    .into_iter()
    .flatten()
}

/// Whether the only step of an event says nothing that the event does not say.
fn is_told_by_its_step(event: &Event<'_>) -> bool {
    let [step] = event.services.as_slice() else {
        return false;
    };
    step.outcome == event.outcome
        && step.annotations.is_empty()
        && step.children.is_empty()
        && milliseconds(step.duration_ms) >= milliseconds(event.duration_ms) * 0.9
}

/// Milliseconds with one digit, as `toFixed` writes them: up from the middle between two. A quarter is the only fraction
/// for which that is another digit than the even one.
fn tenths(duration: Duration) -> String {
    let exact = milliseconds(duration);
    let is_rounded_up = exact.fract() == 0.25;
    format!("{:.1}", if is_rounded_up { exact + 0.05 } else { exact })
}

fn symbol(outcome: Outcome) -> String {
    let (color, sign) = match outcome {
        Outcome::Success => (GREEN, '✓'),
        Outcome::Failure => (RED, '✗'),
        Outcome::Degraded | Outcome::Interrupted | Outcome::TimedOut => (YELLOW, '!'),
    };
    format!("{color}{sign}{RESET}")
}

/// The steps of an event, one on a line.
struct Tree<'a> {
    /// How many more are shown.
    left: usize,
    level: Level,
    lines: &'a mut Vec<String>,
    /// Without the steps in which nothing went wrong.
    only_wrong: bool,
    with_parts: bool,
}

impl Tree<'_> {
    /// Adds steps that begin at `indent`. Those of the event itself have a line below them when some are left out.
    fn add(&mut self, steps: &[Service], indent: &str, are_first: bool) -> bool {
        let shown: Vec<&Service> = steps
            .iter()
            .filter(|step| !self.only_wrong || has_gone_wrong(step))
            .collect();
        let mut is_whole = true;
        for (index, step) in shown.iter().enumerate() {
            let Some(left) = self.left.checked_sub(1) else {
                is_whole = false;
                break;
            };
            self.left = left;
            let is_last = index + 1 == shown.len();
            let mut line = format!(
                "{indent}{} {} {} {}ms",
                if is_last { "└─" } else { "├─" },
                symbol(step.outcome),
                step.name,
                tenths(step.duration_ms),
            );
            if !step.annotations.is_empty() {
                let _written = write!(line, "  {}", Fields(&step.annotations, self.level));
            }
            self.lines.push(line);
            if self.with_parts {
                let below = if is_last { "   " } else { "│  " };
                is_whole &= self.add(&step.children, &format!("{indent}{below}"), false);
            }
        }
        if are_first && !is_whole {
            self.lines.push("… additional hops omitted".to_owned());
        }
        is_whole
    }
}

fn has_gone_wrong(step: &Service) -> bool {
    step.outcome != Outcome::Success || step.children.iter().any(has_gone_wrong)
}

/// The notes of a part in the order of their names, as many as a level shows.
struct Fields<'a>(&'a Notes, Level);

impl fmt::Display for Fields<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self(Notes(notes), level) = self;
        let mut notes: Vec<_> = notes.iter().collect();
        // The names are words of ASCII letters, which a dictionary sorts without a look at their case.
        notes.sort_by_cached_key(|(name, _)| name.to_ascii_lowercase());
        let most = level.most_notes();
        for (index, (name, note)) in notes.iter().take(most).enumerate() {
            let space = if index > 0 { " " } else { "" };
            write!(formatter, "{space}{name}={}", shown(note))?;
        }
        match notes.len().checked_sub(most) {
            None | Some(0) => Ok(()),
            Some(more) => write!(formatter, " +{more} fields"),
        }
    }
}

/// A value on a line. A text with a blank in it is quoted.
fn shown(note: &Note) -> String {
    let quoted = |text: &str| Value::from(text).to_string();
    let shown = match note {
        Note::Flag(flag) => flag.to_string(),
        Note::Count(count) => count.to_string(),
        Note::Change(change) => change.to_string(),
        Note::Took(duration) => milliseconds(*duration).to_string(),
        Note::Word(word) => (*word).to_owned(),
        Note::Text(text) if text.as_str().contains(is_blank) => quoted(text.as_str()),
        Note::Text(text) => text.as_str().to_owned(),
        Note::Texts { texts, is_cut: _ } => {
            let texts: Vec<String> = texts.iter().map(|text| quoted(text.as_str())).collect();
            format!("[{}]", texts.join(","))
        }
    };
    cut(shown)
}

/// A long text is cut where JavaScript cuts it, which may be within a character.
fn cut(text: String) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    match units.get(..LONGEST_VALUE - 1) {
        Some(first) if units.len() > LONGEST_VALUE => String::from_utf16_lossy(first) + "…",
        Some(_) | None => text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event_log::{Cause, Origin};

    const SPAN: &str = "0123456789abcdef";
    const TRACE: &str = "0123456789abcdef0123456789abcdef";

    fn step(name: &'static str, outcome: Outcome, milliseconds: f64, children: Vec<Service>) -> Service {
        Service {
            name,
            trace_id: TRACE.to_owned(),
            span_id: SPAN.to_owned(),
            outcome,
            duration_ms: Duration::from_secs_f64(milliseconds / 1000.0),
            annotations: Notes::default(),
            children,
        }
    }

    fn notes(notes: impl IntoIterator<Item = (&'static str, Note)>) -> Notes {
        Notes(notes.into_iter().collect())
    }

    /// An event of `tests/golden/make-events.js`.
    fn event_of<'a>(
        resource: &'a Origin,
        boundary: &'static str,
        outcome: Outcome,
        microseconds: u64,
        annotations: &'a Notes,
        services: Vec<Service>,
    ) -> Event<'a> {
        Event {
            schema_version: 2,
            event: "wide-event",
            boundary,
            emitted_at: "2026-12-24T04:14:40.179Z".to_owned(),
            event_id: "7ed8d83d-708d-4000-8000-000000000001".to_owned(),
            span_id: SPAN.to_owned(),
            started_at: "2026-12-24T04:14:39.000Z".to_owned(),
            trace_id: TRACE,
            outcome,
            duration_ms: Duration::from_micros(microseconds),
            error: None,
            resource,
            annotations,
            services,
        }
    }

    /// The events of `tests/golden/make-events.js`.
    fn events<'a>(resource: &'a Origin, annotations: &'a [Notes; 5]) -> Vec<Event<'a>> {
        use Outcome::{Degraded, Failure, Interrupted, Success, TimedOut};
        let [nothing, startup, run, warned, many] = annotations;
        let event = |boundary, outcome, microseconds, annotations, services| {
            event_of(resource, boundary, outcome, microseconds, annotations, services)
        };
        let publication = |microseconds, step_took| {
            let services = vec![step("publication.publish", Success, step_took, vec![])];
            event("publication", Success, microseconds, nothing, services)
        };
        let mut read = step("quota.refresh", Success, 6.0, vec![]);
        read.annotations = notes([("claudeCodeVersion", Note::text("2.1.0"))]);
        let parts = vec![
            step("quota.refresh", Success, 1.0, vec![]),
            step(
                "quota.refresh",
                Degraded,
                2.0,
                vec![step("last", TimedOut, 1.0, vec![])],
            ),
            step("quota.refresh", Interrupted, 3.0, vec![]),
        ];
        let steps = vec![
            step("one", Success, 1.0, vec![]),
            step("two", Success, 7.0, parts),
            step("three", Failure, 1.0, vec![]),
        ];
        let refused = Cause::new("UsageStoreError").with_code("busy");
        let each = (0..40).map(|_| step("each", Failure, 1.0, vec![])).collect();
        vec![
            event("migration", Success, 12_500, startup, vec![]),
            publication(100_000, 90.0),
            publication(100_000, 89.0),
            publication(1_600, 1.44),
            publication(1_250, 0.75),
            publication(1_350, 1.15),
            publication(4_250, 0.25),
            publication(1_024_250, 1.05),
            event(
                "source.run",
                Success,
                8_000,
                run,
                vec![step("source.execute", Success, 7.0, vec![read])],
            ),
            event("source.run", Degraded, 8_000, warned, steps),
            Event {
                error: Some(refused.with_operation("publishServedReportRevision")),
                ..event("engine.command", Failure, 3_000, many, vec![])
            },
            Event {
                error: Some(Cause::new("AbortError")),
                ..event("engine.command", Interrupted, 3_000, nothing, vec![])
            },
            event(
                "source.run",
                Failure,
                3_000,
                nothing,
                vec![step("all", Failure, 1.0, each)],
            ),
        ]
    }

    #[test]
    fn a_terminal_shows_what_the_typescript_programs_show() {
        let names = [
            "zulu", "Yankee", "xray", "Whiskey", "victor", "Uniform", "tango", "Sierra", "romeo", "Quebec", "papa",
            "Oscar", "november",
        ];
        let many = (0_u64..).zip(names).map(|(index, name)| (name, Note::Count(index)));
        let annotations = [
            Notes::default(),
            notes([("phase", "startup".into())]),
            notes([
                ("sourceId", "codex.usage-limits".into()),
                ("changed", true.into()),
                ("inputCount", 1_u64.into()),
                ("rowsBytesDelta", (-5_i64).into()),
            ]),
            notes([
                ("warningCodes", Note::texts(["a", "b b"])),
                ("warningsCount", 2_u64.into()),
                ("claudeCodeVersion", Note::text("2.1.0 (a \"client\")")),
            ]),
            notes(many.chain([("commandId", Note::text(&format!("{}😀c", "c".repeat(118))))])),
        ];
        let origin = Origin::new("engine", "10000000-0000-4000-8000-000000000001", None);
        let events = events(&origin, &annotations);
        assert_shown(&events, include_str!("../../tests/golden/event-copies.json"));
    }

    fn assert_shown(events: &[Event<'_>], expected: &str) {
        let expected: Vec<Value> = serde_json::from_str(expected).unwrap();
        assert_eq!(events.len(), expected.len());
        for (event, expected) in events.iter().zip(&expected) {
            // `100.0` and `100` are the same number.
            let numbers = |value: &Value| value.to_string().replace(".0,", ",").replace(".0}", "}");
            let same: Value = serde_json::from_str(&serde_json::to_string(event).unwrap()).unwrap();
            assert_eq!(numbers(&same), numbers(&expected["event"]));
            assert_eq!(pretty(event, Level::Info), expected["info"].as_str().unwrap());
            assert_eq!(pretty(event, Level::Debug), expected["debug"].as_str().unwrap());
        }
    }

    #[test]
    fn the_web_server_has_a_form_of_its_own() {
        use Outcome::{Degraded, Failure, Interrupted, Success};
        let list = |more: Vec<(&'static str, Note)>| {
            let list = [("fingerprint", Note::text("f1")), ("revision", Note::text("r1"))];
            notes(list.into_iter().chain(more))
        };
        let asked = |more: Vec<(&'static str, Note)>| {
            let asked = [
                ("caller", "http".into()),
                ("procedure", Note::text("/session/page")),
                ("transport", "query".into()),
            ];
            notes(asked.into_iter().chain(more))
        };
        let [first, last, gone, answered, refused, left] = [
            list(vec![
                ("sqliteReadMs", Duration::from_micros(1_500).into()),
                ("hasCursor", false.into()),
                ("hasMore", true.into()),
                ("itemCount", 50_u64.into()),
                ("sessionCount", 120_u64.into()),
            ]),
            list(vec![
                ("sqliteReadMs", Duration::from_millis(2).into()),
                ("hasMore", false.into()),
                ("itemCount", 0_u64.into()),
            ]),
            list(vec![("failureKind", "revision-expired".into())]),
            asked(vec![]),
            asked(vec![
                ("status", 503_u64.into()),
                ("rpcErrorCode", "Unavailable".into()),
                ("rpcErrorReason", "busy".into()),
            ]),
            asked(vec![]),
        ];
        let read = || {
            vec![
                step("revision.execute", Success, 2.0, vec![]),
                step("revision.parse", Success, 1.0, vec![]),
            ]
        };
        let origin = Origin::new("web", "10000000-0000-4000-8000-000000000001", None);
        let rpc = |outcome, notes| event_of(&origin, "web.rpc", outcome, 5_000, notes, vec![]);
        let busy = Cause::new("UsageStoreError").with_code("busy");
        let events = [
            event_of(&origin, SESSIONS_READ, Success, 4_000, &first, read()),
            event_of(&origin, SESSIONS_READ, Success, 4_000, &last, read()),
            event_of(
                &origin,
                SESSIONS_READ,
                Failure,
                4_000,
                &gone,
                read().into_iter().take(1).collect(),
            ),
            rpc(Success, &answered),
            Event {
                error: Some(busy.with_operation("openUsageStoreReader")),
                ..rpc(Degraded, &refused)
            },
            rpc(Interrupted, &left),
        ];
        assert_shown(&events, include_str!("../../tests/golden/web-event-copies.json"));
    }

    #[test]
    fn a_level_leaves_out_what_is_less_grave() {
        let outcomes = [
            Outcome::Success,
            Outcome::Degraded,
            Outcome::Interrupted,
            Outcome::TimedOut,
            Outcome::Failure,
        ];
        for (name, expected) in [
            ("debug", [true; 5]),
            ("info", [true; 5]),
            ("warn", [false, true, true, true, true]),
            ("error", [false, false, false, false, true]),
        ] {
            let level = Level::named(name).unwrap();
            assert_eq!(outcomes.map(|outcome| level.has(outcome)), expected, "{name}");
        }
        assert_eq!((Level::named("INFO"), Format::named("")), (None, None));
    }
}
