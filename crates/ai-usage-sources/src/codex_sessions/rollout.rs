//! Reads the records of one history file of Codex, one after the other, into its [`CodexSession`].
//!
//! A file holds more than the work of its Session. A Session that was started or forked from another one begins with a
//! copy of what came before, under the dates of the copy, and its counters go on from the ones of the other. What is
//! counted here is what a task of this very Session did, as far as the records prove it, and `is_partial` tells when they
//! do not.

mod gate;
mod tasks;
mod tokens;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use jiff::tz::TimeZone;
use serde_json::Value;

use self::gate::{Beginning, Record};
use self::tasks::{Interval, OpenTasks, Task};
use self::tokens::{Counter, Pending, PendingResponse};
use super::fields::{instant, is, is_name, is_number, is_object, object, text};
use super::origin::{Subagent, reviewed_session};
use super::session::{CodexSession, Phase, SubagentKind, UNNAMED_MODEL};
use super::session_analysis::codex::Capture;
use super::skills::SkillReader;
use super::work::WorkObserver;
use crate::session_label::{derived_label, is_usable};
use crate::session_vcs;

const MAX_PHASES: usize = 256;
/// The types that are told by name, of the records that this reader does not know.
pub(super) const MAX_UNKNOWN_TYPES: usize = 8;

pub(super) struct RolloutReader<'zone> {
    /// Of the dates without an offset.
    zone: &'zone TimeZone,
    pub(super) detail: Option<&'zone mut Capture>,
    session: CodexSession,
    work: WorkObserver,
    skills: SkillReader,
    records: u64,
    /// The model and the effort that answer now.
    current: Effort,
    tasks: OpenTasks,
    intervals: Vec<Interval>,
    pub(super) activity: Option<&'zone mut dyn FnMut(i64, i64)>,
    /// From the start of the first task that did something to the end of the last one.
    task_start: Option<Instant>,
    task_end: Option<Instant>,
    /// `None` for a Session that a person started.
    child: Option<Child>,
    previous: Option<Counter>,
    /// The largest counter, for a file without a task that its work can be told for.
    largest: Option<(Instant, Counter)>,
    has_counter_in_task: bool,
    /// The last response, until the next record tells whether it was the one of a compaction.
    pending_response: Option<PendingResponse>,
    compactions: tokens::Compactions,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
struct Effort {
    model: String,
    effort: Option<String>,
}

impl Effort {
    /// `None` when one of the names is none.
    fn read(model: &str, context: &Value) -> Option<Self> {
        let effort = text(context, "effort").or_else(|| text(context, "reasoning_effort"));
        let are_names = is_name(model) && effort.is_none_or(is_name);
        are_names.then(|| Self {
            model: model.to_owned(),
            effort: effort.map(str::to_owned),
        })
    }
}

/// What the beginning of a record says of the rest.
#[derive(Clone, Copy)]
struct Signs {
    is_tool_call: bool,
    is_skill_list: bool,
}

/// A Session that another one started, or that goes on from another one.
struct Child {
    born: Instant,
    /// Its file begins with records of the other Session.
    has_inherited_records: bool,
    /// The task that the counters are for.
    counted_task: Option<String>,
    pending: Option<Pending>,
}

impl<'zone> RolloutReader<'zone> {
    pub(super) fn new(zone: &'zone TimeZone) -> Self {
        Self {
            zone,
            detail: None,
            session: CodexSession {
                model: UNNAMED_MODEL.to_owned(),
                ..CodexSession::default()
            },
            work: WorkObserver::default(),
            skills: SkillReader::default(),
            records: 0,
            current: Effort {
                model: UNNAMED_MODEL.to_owned(),
                effort: None,
            },
            tasks: OpenTasks::default(),
            intervals: Vec::new(),
            activity: None,
            task_start: None,
            task_end: None,
            child: None,
            previous: None,
            largest: None,
            has_counter_in_task: false,
            pending_response: None,
            compactions: tokens::Compactions::default(),
        }
    }

