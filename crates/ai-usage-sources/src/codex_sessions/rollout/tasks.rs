//! The tasks of a Session: what Codex does between a request and its answer.

use ai_usage_domain::instant::Instant;
use serde_json::Value;

use super::super::fields::{count, instant_of_seconds, text};
use super::{Effort, RolloutReader};

const MAX_OPEN_TASKS: usize = 1024;
/// Codex writes the start of a task in whole seconds, and its events a little later. One that began longer than this
/// before its Session is a copy.
pub(super) const REPLAY_LAG_MS: i64 = 2000;

pub(super) struct Task {
    pub(super) detail: Option<Box<super::super::session_analysis::codex::Turn>>,
    pub(super) id: String,
    pub(super) start: Instant,
    /// The last sign of it.
    pub(super) seen: Instant,
    pub(super) effort: Effort,
    /// Codex gave it a model, so it is one that did something.
    pub(super) has_context: bool,
    /// A copy of a task of another Session.
    pub(super) is_replayed: bool,
    pub(super) has_request_event: bool,
    /// From the request, until an event says it better.
    pub(super) title: Option<String>,
}

/// The oldest first.
#[derive(Default)]
pub(super) struct OpenTasks(Vec<Task>);

impl OpenTasks {
    /// The task with this name, or the last one that is no copy.
    pub(super) fn position(&self, id: Option<&str>) -> Option<usize> {
        match id {
            Some(id) => self.0.iter().position(|task| task.id == id),
            None => self.0.iter().rposition(|task| !task.is_replayed),
        }
    }

    pub(super) fn get(&self, position: usize) -> Option<&Task> {
        self.0.get(position)
    }

    pub(super) fn get_mut(&mut self, position: usize) -> Option<&mut Task> {
        self.0.get_mut(position)
    }

    pub(super) fn latest(&self) -> Option<&Task> {
        self.get(self.position(None)?)
    }

    pub(super) fn into_unfinished(self) -> impl Iterator<Item = Task> {
        self.0.into_iter().filter(|task| task.has_context && !task.is_replayed)
    }

    /// When there are too many, takes the place of the oldest that did nothing. When all did something, the task is not
    /// followed.
    fn open(&mut self, task: Task) {
        if let Some(same) = self.0.iter_mut().find(|other| other.id == task.id) {
            *same = task;
            return;
        }
        if self.0.len() >= MAX_OPEN_TASKS {
            let Some(idle) = self.0.iter().position(|task| !task.has_context) else {
                return;
            };
            self.0.remove(idle);
        }
        self.0.push(task);
    }
}

pub(super) struct Interval {
    pub(super) start: Instant,
    pub(super) end: Instant,
}

/// The time that the intervals cover, where they overlap only once.
pub(super) fn covered_ms(mut intervals: Vec<Interval>) -> i64 {
    intervals.sort_by_key(|interval| interval.start);
    let length = |interval: Option<Interval>| interval.map_or(0, |interval| interval.end.ms() - interval.start.ms());
    let mut covered = 0;
    let mut current: Option<Interval> = None;
    for interval in intervals {
        match &mut current {
            Some(current) if interval.start <= current.end => current.end = current.end.max(interval.end),
            _ => covered += length(current.replace(interval)),
        }
    }
    covered + length(current)
}

impl RolloutReader<'_> {
    pub(super) fn start_task(&mut self, payload: &Value, at: Instant) {
        let id = text(payload, "turn_id").map_or_else(|| format!("turn-{}", self.records), str::to_owned);
        if is_numbered(&id, "external-import-turn-") {
            self.session.imported_tasks += 1;
            return;
        }
        let recorded = instant_of_seconds(payload.get("started_at"));
        let is_replayed = self.is_replayed(&id, recorded, at);
        let start = recorded.unwrap_or(at);
        self.tasks.open(Task {
            detail: self.detail.as_ref().map(|_| Box::default()),
            id,
            start,
            seen: start.max(at),
            effort: self.current.clone(),
            has_context: false,
            is_replayed,
            has_request_event: false,
            title: None,
        });
    }

    /// Whether the task that starts is a copy of one of another Session.
    fn is_replayed(&mut self, id: &str, recorded: Option<Instant>, at: Instant) -> bool {
        let is_long_before = |began: Instant, seen: Instant| {
            recorded.is_some_and(|recorded| recorded < began && seen.ms() - recorded.ms() > REPLAY_LAG_MS)
        };
        // Codex puts the records that it copies in tasks that never were.
        let is_made_up = is_numbered(id, "rollout-");
        if let Some(child) = self.child.as_mut().filter(|_| !is_made_up) {
            child.counted_task = Some(id.to_owned());
            let is_pending = child.pending.as_ref().is_some_and(|pending| pending.task == id);
            self.settle_pending(recorded.filter(|_| is_pending), None);
        }
        let is_replayed = match &mut self.child {
            None => self.session.start.is_some_and(|start| is_long_before(start, at)),
            Some(child) => {
                let is_unclear = child.has_inherited_records && recorded.is_none();
                self.session.is_partial |= is_unclear;
                let is_replayed = is_made_up || is_unclear || is_long_before(child.born, child.born);
                child.has_inherited_records |= is_replayed;
                is_replayed
            }
        };
        // Only a Session that says whom it works for has copied tasks for a reason that is known.
        let is_explained = self.session.parent.is_some() || self.session.thread_source.as_deref() == Some("subagent");
        self.session.is_partial |= is_replayed && !is_explained;
        is_replayed
    }

    pub(super) fn end_task(&mut self, payload: &Value, at: Instant) {
        let id = text(payload, "turn_id");
        let completed = instant_of_seconds(payload.get("completed_at"));
        let duration = count(payload.get("duration_ms")).and_then(|duration| i64::try_from(duration).ok());
        if let (Some(child), Some(id)) = (&mut self.child, id) {
            if child.counted_task.as_deref() == Some(id) {
                child.counted_task = None;
            }
            if child.pending.as_ref().is_some_and(|pending| pending.task == id) {
                let measured = || Instant::from_ms(completed?.ms().checked_sub(duration?)?);
                let start = instant_of_seconds(payload.get("started_at")).or_else(measured);
                // In JavaScript an invalid Date still takes precedence over the completion as evidence of replay.
                let invalid_start = start.is_none() && completed.is_some() && duration.is_some();
                self.settle_pending(start, completed.filter(|_| !invalid_start));
            }
        }
        let end = completed.unwrap_or(at);
        let is_ended = |position: &usize| self.tasks.get(*position).is_some_and(|task| end >= task.start);
        let Some(position) = self.tasks.position(id).filter(is_ended) else {
            return;
        };
        let mut task = self.tasks.0.remove(position);
        if !task.has_context {
            return;
        }
        self.settle_title(&mut task);
        let measured = duration.and_then(|duration| Instant::from_ms(task.start.ms().checked_add(duration)?));
        let until = measured.map_or(end, |measured| measured.min(end));
        self.finish_turn(&mut task, until, false);
        self.interval(Interval {
            start: task.start,
            end: until,
        });
        self.task_end = self.task_end.max(Some(end));
        self.phase_at(end, None, None);
    }
}

fn is_numbered(id: &str, name: &str) -> bool {
    id.strip_prefix(name)
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
}
