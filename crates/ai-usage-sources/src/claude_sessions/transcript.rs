//! One transcript of Claude Code, from its lines to what is known of its Session.
//!
//! The Rust counterpart of what `packages/local-machine/src/claude-session-facts.ts` and `claude-replayed-records.ts` do for
//! the collection. The lines come one at a time, and only what counts in each of them is kept.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::launch_evidence::LaunchEvidence;
use ai_usage_domain::text::cut;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_domain::usage_row::{LaunchMode, ModelSegment, TitleSource, TokenCounts};
use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::fields::{instant, object, object_in, text};
use super::graph::Graph;
use super::launches::{LaunchRecords, Launches};
use super::names::{Name, Names};
use super::record::{Content, Event, RecordReader};
use super::rounds::{self, Counted};
use super::sidecars::{Sidecars, is_agent};
use super::skills::{SkillReader, Skills};
use super::workplace::Workplace;

/// The later records of a transcript are only counted, and the Session is a lower bound.
const MAX_RECORDS: usize = 100_000;
/// The names of the types that are not known, which are told to the person.
pub const MAX_UNKNOWN_TYPES: usize = 8;
const MAX_TYPE_UNITS: usize = 64;

/// The types that Claude Code gives its records. Another one says that its format changed.
const KNOWN_TYPES: [&str; 36] = [
    "user",
    "assistant",
    "system",
    "ai-title",
    "pr-link",
    "mode",
    "last-prompt",
    "bridge-session",
    "permission-mode",
    "agent-name",
    "api-request",
    "api-request-blob",
    "api-request-shape",
    "artifact-autoreact-ledger",
    "artifact-comment-monitor",
    "atis-latch",
    "attachment",
    "cost-state",
    "custom-title",
    "data-flow-incomplete",
    "data-flow-records",
    "denial-counts",
    "derived-from",
    "failed",
    "file-history-delta",
    "file-history-snapshot",
    "fork-context-ref",
    "frame-link",
    "launched",
    "queue-operation",
    "relocated",
    "result",
    "session-owner",
    "started",
    "tools-used",
    "worktree-state",
];

/// What was read of one transcript.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Transcript {
    pub outcome: Outcome,
    /// Lines that hold no record, such as the last one while it is written.
    pub unreadable_lines: u64,
    pub oversized_lines: u64,
    /// Answers whose usage was left out, for it is no usage.
    pub refused_usages: u64,
    /// There were more records than are read.
    pub is_cut: bool,
    pub unknown_types: UnknownTypes,
    pub skills: Skills,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub enum Outcome {
    Session(Box<Session>),
    /// It was read whole, and nothing was asked.
    WithoutUsage,
    /// There is no Session in it, and there may have been one.
    #[default]
    Unknown,
}

/// The records of types that are not known. They change nothing else.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct UnknownTypes {
    pub records: u64,
    pub names: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Session {
    pub start: Instant,
    pub end: Instant,
    pub name: String,
    pub title_source: TitleSource,
    pub is_agent: bool,
    pub launch_mode: Option<LaunchMode>,
    pub parent: Option<String>,
    pub segments: Vec<ModelSegment>,
    pub tokens: Tokens,
    pub calls: usize,
    pub requests: usize,
    pub tools: usize,
    pub active_ms: Option<i64>,
    pub is_partial: bool,
    pub workplace: Workplace,
    pub codex_threads: Vec<String>,
    /// The Sessions that it started, by its own words.
    pub children: Vec<String>,
    /// The other ones that only the files beside it name.
    pub children_beside: Vec<String>,
    /// It may have started more of them.
    pub is_lineage_incomplete: bool,
    pub launches: LaunchEvidence,
}

/// [`TokenCounts`], which has no JSON.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Tokens {
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
}

impl Session {
    /// The model that did most of the work. Of those that did the same, it is the one that answered first.
    pub fn main_model(&self) -> &str {
        let work = |segment: &&ModelSegment| segment.tokens().total();
        let most = self.segments.iter().rev().max_by_key(work);
        most.map_or("unknown", |segment| &segment.model)
    }

