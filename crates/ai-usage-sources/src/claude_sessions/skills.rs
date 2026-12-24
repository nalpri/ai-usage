//! The Skills that a transcript says were invoked. The Rust counterpart of `extractClaudeSkillObservations` in
//! `packages/local-machine/src/claude-session-facts.ts`.
//!
//! Claude Code writes the call of the tool `Skill` in one record. Whether it worked, and the directory of the Skill, are in
//! the next ones. So a call waits for these, and the records come in the order of the file, whatever their dates.

use std::collections::{HashSet, VecDeque};
use std::rc::Rc;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::{MAX_OBSERVATIONS, Sighting, SkillObservation, Tier};
use ai_usage_domain::text::{is_blank, trimmed};
use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::fields::{blocks, instant, is, object, some_text, text};

/// How many records after a call may say what became of it.
const RECORDS_AFTER: usize = 3;
const DIRECTORY: &str = "Base directory for this skill:";

/// What a transcript says of Skills, whether there is a Session in it or not.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Skills {
    pub observations: Vec<SkillObservation>,
    /// Calls that make no sense. Then the format may have changed.
    pub rejected: u64,
    /// There may be more calls than were looked at.
    pub is_cut: bool,
}

/// Takes the records of a transcript in the order of the file.
#[derive(Default)]
pub(super) struct SkillReader {
    found: Skills,
    /// The oldest first.
    waiting: VecDeque<Calls>,
}

/// The calls of one record.
struct Calls {
    session_id: String,
    at: Option<Instant>,
    project_path: Option<String>,
    calls: Vec<Call>,
    /// What the records after it say.
    after: Vec<Rc<After>>,
}

struct Call {
    /// The id that Claude Code gave it.
    id: Option<String>,
    /// Its place in the transcript, for a call without an id.
    place: String,
    skill: Option<String>,
    has_arguments: bool,
}

/// What a record says of the calls before it.
struct After {
    /// The ids of the calls that it is about.
    calls: HashSet<String>,
    /// It names no call, so it may be about any.
    is_about_any: bool,
    has_succeeded: Option<bool>,
    directory: Option<String>,
}

impl SkillReader {
    /// `index` is the place of the record among all those of the file.
    pub(super) fn visit(&mut self, record: &Value, index: usize, session_id: &str, zone: &TimeZone) {
        if self.found.is_cut {
            return;
        }
        if !self.waiting.is_empty() {
            let after = Rc::new(After::of(record));
            for calls in &mut self.waiting {
                calls.after.push(Rc::clone(&after));
            }
        }
        let is_heard = self
            .waiting
            .front()
            .is_some_and(|calls| calls.after.len() == RECORDS_AFTER);
        if let Some(calls) = is_heard.then(|| self.waiting.pop_front()).flatten() {
            self.settle(&calls);
        }
        self.waiting.extend(Calls::of(record, index, session_id, zone));
    }

    /// `is_cut` says that not every record was visited.
    pub(super) fn finish(mut self, is_cut: bool) -> Skills {
        while let Some(calls) = self.waiting.pop_front() {
            self.settle(&calls);
        }
        self.found.is_cut |= is_cut;
        self.found
    }

    fn settle(&mut self, calls: &Calls) {
        for call in &calls.calls {
            if self.found.is_cut || self.found.observations.len() == MAX_OBSERVATIONS {
                self.found.is_cut = true;
                return;
            }
            match calls.observation(call) {
                Some(observation) => self.found.observations.push(observation),
                None => self.found.rejected += 1,
            }
        }
    }
}

impl Calls {
    /// `None` for a record without any.
    fn of(record: &Value, index: usize, session_id: &str, zone: &TimeZone) -> Option<Self> {
        let blocks = blocks(object(record, "message")?).iter().enumerate();
        let calls: Vec<Call> = blocks
            .filter(|(_, block)| is(block, "type", "tool_use") && is(block, "name", "Skill"))
            .map(|(place, block)| {
                let input = object(block, "input");
                let said = |name| input.and_then(|input| text(input, name));
                Call {
                    id: some_text(block, "id").map(str::to_owned),
                    place: format!("record-{index}-block-{place}"),
                    skill: said("skill").or_else(|| said("name")).map(str::to_owned),
                    has_arguments: said("args").is_some_and(|arguments| !trimmed(arguments).is_empty()),
                }
            })
            .collect();
        (!calls.is_empty()).then(|| Self {
            session_id: text(record, "sessionId").unwrap_or(session_id).to_owned(),
            at: instant(record.get("timestamp").filter(|date| date.is_string()), zone),
            project_path: text(record, "cwd").map(str::to_owned),
            calls,
            after: Vec::with_capacity(RECORDS_AFTER),
        })
    }

    fn observation(&self, call: &Call) -> Option<SkillObservation> {
        let id = call.id.as_deref();
        let about = || self.after.iter().filter(|after| after.is_about(id));
        let sighting = Sighting {
            session_id: &self.session_id,
            tier: Tier::Declared,
            key: id.unwrap_or(&call.place),
            skill: call.skill.as_deref()?,
            at: self.at?,
            project_path: self.project_path.as_deref(),
            resolved_path: about().find_map(|after| after.directory.as_deref()),
            has_arguments: Some(call.has_arguments),
            has_succeeded: about().find_map(|after| after.has_succeeded),
        };
        sighting.observation()
    }
}

impl After {
    fn of(record: &Value) -> Self {
        let content = object(record, "message").and_then(|message| message.get("content")?.as_array());
        let blocks = || content.into_iter().flatten();
        let source = text(record, "sourceToolUseID");
        let named = [source, text(record, "sourceToolAssistantUUID")];
        let named = named.into_iter().flatten();
        Self {
            calls: named
                .chain(blocks().filter_map(|block| text(block, "tool_use_id")))
                .map(str::to_owned)
                .collect(),
            is_about_any: content.is_none() && record.get("sourceToolUseID").is_none(),
            has_succeeded: object(record, "toolUseResult").and_then(|result| result.get("success")?.as_bool()),
            directory: blocks()
                .filter(|block| is(block, "type", "text"))
                .find_map(|block| directory_in(text(block, "text")?))
                .map(str::to_owned),
        }
    }

    /// Without an id, a call can only be known by its place, and these records come right after it.
    fn is_about(&self, call: Option<&str>) -> bool {
        call.is_none_or(|id| self.is_about_any || self.calls.contains(id))
    }
}

/// The directory of a Skill, which Claude Code names on a line of the text that it gives to the model.
fn directory_in(text: &str) -> Option<&str> {
    // The characters that end a line in JavaScript.
    let mut lines = text.split(['\n', '\r', '\u{2028}', '\u{2029}']);
    lines.find_map(|line| {
        let directory = line.strip_prefix(DIRECTORY)?.trim_start_matches([' ', '\t']);
        (!directory.is_empty() && !directory.starts_with(is_blank)).then(|| trimmed(directory))
    })
}