    /// Most records say nothing that is collected, and are dropped by their beginning: to parse them all would take most
    /// of the time of a collection.
    pub(super) fn visit(&mut self, line: &str) {
        if line.is_empty() {
            return;
        }
        self.records += 1;
        let beginning = Beginning::of(line);
        match beginning.record(line, self.pending_response.is_some(), &self.work) {
            Record::Response => self.pending_response = Some(PendingResponse::new(line)),
            Record::Known => {}
            Record::Unknown(name) => self.count_unknown(name),
            Record::Read => {
                let signs = Signs {
                    is_tool_call: beginning.is_tool_call(),
                    is_skill_list: beginning.is_skill_list(line),
                };
                match json_input::from_str::<Value>(line) {
                    Ok(event) if is_object(&event) => self.visit_event(&event, signs),
                    _ => {
                        self.pending_response = None;
                        self.session.unreadable_records += 1;
                        self.skills.miss_line(signs.is_tool_call, signs.is_skill_list);
                    }
                }
            }
        }
    }

    pub(super) fn finish(mut self, oversized_records: u64) -> CodexSession {
        self.settle_pending(None, None);
        if self.child.is_some() && self.session.has_usage && self.session.phases.is_empty() {
            self.session.is_partial = true;
        }
        if self.child.is_none()
            && !self.has_counter_in_task
            && let Some((at, counter)) = self.largest
        {
            self.add_tokens(counter.tokens(), at);
        }
        if self.session.models.is_empty() {
            self.add_model(self.current.model.clone());
        }
        for mut task in std::mem::take(&mut self.tasks).into_unfinished() {
            self.session.is_partial = true;
            self.settle_title(&mut task);
            let seen = task.seen;
            self.finish_turn(&mut task, seen, true);
            self.interval(Interval {
                start: task.start,
                end: task.seen,
            });
            self.task_end = self.task_end.max(Some(task.seen));
        }
        let mut session = self.session;
        session.start = self.task_start.or(session.start);
        session.end = self.task_end.or(session.end);
        session.model = dominant_model(&session);
        session.active_ms = tasks::covered_ms(self.intervals);
        session.oversized_records = oversized_records;
        session.work = self.work.finish();
        session.skills = self.skills.finish(session.id.as_deref(), session.directory.as_deref());
        session
    }

    fn interval(&mut self, span: Interval) {
        if let Some(visit) = &mut self.activity {
            visit(span.start.ms(), span.end.ms());
        } else {
            self.intervals.push(span);
        }
    }

    fn count_unknown(&mut self, name: Option<&str>) {
        self.session.unknown_records += 1;
        let types = &mut self.session.unknown_types;
        if let Some(name) = name
            && types.len() < MAX_UNKNOWN_TYPES
            && !types.iter().any(|known| known == name)
        {
            types.push(name.to_owned());
        }
    }

    fn visit_event(&mut self, event: &Value, signs: Signs) {
        let payload = object(event, "payload").unwrap_or(&Value::Null);
        let Some(at) = instant(event.get("timestamp"), self.zone) else {
            self.pending_response = None;
            self.session.unreadable_records += 1;
            let is_owned = self.owns_work(payload);
            self.work.visit_undated(event, is_owned);
            self.visit_skills(payload, signs, None);
            return;
        };
        if is(event, "type", "compacted") {
            self.visit_compaction(payload, at);
            return;
        }
        let kind = payload.get("type").and_then(Value::as_str).unwrap_or_default();
        let is_context = is(event, "type", "turn_context");
        if is_context || matches!(kind, "token_count" | "task_started") {
            self.pending_response = None;
        }
        let model = payload.get("model").and_then(Value::as_str).filter(|_| is_context);
        let effort = model.map(|model| Effort::read(model, payload));
        if effort == Some(None) {
            self.session.unreadable_records += 1;
            return;
        }
        let session = &mut self.session;
        session.start = Some(session.start.map_or(at, |start| start.min(at)));
        session.end = session.end.max(Some(at));
        if signs.is_tool_call {
            self.visit_tool_call(payload, at);
        }
        self.visit_skills(payload, signs, Some(at));
        if self.session.id.is_none()
            && is(event, "type", "session_meta")
            && let Some(id) = text(payload, "id")
        {
            self.begin_session(id, payload, at);
        }
        if let Some(effort) = effort.flatten() {
            self.visit_context(effort, payload, at);
        }
        let is_owned = self.owns_work(payload);
        self.work.visit(event, payload, at, is_owned);
        self.visit_request(payload, at);
        match kind {
            "task_started" => self.start_task(payload, at),
            "task_complete" | "turn_aborted" => self.end_task(payload, at),
            "token_count" => self.visit_counter(payload, at),
            _ => {}
        }
    }