    /// The tokens of its row, which are the ones of its models. Unlike `tokens` they leave out no answer, however large.
    pub(super) fn tokens_of_row(&self) -> u64 {
        let mut all = ModelSegment::empty(String::new());
        self.segments.iter().for_each(|segment| all.add(segment));
        all.tokens().total()
    }
}

impl Tokens {
    pub const fn counts(self) -> TokenCounts {
        TokenCounts {
            input: self.input,
            output: self.output,
            cache_read: self.cache_read,
            cache_write: self.cache_write,
        }
    }
}

/// Takes the lines of a transcript in their order.
pub(super) struct TranscriptReader<'a> {
    records: RecordReader<'a>,
    unreadable_lines: u64,
    /// The records so far, whose Session they are of or not.
    record_count: usize,
    /// The start of the file may repeat the Session that this one goes on from.
    is_in_copy: bool,
    /// The copy had a date, so the file is no empty one.
    has_dated_copy: bool,
    own: OwnRecords,
    skills: SkillReader,
}

/// What the Session wrote itself.
#[derive(Default)]
struct OwnRecords {
    count: usize,
    events: Vec<Event>,
    has_dates: bool,
    /// The records of a conversation that have no date.
    unplaced: u64,
    /// How the first record that says it was launched.
    entry_point: Option<String>,
    unknown_types: UnknownTypes,
}

/// What a record says of the copy at the start of a transcript.
enum Copied {
    /// It is of the copy, and so is all that comes before.
    Yes,
    /// It says nothing, and the copy may go on.
    Unsaid,
    No,
}

impl<'a> TranscriptReader<'a> {
    pub(super) fn new(session_id: &'a str, zone: &'a TimeZone) -> Self {
        Self {
            records: RecordReader {
                session_id,
                zone,
                names: Names::default(),
            },
            unreadable_lines: 0,
            record_count: 0,
            is_in_copy: true,
            has_dated_copy: false,
            own: OwnRecords::default(),
            skills: SkillReader::default(),
        }
    }

    pub(super) fn visit(&mut self, line: &str) {
        if line.is_empty() {
            return;
        }
        let Some(record) = object_in(line) else {
            self.unreadable_lines += 1;
            return;
        };
        let index = self.record_count;
        self.record_count += 1;
        if self.is_in_copy {
            match self.copied(&record) {
                Copied::Yes => {
                    self.has_dated_copy |= self.own.has_dates || self.date(&record).is_some();
                    self.own = OwnRecords::default();
                    self.skills = SkillReader::default();
                    // Only the records that are given up had them.
                    self.records.names = Names::default();
                    return;
                }
                Copied::Unsaid => {}
                Copied::No => self.is_in_copy = false,
            }
        }
        self.own.count += 1;
        if self.own.count <= MAX_RECORDS {
            self.add(&record, line);
            let RecordReader { session_id, zone, .. } = self.records;
            self.skills.visit(&record, index, session_id, zone);
        } else if self.is_in_copy {
            self.own.has_dates |= self.date(&record).is_some();
        }
    }

    fn date(&self, record: &Value) -> Option<Instant> {
        instant(record.get("timestamp"), self.records.zone)
    }

    /// Claude Code marks what it copies from another Session, or leaves the id of that one in it.
    fn copied(&self, record: &Value) -> Copied {
        const WITHOUT_SESSION: [&str; 4] = ["file-history-delta", "file-history-snapshot", "launched", "started"];
        if object(record, "forkedFrom").is_some() {
            return Copied::Yes;
        }
        let own_id = self.records.session_id;
        match record.get("sessionId") {
            None if text(record, "type").is_some_and(|name| WITHOUT_SESSION.contains(&name)) => Copied::Unsaid,
            // The records of an agent have the id of the Session that started it.
            Some(Value::String(id)) if id != own_id && !is_agent(own_id) => Copied::Yes,
            _ => Copied::No,
        }
    }

