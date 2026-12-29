//! What one record of a transcript says, without the texts it holds.
//!
//! Claude Code writes a record for each block of an answer, each request and each result of a tool, and many of its own.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::text::{cut, single_spaced, trimmed};
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, TokenCounts};
use jiff::tz::TimeZone;
use serde_json::Value;

use super::fields::{
    blocks, count, count_or_zero, instant, is, is_object, is_true, is_truthy, object, object_in, some_text, text,
};
use super::names::{Name, Names};
use super::shell::{CodexCommand, codex_command, is_thread_id};
use crate::session_label;

/// The model of an answer that Claude Code gave by itself, at a limit or after a failure. Nothing was asked of a model.
const LOCAL_MODEL: &str = "<synthetic>";
/// In UTF-16 units: the name of an agent that a message is for.
const MAX_LABEL_UNITS: usize = 256;

/// A record with a date.
pub(super) struct Event {
    pub(super) index: usize,
    pub(super) at: Instant,
    pub(super) uuid: Option<Name>,
    pub(super) parent: Option<Name>,
    pub(super) type_name: Option<Name>,
    /// The request that the record belongs to, as Claude Code numbers them.
    pub(super) prompt_id: Option<Name>,
    pub(super) folder: Option<Name>,
    pub(super) branch: Branch,
    /// The Session that the record names, when it is another one than its file.
    pub(super) other_session: Option<Name>,
    pub(super) is_sidechain: bool,
    pub(super) content: Content,
}

pub(super) enum Branch {
    NotSaid,
    Named(Name),
    Unreadable,
}

pub(super) enum Content {
    /// What the person asked.
    Request {
        bytes: usize,
    },
    Results(Vec<ToolResult>),
    Answer {
        reply: Reply,
        launches: Vec<LaunchCall>,
    },
    /// How long Claude Code worked until then, when that is a duration.
    TurnEnd(Option<u64>),
    Title(Name),
    PullRequest(Option<PullRequest>),
    Other,
}

pub(super) struct ToolResult {
    pub(super) call: Name,
    pub(super) is_error: bool,
    /// The thread that a run of Codex says it started.
    pub(super) codex_thread: Option<Name>,
    pub(super) agent: Option<Name>,
    pub(super) workflow_run: Option<Name>,
}

/// A record of an answer. Claude Code writes several of them for one message, with the usage in each.
pub(super) enum Reply {
    Local,
    Malformed,
    Model(ModelReply),
}

pub(super) struct ModelReply {
    /// The message and its request, which the records of one answer share.
    pub(super) key: Option<(Name, Option<Name>)>,
    pub(super) model: Name,
    pub(super) usage: Usage,
    /// The calls of tools, with the id of each that has one.
    pub(super) tools: Vec<Option<Name>>,
}

pub(super) enum Usage {
    NotSaid,
    Unreadable,
    Counted(TokenCounts),
}

/// The call of a tool that may start another Session.
pub(super) struct LaunchCall {
    pub(super) label: Option<Name>,
    pub(super) agent_type: Option<Name>,
    pub(super) id: Option<Name>,
    pub(super) kind: LaunchKind,
}

pub(super) enum LaunchKind {
    Agent,
    /// Starts any number of agents.
    Workflow,
    /// For an agent that runs already.
    Message {
        to: Option<Name>,
    },
    /// A command, and what it says of Codex if it runs it.
    Command(Option<CodexCommand>),
}

pub(super) struct PullRequest {
    /// The Session of the file names it.
    pub(super) is_own: bool,
    pub(super) number: Option<u64>,
    pub(super) repository: Option<Name>,
    pub(super) url: Name,
}

/// Reads the records of one transcript.
pub(super) struct RecordReader<'a> {
    pub(super) session_id: &'a str,
    pub(super) zone: &'a TimeZone,
    pub(super) names: Names,
}