    fn begin_session(&mut self, id: &str, meta: &Value, at: Instant) {
        let forked_from = ["forked_from_id", "forked_from", "forked_from_thread_id"]
            .into_iter()
            .find_map(|name| text(meta, name));
        let subagent = Subagent::read(meta.get("source"));
        let is_child = subagent.is_some()
            || is(meta, "thread_source", "subagent")
            || text(meta, "parent_thread_id").is_some()
            || forked_from.is_some();
        self.child = is_child.then(|| Child {
            born: meta
                .get("timestamp")
                .filter(|timestamp| timestamp.is_string())
                .and_then(|timestamp| instant(Some(timestamp), self.zone))
                .unwrap_or(at),
            has_inherited_records: forked_from.is_some()
                || meta.get("subagent_history_start_ordinal").is_some_and(is_number),
            counted_task: None,
            pending: None,
        });
        let written = |name| meta.get(name).and_then(Value::as_str).map(str::to_owned);
        let session = &mut self.session;
        session.id = Some(id.to_owned());
        session.directory = written("cwd");
        session.vcs = object(meta, "git").map(|git| session_vcs::recorded(git, at));
        session.thread_source = written("thread_source");
        session.launched_from = written("source");
        let Some(subagent) = subagent else {
            return;
        };
        session.subagent = Some(subagent.kind);
        match subagent.kind {
            SubagentKind::Worker => {
                session.parent = subagent.parent;
                session.agent_name = subagent.name;
            }
            SubagentKind::Guardian | SubagentKind::Review => {
                session.reviewed = text(meta, "parent_thread_id").map(str::to_owned);
            }
        }
    }

    fn visit_context(&mut self, effort: Effort, context: &Value, at: Instant) {
        let turn = text(context, "turn_id");
        let task = self.tasks.position(turn);
        if let Some(child) = &mut self.child {
            let id = task.and_then(|task| self.tasks.get(task)).map(|task| task.id.as_str());
            child.counted_task = turn.or(id).map(str::to_owned);
            if let (None, Some(turn)) = (task, turn) {
                // Codex may leave out the start of a task. Its counters wait for the end to say when it was.
                if child.pending.as_ref().is_none_or(|pending| pending.task != turn) {
                    self.settle_pending(None, None);
                    if let Some(child) = &mut self.child {
                        child.pending = Some(Pending::new(turn));
                    }
                }
                self.current = effort.clone();
            }
        }
        let Some(task) = task
            .and_then(|task| self.tasks.get_mut(task))
            .filter(|task| !task.is_replayed)
        else {
            return;
        };
        self.current = effort;
        if !task.has_context {
            task.has_context = true;
            self.session.turns += 1;
            self.task_start = Some(self.task_start.map_or(task.start, |start| start.min(task.start)));
        }
        task.seen = task.seen.max(at);
        task.effort.clone_from(&self.current);
        self.add_model(self.current.model.clone());
        self.phase_at(at, None, None);
    }

    fn visit_tool_call(&mut self, payload: &Value, at: Instant) {
        if let Some(task) = self.task_of(payload)
            && task.has_context
        {
            task.seen = task.seen.max(at);
            if let Some(detail) = &mut task.detail {
                detail.tools += 1;
            }
            self.session.tools += 1;
        }
    }

    fn visit_skills(&mut self, payload: &Value, signs: Signs, at: Option<Instant>) {
        if signs.is_tool_call {
            self.skills.visit_call(payload, at);
        }
        if signs.is_skill_list {
            self.skills.visit_list(payload, at);
        }
    }