    fn add(&mut self, record: &Value, line: &str) {
        let own = &mut self.own;
        let type_name = text(record, "type");
        if let Some(unknown) = type_name.filter(|name| !KNOWN_TYPES.contains(name)) {
            own.unknown_types.records += 1;
            own.unknown_types.add_name(plain_type(unknown));
        }
        if own.entry_point.is_none() {
            own.entry_point = text(record, "entrypoint").map(str::to_owned);
        }
        if let Some(mut event) = self.records.event(record, line) {
            event.index = own.count - 1;
            own.has_dates = true;
            own.events.push(event);
        } else if matches!(type_name, None | Some("user" | "assistant")) {
            own.unplaced += 1;
        }
    }

    /// `oversized_lines` were never visited.
    pub(super) fn finish(self, oversized_lines: u64, sidecars: &Sidecars, order: &TextOrder) -> Transcript {
        self.finish_with(oversized_lines, sidecars, order, None)
    }

    pub(super) fn finish_with(
        self,
        oversized_lines: u64,
        sidecars: &Sidecars,
        order: &TextOrder,
        detail: Option<&mut rounds::detail::Detail>,
    ) -> Transcript {
        let Self {
            record_count,
            records,
            unreadable_lines,
            has_dated_copy,
            mut own,
            skills,
            ..
        } = self;
        let omitted = own.count.saturating_sub(MAX_RECORDS) as u64;
        let mut transcript = Transcript {
            outcome: Outcome::Unknown,
            unreadable_lines,
            oversized_lines,
            refused_usages: 0,
            is_cut: omitted > 0,
            unknown_types: std::mem::take(&mut own.unknown_types),
            skills: skills.finish(omitted > 0),
        };
        // Whatever could not be read may be an answer, and then the Session is not without usage.
        let is_whole = unreadable_lines == 0 && oversized_lines == 0 && omitted == 0 && own.unplaced == 0;
        // Records of the same date stay in the order of the file.
        own.events.sort_by_key(|event| event.at);
        let (Some(first), Some(last)) = (own.events.first(), own.events.last()) else {
            if has_dated_copy && is_whole {
                transcript.outcome = Outcome::WithoutUsage;
            }
            return transcript;
        };
        let (start, end) = (first.at, last.at);
        let graph = Graph::of(&own.events);
        let counted = rounds::count(&own.events, &graph);
        let Counted { requests, answers, .. } = &counted;
        transcript.refused_usages = answers.unreadable_usages;
        if answers.len() == 0 && *requests == 0 {
            if is_whole && answers.unreadable_usages == 0 && answers.without_usage == 0 {
                transcript.outcome = Outcome::WithoutUsage;
            }
            return transcript;
        }
        let (tokens, uncounted) = answers.tokens();
        transcript.refused_usages += uncounted;

        let RecordReader {
            session_id: id, names, ..
        } = records;
        let unread = unreadable_lines + oversized_lines + omitted + own.unplaced;
        let launches = LaunchRecords::of(&own.events, sidecars, &names);
        let mut detail = detail;
        if let Some(detail) = &mut detail {
            detail.capture(
                &counted,
                &own.events,
                &names,
                &graph,
                &launches,
                record_count - own.count,
            );
        }
        let launches = Launches::of(launches, &names, order);
        if let Some(detail) = detail {
            detail.omitted_threads = launches.omitted_threads;
        }
        let is_agent_file = is_agent(id);
        let is_agent = is_agent_file || own.events.iter().any(|event| event.is_sidechain);
        let last_name = |of: &dyn Fn(&Event) -> Option<Name>| own.events.iter().rev().find_map(of);
        let title = last_name(&|event| {
            if let Content::Title(title) = event.content {
                Some(title)
            } else {
                None
            }
        });
        let title = title.map(|title| names.owned(title));
        let title_source = match &title {
            Some(title) if !title.is_empty() => TitleSource::Ai,
            _ if is_agent => TitleSource::AgentRole,
            _ => TitleSource::Id,
        };
        let parent = last_name(&|event| event.other_session.filter(|_| is_agent_file));
        let entry_point = own.entry_point.filter(|_| !is_agent);
        let segments = answers.segments(&names);
        transcript.outcome = Outcome::Session(Box::new(Session {
            start,
            end,
            name: title.unwrap_or_else(|| {
                let kind = if is_agent { "subagent" } else { "claude" };
                format!("{kind} {}", cut(id, 8))
            }),
            title_source,
            is_agent,
            // A program that starts Claude Code gives its own name, which does not say how it did.
            launch_mode: match entry_point.as_deref() {
                Some("sdk-cli") => Some(LaunchMode::Exec),
                Some("cli") => Some(LaunchMode::Interactive),
                _ => None,
            },
            parent: parent.map(|parent| names.owned(parent)),
            segments,
            tokens: Tokens {
                input: tokens.input,
                output: tokens.output,
                cache_read: tokens.cache_read,
                cache_write: tokens.cache_write,
            },
            calls: answers.len(),
            requests: *requests,
            tools: answers.tools(),
            active_ms: counted.active_ms,
            is_partial: counted.is_partial || launches.omitted_threads > 0 || omitted > 0,
            workplace: Workplace::of(&own.events, is_agent_file, &names, order),
            is_lineage_incomplete: launches.is_incomplete,
            launches: launches.evidence(id, unread, &names),
            children: launches.children(),
            children_beside: launches.children_beside(),
            codex_threads: launches.codex_threads,
        }));
        transcript
    }
}