impl RecordReader<'_> {
    /// Of the `record` that `line` holds. `None` for one without a date.
    pub(super) fn event(&mut self, record: &Value, line: &str) -> Option<Event> {
        let at = instant(record.get("timestamp"), self.zone)?;
        let content = match text(record, "type") {
            Some("user") => self.of_user(record, line),
            Some("assistant") => self.of_assistant(record, line),
            Some("system") if is(record, "subtype", "turn_duration") => {
                Content::TurnEnd(record.get("durationMs").and_then(count).filter(|ms| *ms > 0))
            }
            Some("ai-title") => self.named(record, "aiTitle").map_or(Content::Other, Content::Title),
            Some("pr-link") => Content::PullRequest(self.pull_request(record)),
            _ => Content::Other,
        };
        Some(Event {
            index: 0,
            at,
            uuid: self.some_name(record, "uuid"),
            parent: self.some_name(record, "parentUuid"),
            type_name: self.type_name(record),
            prompt_id: self.some_name(record, "promptId"),
            folder: self.named(record, "cwd"),
            branch: match record.get("gitBranch") {
                None => Branch::NotSaid,
                Some(Value::String(branch)) => Branch::Named(self.names.name(branch)),
                Some(_) => Branch::Unreadable,
            },
            other_session: text(record, "sessionId")
                .filter(|id| *id != self.session_id)
                .map(|id| self.names.name(id)),
            is_sidechain: is_true(record, "isSidechain"),
            content,
        })
    }

    fn named(&mut self, record: &Value, member: &str) -> Option<Name> {
        text(record, member).map(|text| self.names.name(text))
    }

    /// As [`Self::named`], and none for a text without a character.
    fn some_name(&mut self, record: &Value, member: &str) -> Option<Name> {
        some_text(record, member).map(|text| self.names.name(text))
    }

    /// What a call or an agent is named by, in a record that `line` holds.
    fn id(&mut self, text: &str, line: &str) -> Name {
        // Of the few with this character, nearly none is in a line with a half elsewhere.
        let is_broken = text.contains('\u{fffd}') && json_input::has_half(line);
        self.names.name_of(text, is_broken)
    }

    fn type_name(&mut self, record: &Value) -> Option<Name> {
        match record.get("type")? {
            Value::Null => None,
            Value::String(name) => Some(self.names.name(name)),
            other @ (Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_)) => {
                Some(self.names.name(&stringify(other)))
            }
        }
    }

    fn of_user(&mut self, record: &Value, line: &str) -> Content {
        let Some(message) = object(record, "message") else {
            return Content::Other;
        };
        let has_results = blocks(message).iter().any(|block| is_block(block, "tool_result"));
        if has_results {
            return Content::Results(self.results(record, message, line));
        }
        let is_by_person = !is_true(record, "isMeta") && !is_true(record, "isSynthetic");
        let request = is_by_person.then(|| request(message)).flatten();
        request.map_or(Content::Other, |request| Content::Request { bytes: request.len() })
    }

    fn results(&mut self, record: &Value, message: &Value, line: &str) -> Vec<ToolResult> {
        let outcome = object(record, "toolUseResult");
        let agent = outcome.and_then(|outcome| some_text(outcome, "agentId"));
        let agent = agent.map(|agent| self.id(agent, line));
        let workflow_run = outcome.and_then(|outcome| self.some_name(outcome, "runId"));
        let results = blocks(message).iter().filter(|block| is_block(block, "tool_result"));
        results
            .filter_map(|block| {
                let thread = codex_thread(block.get("content"));
                Some(ToolResult {
                    call: self.id(text(block, "tool_use_id")?, line),
                    is_error: is_true(block, "is_error"),
                    codex_thread: thread.map(|thread| self.names.name(&thread)),
                    agent,
                    workflow_run,
                })
            })
            .collect()
    }

    fn of_assistant(&mut self, record: &Value, line: &str) -> Content {
        let Some(message) = object(record, "message") else {
            return Content::Answer {
                reply: Reply::Malformed,
                launches: Vec::new(),
            };
        };
        let calls = || blocks(message).iter().filter(|block| is_block(block, "tool_use"));
        let launches = calls().filter_map(|call| self.launch(call, line)).collect();
        let reply = if is(message, "model", LOCAL_MODEL) {
            Reply::Local
        } else {
            Reply::Model(ModelReply {
                key: self
                    .some_name(message, "id")
                    .map(|message| (message, self.some_name(record, "requestId"))),
                model: self.names.name(some_text(message, "model").unwrap_or("unknown")),
                usage: match message.get("usage") {
                    usage if !is_truthy(usage) => Usage::NotSaid,
                    usage => usage.and_then(tokens).map_or(Usage::Unreadable, Usage::Counted),
                },
                tools: calls()
                    .map(|call| some_text(call, "id").map(|id| self.id(id, line)))
                    .collect(),
            })
        };
        Content::Answer { reply, launches }
    }

    fn launch(&mut self, call: &Value, line: &str) -> Option<LaunchCall> {
        let input = object(call, "input");
        let kind = match text(call, "name")? {
            "Agent" | "Task" => LaunchKind::Agent,
            "Workflow" => LaunchKind::Workflow,
            "SendMessage" => {
                let to = input.and_then(|input| label(input, "to"));
                LaunchKind::Message {
                    to: to.map(|to| match to.is_broken {
                        true => self.names.name_of(&to.text, true),
                        false => self.id(&to.text, line),
                    }),
                }
            }
            "Bash" => {
                let command = input.and_then(|input| text(input, "command"));
                LaunchKind::Command(command.and_then(codex_command))
            }
            _ => return None,
        };
        let mut field = |key| input.and_then(|v| label(v, key)).map(|l| self.names.name(&l.text));
        let (label, agent_type) = match kind {
            LaunchKind::Command(_) => (None, None),
            LaunchKind::Message { .. } => (field("summary"), None),
            LaunchKind::Workflow => (field("description"), None),
            LaunchKind::Agent => (field("description"), field("subagent_type")),
        };
        Some(LaunchCall {
            label,
            agent_type,
            id: some_text(call, "id").map(|id| self.id(id, line)),
            kind,
        })
    }

    fn pull_request(&mut self, record: &Value) -> Option<PullRequest> {
        Some(PullRequest {
            url: self.named(record, "prUrl")?,
            is_own: record
                .get("sessionId")
                .is_none_or(|id| id.as_str() == Some(self.session_id)),
            number: record.get("prNumber").and_then(count).filter(|number| *number > 0),
            repository: self.named(record, "prRepository"),
        })
    }
}

