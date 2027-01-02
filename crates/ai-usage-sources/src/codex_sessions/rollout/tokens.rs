//! The counters of a Session. Codex writes how much was used since the start, not what each response took.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use serde_json::Value;

use super::super::fields::{count, instant, is, is_name, object, object_in, text};
use super::super::session::Tokens;
use super::tasks::{Interval, REPLAY_LAG_MS};
use super::{Effort, MAX_PHASES, Phase, RolloutReader};

const MAX_COMPACTIONS: usize = 4096;
const MAX_RESPONSE_ID_UNITS: usize = 512;
/// Far more than identifiers and counters take.
const MAX_RESPONSE_UNITS: usize = 16 * 1024;

/// What was used, as Codex counts it: the input includes what came from the cache.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Counter {
    total: u64,
    input: u64,
    cache_read: u64,
    output: u64,
}

impl Counter {
    fn read(usage: Option<&Value>) -> Option<Self> {
        let usage = usage?;
        let counter = Self {
            total: count(usage.get("total_tokens"))?,
            input: count(usage.get("input_tokens"))?,
            cache_read: count(usage.get("cached_input_tokens"))?,
            output: count(usage.get("output_tokens"))?,
        };
        (counter.cache_read <= counter.input).then_some(counter)
    }

    pub(super) const fn tokens(self) -> Tokens {
        Tokens {
            input: self.input.saturating_sub(self.cache_read),
            cache_read: self.cache_read,
            output: self.output,
        }
    }

    const fn is_sum(self) -> bool {
        self.total == self.input.saturating_add(self.output)
    }

    /// Whether some of it is lower, which only a counter that began again can be.
    const fn is_less_than(self, other: Self) -> bool {
        self.total < other.total
            || self.input < other.input
            || self.cache_read < other.cache_read
            || self.output < other.output
    }
}

/// The counters of a task whose start is not known yet.
pub(super) struct Pending {
    pub(super) task: String,
    parts: Vec<(Effort, Tokens)>,
}

impl Pending {
    pub(super) fn new(task: &str) -> Self {
        Self {
            task: task.to_owned(),
            parts: Vec::new(),
        }
    }
}

pub(super) enum PendingResponse {
    Record(String),
    TooLong,
}

impl PendingResponse {
    pub(super) fn new(line: &str) -> Self {
        if is_longer(line, MAX_RESPONSE_UNITS) {
            Self::TooLong
        } else {
            Self::Record(line.to_owned())
        }
    }
}

#[derive(Default)]
pub(super) struct Compactions {
    /// The responses that were counted, since a record may be repeated.
    counted: HashSet<String>,
    /// The phase of the last one, when it is the last phase.
    phase: Option<usize>,
}