    /// What the person wrote. Codex writes it twice, and the event is the one to believe when there is one.
    fn visit_request(&mut self, payload: &Value, at: Instant) {
        let is_event = is(payload, "type", "user_message");
        let written = if is_event {
            text(payload, "message")
                .or_else(|| text(payload, "text"))
                .or_else(|| first_text(payload.get("content")))
        } else if is(payload, "type", "message") && is(payload, "role", "user") {
            first_text(payload.get("content"))
        } else {
            None
        };
        let Some(written) = written.filter(|written| !written.is_empty()) else {
            return;
        };
        if self.session.subagent == Some(SubagentKind::Guardian) && self.session.reviewed.is_none() {
            self.session.reviewed = reviewed_session(written).map(str::to_owned);
        }
        let has_title = self.session.title.is_some();
        let Some(task) = self
            .tasks
            .position(turn_of(payload))
            .and_then(|i| self.tasks.get_mut(i))
            .filter(|task| task.has_context)
        else {
            return;
        };
        task.seen = task.seen.max(at);
        if let (Some(capture), Some(turn)) = (&mut self.detail, &mut task.detail) {
            capture.request(turn, written, at, is_event, task.has_request_event);
        }
        let title = || {
            Some(written)
                .filter(|written| !has_title && is_usable(written))
                .and_then(derived_label)
        };
        if is_event {
            task.has_request_event = true;
            task.title = None;
            let title = title();
            self.session.title = self.session.title.take().or(title);
        } else if !task.has_request_event {
            task.title = title();
        }
    }

    fn finish_turn(&mut self, task: &mut Task, end: Instant, open: bool) {
        if let (Some(capture), Some(turn)) = (&mut self.detail, task.detail.take()) {
            capture.finish(
                turn,
                task.start,
                end,
                &task.effort.model,
                task.effort.effort.as_deref(),
                open,
            );
        }
    }

    fn settle_title(&mut self, task: &mut Task) {
        let title = task.title.take();
        self.session.title = self.session.title.take().or(title);
    }

    /// The task that a record names, or the one that runs.
    fn task_of(&mut self, payload: &Value) -> Option<&mut Task> {
        let task = self.tasks.position(turn_of(payload))?;
        self.tasks.get_mut(task)
    }

    fn owns_work(&self, payload: &Value) -> bool {
        self.child.is_none()
            || self
                .tasks
                .position(turn_of(payload))
                .and_then(|task| self.tasks.get(task))
                .is_some_and(|task| task.has_context && !task.is_replayed)
    }

    fn add_model(&mut self, model: String) {
        let models = &mut self.session.models;
        if models.len() < MAX_PHASES && !models.contains(&model) {
            models.push(model);
        }
    }

    fn refuse_counter(&mut self, at: Instant) {
        self.session.refused_counters += 1;
        self.session.last_refused_at = self.session.last_refused_at.max(Some(at));
    }
}

fn turn_of(payload: &Value) -> Option<&str> {
    text(payload.get("internal_chat_message_metadata_passthrough")?, "turn_id")
}

/// The first of the texts that a message is made of.
fn first_text(content: Option<&Value>) -> Option<&str> {
    match content? {
        Value::String(written) => Some(written),
        Value::Array(parts) => parts
            .iter()
            .find_map(|part| text(part, "text").or_else(|| text(part, "input_text"))),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Object(_) => None,
    }
}

/// The first of the models that used the most tokens.
fn dominant_model(session: &CodexSession) -> String {
    let used = |model: &str| -> u64 {
        let phases = session.phases.iter().filter(|phase| phase.model == model);
        phases.fold(0, |sum, phase| sum.saturating_add(phase.tokens.total()))
    };
    let mut dominant: Option<(&String, u64)> = None;
    for model in &session.models {
        let tokens = used(model);
        if dominant.is_none_or(|(_, most)| tokens > most) {
            dominant = Some((model, tokens));
        }
    }
    dominant.map_or(&session.model, |(model, _)| model).clone()
}