fn is_block(block: &Value, kind: &str) -> bool {
    is_object(block) && is(block, "type", kind)
}

/// What the person typed, on one line. What a harness puts in their place is none of it.
pub(super) fn request(message: &Value) -> Option<String> {
    if message.get("role").is_some_and(|role| role != "user") {
        return None;
    }
    let usable = |text: &str| session_label::is_usable(text).then(|| single_spaced(text));
    match message.get("content")? {
        Value::String(text) => usable(text),
        Value::Array(blocks) => {
            let texts = blocks.iter().filter(|block| is_block(block, "text"));
            texts.filter_map(|block| text(block, "text")).find_map(usable)
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Object(_) => None,
    }
}

/// The counters of a message. `None` when one of them, or their sum, is no counter.
fn tokens(usage: &Value) -> Option<TokenCounts> {
    if !is_object(usage) {
        return None;
    }
    let tokens = TokenCounts {
        input: count_or_zero(usage, "input_tokens")?,
        output: count_or_zero(usage, "output_tokens")?,
        cache_read: count_or_zero(usage, "cache_read_input_tokens")?,
        cache_write: count_or_zero(usage, "cache_creation_input_tokens")?,
    };
    (total(&tokens) <= MAX_EXACT_INTEGER).then_some(tokens)
}

/// Every token of a message is counted once, in one of the four.
pub(super) const fn total(tokens: &TokenCounts) -> u64 {
    // Each one is below 2^53.
    tokens.input + tokens.output + tokens.cache_read + tokens.cache_write
}

/// A text that names something, without the blanks around it and not longer than a label.
pub(super) fn label(record: &Value, member: &str) -> Option<Label> {
    let whole = trimmed(text(record, member)?);
    let text = cut(whole, MAX_LABEL_UNITS);
    (!whole.is_empty()).then(|| Label {
        is_broken: !whole.starts_with(text.as_ref()),
        text: text.into_owned(),
    })
}

pub(super) struct Label {
    pub(super) text: String,
    /// It ends with the half of a character.
    pub(super) is_broken: bool,
}

/// The thread that Codex says it runs, in the first line of a result that says so.
fn codex_thread(content: Option<&Value>) -> Option<String> {
    match content? {
        Value::String(text) => thread_in(text),
        Value::Array(blocks) => {
            let texts = blocks.iter().filter(|block| is_block(block, "text"));
            texts.filter_map(|block| text(block, "text")).find_map(thread_in)
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Object(_) => None,
    }
}

fn thread_in(text: &str) -> Option<String> {
    text.split('\n').find_map(|line| {
        let line = trimmed(line);
        if let Some(id) = line.strip_prefix("session id:") {
            return thread_id(trimmed(id));
        }
        // A character may be written as its number. Without either, there is no need to read the line.
        let is_candidate = line.starts_with('{') && (line.contains("thread.started") || line.contains("\\u"));
        let event = is_candidate.then(|| object_in(line)).flatten()?;
        let started = is(&event, "type", "thread.started").then_some(&event)?;
        thread_id(self::text(started, "thread_id")?)
    })
}

fn thread_id(text: &str) -> Option<String> {
    is_thread_id(text).then(|| text.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bash_keeps_no_launch_labels() {
        let mut reader = RecordReader {
            session_id: "s",
            zone: &TimeZone::UTC,
            names: Names::default(),
        };
        let call = serde_json::json!({"name":"Bash","id":"b","input":{
            "command":"echo hi","description":"unused","subagent_type":"unused","summary":"unused"
        }});
        let Some(launch) = reader.launch(&call, "") else {
            panic!("expected a command")
        };
        assert!(launch.label.is_none() && launch.agent_type.is_none());
    }
}