impl RolloutReader<'_> {
    pub(super) fn visit_counter(&mut self, payload: &Value, at: Instant) {
        let has_limits = object(payload, "rate_limits").is_some();
        self.session.is_subscription |= has_limits;
        let info = payload.get("info");
        // Codex also writes the limits alone.
        if has_limits && info.is_some_and(Value::is_null) {
            return;
        }
        let counter = |name| Counter::read(info?.get(name));
        let Some(now) = counter("total_token_usage") else {
            self.refuse_counter(at);
            self.session.is_partial |= self.child.is_some();
            return;
        };
        let last = counter("last_token_usage");
        self.session.has_earlier_usage |= last.is_some_and(|last| now.total > last.total);
        self.session.has_usage = true;
        self.session.largest_total = self.session.largest_total.max(now.total);
        if self.largest.is_none_or(|(_, largest)| now.total > largest.total) {
            self.largest = Some((at, now));
        }
        let previous = self.previous.replace(now);
        if self.child.is_some() {
            self.count_for_child(previous, now, last, at);
        } else {
            self.count_for_task(previous, now, last, at);
        }
    }

    fn count_for_task(&mut self, previous: Option<Counter>, now: Counter, last: Option<Counter>, at: Instant) {
        let position = self.tasks.position(None);
        let task = position.and_then(|task| self.tasks.get_mut(task));
        let has_task = task.is_some_and(|task| {
            if task.has_context {
                task.seen = task.seen.max(at);
            }
            task.has_context
        });
        self.has_counter_in_task |= has_task;
        let used = match previous {
            // The Session goes on from another one, whose work is in the counter too.
            None => Some(last.filter(|last| now.total > last.total).unwrap_or(now).tokens()),
            Some(previous) if now.is_less_than(previous) => {
                // The counter began again. Nothing is lost if this is its first response.
                let is_first = has_task && now.total < previous.total && now.is_sum() && last == Some(now);
                let is_whole = is_first
                    && now.input <= previous.input
                    && now.cache_read <= previous.cache_read
                    && now.output <= previous.output;
                if !is_whole {
                    self.refuse_counter(at);
                }
                let Some(last) = last else {
                    return;
                };
                Some(last.tokens())
            }
            Some(previous) => now.tokens().minus(previous.tokens()),
        };
        if !has_task {
            return;
        }
        match used {
            Some(used) => {
                self.record_tokens(used, at, None, None, position);
            }
            None => self.refuse_counter(at),
        }
    }

    /// The counters of a child begin with the ones of another Session, so only what comes in a task of its own counts.
    fn count_for_child(&mut self, previous: Option<Counter>, now: Counter, last: Option<Counter>, at: Instant) {
        let Some(child) = &self.child else {
            return;
        };
        let turn = child.counted_task.as_deref();
        let is_pending = turn.is_some() && child.pending.as_ref().map(|pending| pending.task.as_str()) == turn;
        let task = turn.and_then(|turn| self.tasks.position(Some(turn)));
        let own = task.filter(|task| self.tasks.get(*task).is_some_and(|task| !task.is_replayed));
        if own.is_none() && !is_pending {
            // Some of it may be the work of the child. Nothing tells.
            let is_unclear = task.is_none() && now.total != previous.map_or(0, |previous| previous.total);
            self.session.is_partial |= is_unclear;
            return;
        }
        let last = last.filter(|last| last.is_sum());
        let has_begun_again = previous.is_some_and(|previous| now.is_less_than(previous));
        let used = match previous.filter(|_| !has_begun_again) {
            Some(previous) => now.tokens().minus(previous.tokens()),
            None => {
                if has_begun_again && (own.is_none() || last != Some(now)) {
                    self.refuse_counter(at);
                    self.session.is_partial = true;
                }
                let Some(last) = last else {
                    self.session.is_partial |= own.is_some();
                    return;
                };
                self.session.is_partial |= previous.is_none() && now.total > last.total && own.is_some();
                Some(last.tokens())
            }
        };
        let Some(used) = used else {
            self.refuse_counter(at);
            self.session.is_partial = true;
            return;
        };
        if let Some(task) = own.and_then(|task| self.tasks.get_mut(task)) {
            task.seen = task.seen.max(at);
            self.record_tokens(used, at, None, None, own);
        } else if used.total() > 0
            && let Some(pending) = self.child.as_mut().and_then(|child| child.pending.as_mut())
        {
            let count = pending.parts.len();
            match pending.parts.last_mut() {
                Some((effort, tokens)) if *effort == self.current => *tokens = tokens.plus(used).unwrap_or(*tokens),
                _ if count < MAX_PHASES => pending.parts.push((self.current.clone(), used)),
                _ => self.session.is_partial = true,
            }
        }
    }

    /// Counts what waited for the start of its task, if that start proves that it is no copy.
    pub(super) fn settle_pending(&mut self, start: Option<Instant>, end: Option<Instant>) {
        let Some(child) = &mut self.child else {
            return;
        };
        let Some(pending) = child.pending.take() else {
            return;
        };
        let born = child.born;
        let is_own = |at: Instant| at.ms() >= born.ms() - REPLAY_LAG_MS;
        let Some(start) = start.filter(|start| is_own(*start)) else {
            // What ended before the child was born is of another Session, and nothing is missing.
            self.session.is_partial |= start.or(end).is_none_or(is_own);
            return;
        };
        self.session.is_partial = true;
        let end = end.map_or(start, |end| end.max(start));
        if !pending.parts.is_empty() {
            self.task_start = Some(self.task_start.map_or(start, |first| first.min(start)));
            self.task_end = self.task_end.max(Some(end));
            self.interval(Interval { start, end });
        }
        let current = self.current.clone();
        for (effort, tokens) in pending.parts {
            self.add_model(effort.model.clone());
            self.current = effort;
            self.record_tokens(tokens, end, Some(start), None, None);
        }
        self.current = current;
    }

    /// Codex counts a compaction in no counter, so its response is.
    pub(super) fn visit_compaction(&mut self, payload: &Value, at: Instant) {
        let Some(pending) = self.pending_response.take() else {
            return;
        };
        let id = payload.get("compaction_response_id").and_then(Value::as_str);
        let Some(id) = id.filter(|id| !id.is_empty() && !self.compactions.counted.contains(*id)) else {
            return;
        };
        let PendingResponse::Record(line) = pending else {
            self.refuse_counter(at);
            self.session.is_partial = true;
            return;
        };
        let record = object_in(&line).filter(|record| is(record, "type", "token_usage_record"));
        let read = record.as_ref().and_then(|record| {
            let seen = instant(record.get("timestamp"), self.zone).filter(|seen| is_four_digit_year(*seen))?;
            Some((seen, object(record, "payload")?))
        });
        let Some((seen, response)) = read else {
            self.session.unreadable_records += 1;
            return;
        };
        // The identity of the Session may be the one of its root. The thread and the task are its own.
        let is_own = self.session.id.is_some()
            && response.get("thread_id").and_then(Value::as_str) == self.session.id.as_deref()
            && response.get("response_id").and_then(Value::as_str) == Some(id);
        let turn = response.get("turn_id").and_then(Value::as_str).filter(|_| is_own);
        let position = turn.and_then(|turn| self.tasks.position(Some(turn)));
        let Some(task) = position.and_then(|task| self.tasks.get(task)) else {
            return;
        };
        if !task.has_context || task.is_replayed || seen < task.start || seen > at {
            return;
        }
        let effort = Effort {
            model: text(response, "model").unwrap_or(&task.effort.model).to_owned(),
            effort: task.effort.effort.clone(),
        };
        let is_named = trimmed(id) == id && !is_longer(id, MAX_RESPONSE_ID_UNITS) && is_name(&effort.model);
        let usage = compaction_usage(response, payload.get("latest_token_usage_record"))
            .filter(|_| is_named && self.compactions.counted.len() < MAX_COMPACTIONS);
        let Some(usage) = usage else {
            self.refuse_counter(seen);
            self.session.is_partial = true;
            return;
        };
        self.compactions.counted.insert(id.to_owned());
        // The counters of the Session go on from where they were.
        if self.record_tokens(usage.tokens(), seen, Some(seen), Some(&effort), position) {
            self.session.has_usage = true;
            if let Some(task) = position.and_then(|task| self.tasks.get_mut(task)) {
                task.seen = task.seen.max(seen);
            }
            self.add_model(effort.model);
        }
    }

    fn record_tokens(
        &mut self,
        used: Tokens,
        at: Instant,
        start: Option<Instant>,
        compaction: Option<&Effort>,
        position: Option<usize>,
    ) -> bool {
        let is_counted = self.add_tokens(used, at);
        if is_counted && let Some(phase) = self.phase_at(at, start, compaction) {
            // No more than the Session, which holds them all.
            phase.tokens = phase.tokens.plus(used).unwrap_or(phase.tokens);
        }
        if is_counted
            && let Some(turn) = position
                .and_then(|i| self.tasks.get_mut(i))
                .and_then(|task| task.detail.as_mut())
        {
            turn.add(&compaction.unwrap_or(&self.current).model, used);
        }
        is_counted
    }

    /// Counts for the Session, whatever the model. All of it or nothing.
    pub(super) fn add_tokens(&mut self, used: Tokens, at: Instant) -> bool {
        if let Some(sum) = self.session.tokens.plus(used) {
            self.session.tokens = sum;
            return true;
        }
        self.refuse_counter(at);
        self.session.is_partial = true;
        false
    }

    /// The phase that goes on, or a new one when the model or its effort changed.
    pub(super) fn phase_at(
        &mut self,
        at: Instant,
        start: Option<Instant>,
        compaction: Option<&Effort>,
    ) -> Option<&mut Phase> {
        let current = compaction.unwrap_or(&self.current);
        let count = self.session.phases.len();
        let mut after_compaction = None;
        if let Some(last) = self.session.phases.last_mut() {
            let goes_on = last.model == current.model && last.effort == current.effort;
            if goes_on || count < MAX_PHASES {
                last.end = last.end.max(at);
            }
            if goes_on || count >= MAX_PHASES {
                return self.session.phases.last_mut();
            }
            // Coming back from the model of a compaction, the task began long before.
            after_compaction = (self.compactions.phase == Some(count - 1)).then_some(last.end);
        }
        let start = start
            .or(after_compaction)
            .or_else(|| self.tasks.latest().map(|task| task.start))
            .unwrap_or(at);
        self.compactions.phase = compaction.map(|_| count);
        self.session.phases.push(Phase {
            model: current.model.clone(),
            effort: current.effort.clone(),
            start,
            end: at.max(start),
            tokens: Tokens::default(),
        });
        self.session.phases.last_mut()
    }
}

/// The usage of the response of a compaction, if the copy that the compaction holds says the same.
fn compaction_usage(response: &Value, copy: Option<&Value>) -> Option<Counter> {
    let usage = |record: &Value| {
        let usage = record.get("usage")?;
        // Nothing here can hold what was written to the cache.
        let has_written = usage
            .get("cache_write_input_tokens")
            .is_some_and(|written| written.as_f64() != Some(0.0));
        Counter::read(Some(usage)).filter(|counter| counter.is_sum() && !has_written)
    };
    let used = usage(response)?;
    let Some(copy) = copy.filter(|copy| !copy.is_null()) else {
        return Some(used);
    };
    let is_same = |name| copy.get(name) == response.get(name);
    let models = [copy, response].map(|record| record.get("model").filter(|model| !model.is_null()));
    let is_same_model = models.iter().any(Option::is_none) || is_same("model");
    let is_copy = ["response_id", "thread_id", "turn_id"].into_iter().all(is_same) && is_same_model;
    (is_copy && usage(copy) == Some(used)).then_some(used)
}

/// Codex writes no other, and the TypeScript application reads no other here.
fn is_four_digit_year(at: Instant) -> bool {
    at.to_string().len() == "2026-07-15T10:00:00.000Z".len()
}
