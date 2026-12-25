//! What a record is, from its first characters.

use std::borrow::Cow;

use ai_usage_domain::text::cut;

use super::super::fields::{is, object_in};
use super::super::skills::HEADING;
use super::super::work::WorkObserver;

const BEGINNING_UNITS: usize = 300;
const RESPONSE: &str = "token_usage_record";
const COMPACTION: &str = "compacted";
/// Agents that write to each other, and the state of the Session, have no usage. The others are read.
const KNOWN: [&str; 8] = [
    "response_item",
    "event_msg",
    "turn_context",
    RESPONSE,
    "inter_agent_communication_metadata",
    "world_state",
    "session_meta",
    COMPACTION,
];
const READ: [&str; 9] = [
    "token_count",
    "session_meta",
    "turn_context",
    "task_started",
    "task_complete",
    "turn_aborted",
    "user_message",
    r#""role":"user""#,
    r#""role": "user""#,
];
const TOOL_CALLS: [&str; 4] = [
    r#""type":"function_call""#,
    r#""type":"custom_tool_call""#,
    r#""type":"web_search_call""#,
    r#""type":"tool_search_call""#,
];
const FROM_DEVELOPER: [&str; 2] = [r#""role":"developer""#, r#""role": "developer""#];

pub(super) enum Record<'a> {
    Read,
    /// The usage of one response. Codex repeats it in a counter, unless the response was a compaction.
    Response,
    /// Nothing that is collected.
    Known,
    /// A type that this reader does not know, with its name if it can be read.
    Unknown(Option<&'a str>),
}

pub(super) struct Beginning<'a>(Cow<'a, str>);

impl<'a> Beginning<'a> {
    pub(super) fn of(line: &'a str) -> Self {
        Self(cut(line, BEGINNING_UNITS))
    }

    pub(super) fn is_tool_call(&self) -> bool {
        self.has_one_of(&TOOL_CALLS)
    }

    /// The list of Skills that Codex gives the model.
    pub(super) fn is_skill_list(&self, line: &str) -> bool {
        self.has_one_of(&FROM_DEVELOPER) && line.contains(HEADING)
    }

    pub(super) fn record(&self, line: &str, has_pending_response: bool, work: &WorkObserver) -> Record<'_> {
        let is_response = self.0.contains(r#""token_usage_record""#)
            && match self.record_type() {
                Some(name) => name == RESPONSE,
                None => object_in(line).is_some_and(|record| is(&record, "type", RESPONSE)),
            };
        if is_response {
            return Record::Response;
        }
        let may_be_compaction = self.0.contains(r#""compacted""#);
        let is_read = self.has_one_of(&READ)
            || (has_pending_response && may_be_compaction)
            || self.is_tool_call()
            || self.is_skill_list(line)
            || work.awaits(&self.0);
        if !is_read {
            return match self.record_type() {
                Some(name) if KNOWN.contains(&name) => Record::Known,
                name => Record::Unknown(name),
            };
        }
        // The history that a compaction leaves holds requests and tool calls, which were read before.
        if !has_pending_response && may_be_compaction && self.record_type() == Some(COMPACTION) {
            return Record::Known;
        }
        Record::Read
    }

    /// The type, when the record begins as Codex writes it: `{"timestamp":"…","ordinal":1,"type":"…"`, and often without
    /// the second member.
    fn record_type(&self) -> Option<&str> {
        let (_, rest) = self.0.strip_prefix(r#"{"timestamp":""#)?.split_once('"')?;
        let rest = rest.strip_prefix(',')?;
        let rest = match rest.strip_prefix(r#""ordinal":"#) {
            None => rest,
            Some(ordinal) => {
                let (digits, rest) = ordinal.split_once(',')?;
                let is_ordinal = (1..=16).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit());
                is_ordinal.then_some(rest)?
            }
        };
        let (name, _) = rest.strip_prefix(r#""type":""#)?.split_once('"')?;
        let is_name = (1..=64).contains(&name.len())
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
        is_name.then_some(name)
    }

    fn has_one_of(&self, words: &[&str]) -> bool {
        words.iter().any(|word| self.0.contains(word))
    }
}