impl UnknownTypes {
    /// Adds the records of another transcript.
    pub(super) fn add(&mut self, other: &Self) {
        self.records += other.records;
        for name in &other.names {
            self.add_name(name.clone());
        }
    }

    fn add_name(&mut self, name: String) {
        if !name.is_empty() && self.names.len() < MAX_UNKNOWN_TYPES && !self.names.contains(&name) {
            self.names.push(name);
        }
    }
}

/// The name of a type without anything that a name does not need: it is shown to the person.
fn plain_type(name: &str) -> String {
    let is_plain = |unit: u8| unit.is_ascii_alphanumeric() || matches!(unit, b'.' | b'_' | b'-');
    let units = name
        .encode_utf16()
        .map(|unit| u8::try_from(unit).ok().filter(|unit| is_plain(*unit)));
    units
        .take(MAX_TYPE_UNITS)
        .map(|unit| char::from(unit.unwrap_or(b'-')))
        .collect()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use super::*;

    fn read(lines: &[&str], zone: &TimeZone) -> Transcript {
        let mut reader = TranscriptReader::new("session", zone);
        lines.iter().for_each(|line| reader.visit(line));
        reader.finish(0, &Sidecars::default(), &TextOrder::new().unwrap())
    }

    fn session(lines: &[&str], zone: &TimeZone) -> Session {
        match read(lines, zone).outcome {
            Outcome::Session(session) => *session,
            other @ (Outcome::WithoutUsage | Outcome::Unknown) => panic!("{other:?}"),
        }
    }

    const REQUEST: &str = r#"{"type":"user","uuid":"q","timestamp":"2026-08-20T10:00:00Z","message":{"role":"user","content":"Fix the login"}}"#;
    const ANSWER: &str = r#"{"type":"assistant","uuid":"a","parentUuid":"q","timestamp":"2026-08-20T10:00:09Z","message":{"id":"m","model":"claude-opus-4-8","usage":{"input_tokens":1,"output_tokens":2}}}"#;

    #[test]
    fn a_date_without_an_offset_is_the_one_of_this_place() {
        let local = REQUEST.replace("00Z", "00");
        let paris = TimeZone::get("Europe/Paris").unwrap();
        assert_eq!(session(&[&local], &paris).start.to_string(), "2026-08-20T08:00:00.000Z");
        assert_eq!(
            session(&[&local], &TimeZone::UTC).start.to_string(),
            "2026-08-20T10:00:00.000Z"
        );
    }

    /// The reference stops there, and with it the whole collection.
    #[test]
    fn a_turn_that_began_before_there_were_dates_only_makes_the_time_a_part() {
        let end = r#"{"type":"system","subtype":"turn_duration","uuid":"e","parentUuid":"a","timestamp":"2026-08-20T10:00:10Z","durationMs":9007199254740991}"#;
        let found = session(&[REQUEST, ANSWER, end], &TimeZone::UTC);
        assert_eq!((found.active_ms, found.is_partial), (None, true));
        assert_eq!(found.tokens.counts().output, 2);
    }

    #[test]
    fn a_copy_that_is_given_up_leaves_no_text() {
        let zone = TimeZone::UTC;
        let mut reader = TranscriptReader::new("session", &zone);
        reader.visit(r#"{"type":"file-history-snapshot","timestamp":"2026-08-20T10:00:00Z","cwd":"/a"}"#);
        let is_empty = |names: &mut Names| names.name("next") == Names::default().name("first");
        assert!(!is_empty(&mut reader.records.names));
        reader.visit(r#"{"type":"mode","sessionId":"other"}"#);
        assert!(is_empty(&mut reader.records.names));
    }

    /// The largest number stands for all that no counter holds, and no stored row may have it. The golden transcripts have
    /// the rounded sum in its place.
    #[test]
    fn answers_past_all_counters_make_no_small_number() {
        let most = ANSWER.replace("\"input_tokens\":1", "\"input_tokens\":9007199254740989");
        let answers: Vec<String> = (0..2049)
            .map(|index| most.replace("\"id\":\"m\"", &format!("\"id\":\"m{index}\"")))
            .collect();
        let lines: Vec<&str> = answers.iter().map(String::as_str).collect();
        let found = read(&lines, &TimeZone::UTC);
        assert_eq!(found.refused_usages, 2048);
        let Outcome::Session(session) = found.outcome else {
            panic!("no Session");
        };
        let segment = session.segments.first().unwrap();
        assert_eq!((segment.tok_in, segment.tok_out), (u64::MAX, 4098));
        assert_eq!(
            (segment.tokens().fresh(), segment.tokens().total()),
            (u64::MAX, u64::MAX)
        );
    }

    /// What the TypeScript application ranks two copies of these by, of which the second has one answer more.
    #[test]
    fn the_tokens_of_a_row_are_added_as_its_counters_are() {
        let answer = |id: &str, model: &str, input: u64, output: u64| {
            ANSWER
                .replace("\"id\":\"m\"", &format!("\"id\":\"{id}\""))
                .replace("opus-4-8", model)
                .replace("\"input_tokens\":1", &format!("\"input_tokens\":{input}"))
                .replace("\"output_tokens\":2", &format!("\"output_tokens\":{output}"))
        };
        let mut answers = vec![
            answer("one", "opus-4-8", 9_007_199_254_740_991, 0),
            answer("two", "opus-4-8", 0, 1),
            answer("three", "sonnet-5", 0, 1),
        ];
        let tokens = |answers: &[String]| {
            let lines: Vec<&str> = std::iter::once(REQUEST)
                .chain(answers.iter().map(String::as_str))
                .collect();
            session(&lines, &TimeZone::UTC).tokens_of_row()
        };
        assert_eq!(tokens(&answers), 9_007_199_254_740_992);
        answers.push(answer("four", "opus-4-8", 0, 1));
        assert_eq!(tokens(&answers), 9_007_199_254_740_994);
    }

    /// JSON can say it, and the golden transcripts cannot.
    #[test]
    fn a_counter_past_all_numbers_is_as_wrong_as_a_negative_one() {
        let [past, negative] = ["1e400", "-1"].map(|count| {
            let answer = ANSWER.replace("\"output_tokens\":2", &format!("\"output_tokens\":{count}"));
            read(&[REQUEST, &answer], &TimeZone::UTC)
        });
        assert_eq!(past.refused_usages, 1);
        assert_eq!(past, negative);
    }

    #[test]
    fn the_first_of_two_models_that_did_the_same_is_the_main_one() {
        let other = ANSWER
            .replace("\"id\":\"m\"", "\"id\":\"n\"")
            .replace("opus-4-8", "sonnet-5");
        let found = session(&[REQUEST, ANSWER, &other], &TimeZone::UTC);
        assert_eq!((found.main_model(), found.segments.len()), ("claude-opus-4-8", 2));
    }
}
