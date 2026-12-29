//! OpenCode keeps a transcript even for calls charged to a different harness. Only the projection excludes those.
mod queries;

use ai_usage_domain::{
    instant::Instant,
    text::is_longer,
    usage_row::{MAX_EXACT_INTEGER, TokenCounts},
};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use tokio_util::sync::CancellationToken;

use super::{
    OpencodePlaces,
    work::{Call, Message, Work, length_of_union, sum_of},
};
use crate::codex_sessions::session_analysis::{
    Analysis, Error, check, complete, fact, prefix, segments, tokens, unavailable,
};
use crate::foreign_database;

pub(crate) fn read(home: &Path, id: &str, cancel: &CancellationToken) -> Analysis {
    if id.is_empty() || is_longer(id, 512) || id.contains('\0') {
        return Ok(None);
    }
    let zone = TimeZone::system();
    let mut answer = Ok(None);
    for (_, path) in OpencodePlaces::below(home).databases() {
        check(cancel)?;
        if !path.exists() {
            continue;
        }
        // A failed query permits a fallback. Once the transcript is read, invalid
        // metrics in its turns or phases must not be hidden by an older database.
        match foreign_database::read(path, cancel, |db| queries::read(db, id, &zone)) {
            Ok(Some(data)) => {
                if let Some(value) = data.value(id)? {
                    return Ok(Some(value));
                }
            }
            Ok(None) => {}
            Err(_) => answer = Err(Error::Unreadable),
        }
    }
    answer
}

struct Entry {
    id: Option<String>,
    user: bool,
    current: bool,
    message: Message,
    parent: Option<String>,
    effort: Option<String>,
    created: Option<Instant>,
    completed: Option<Instant>,
}
const PROMPT_BYTES: usize = 32 * 1024;
const TOTAL_BYTES: usize = 512 * 1024;

struct Prompt {
    id: Option<String>,
    parent: Option<String>,
    at: Option<Instant>,
    body: String,
    bytes: usize,
}
#[derive(Default)]
struct Data {
    entries: Vec<Entry>,
    direct: HashSet<String>,
    prompts: Vec<Prompt>,
    tools: Vec<(String, u64)>,
    children: Vec<Value>,
    omitted: bool,
}

#[derive(Default)]
struct Requests {
    prompts: Vec<Value>,
    ids: HashMap<String, Vec<String>>,
    times: Vec<Instant>,
    truncated: bool,
    coverage: Value,
}

impl Requests {
    fn of(rows: &[Prompt]) -> Self {
        let mut result = Self::default();
        let mut missing = rows.len().saturating_sub(1024);
        let mut bodies = 0;
        let mut remaining = TOTAL_BYTES;
        let mut retained = HashSet::new();
        for row in rows.iter().take(1024) {
            let (Some(id), Some(at), true) = (&row.id, row.at, row.bytes > 0) else {
                missing += 1;
                continue;
            };
            let body = prefix(&row.body, remaining);
            remaining -= body.len();
            bodies += usize::from(body.is_empty());
            let cut = body.len() < row.bytes;
            result.truncated |= cut;
            result.times.push(at);
            result
                .prompts
                .push(json!({"id":id,"timestamp":at,"truncated":cut,"text":body}));
            retained.insert(id.as_str());
        }
        // A copied part may be named by more than one parent, even past the body budget.
        for row in rows {
            if let (Some(parent), Some(id)) = (&row.parent, &row.id)
                && retained.contains(id.as_str())
            {
                let ids = result.ids.entry(parent.clone()).or_default();
                if !ids.contains(id) {
                    ids.push(id.clone());
                }
            }
        }
        result.truncated |= missing > 0;
        let mut reasons = vec!["prompt-body-budget"];
        if missing > 0 {
            reasons.push("prompt-budget");
        }
        result.coverage = if result.truncated {
            fact("partial", Some((missing + bodies) as u64), &reasons)
        } else {
            complete()
        };
        result
    }
}

struct Activity<'a> {
    call: &'a Call,
    model: String,
    effort: Option<&'a str>,
    start: Instant,
    end: Instant,
    tools: u64,
}

impl Data {
    /// Merge in stable time order as each schema arrives. An earlier insertion can only shorten
    /// the remaining budget, except for up to three bytes at a split UTF-8 character.
    fn keep(&mut self, prompt: Prompt) {
        let key = |p: &Prompt| (p.at.is_none(), p.at);
        let at = self.prompts.partition_point(|other| key(other) <= key(&prompt));
        self.prompts.insert(at, prompt);
        let mut remaining = TOTAL_BYTES;
        for row in &mut self.prompts {
            if row.body.len() > remaining.max(3) {
                row.body = prefix(&row.body, remaining.max(3)).to_owned();
            }
            remaining -= prefix(&row.body, remaining).len();
        }
    }

    fn value(mut self, id: &str) -> Analysis {
        self.entries.sort_by_key(|r| (r.created.is_none(), r.created));
        let mut owned = vec![];
        let mut foreign = HashSet::new();
        let mut has_foreign = false;
        let mut users = HashSet::new();
        for row in &self.entries {
            if row.user {
                users.extend(row.id.as_deref());
            }
            if let Message::Call(call) = &row.message {
                if call.is_of_another_harness() {
                    has_foreign = true;
                    foreign.extend(row.id.as_deref());
                } else {
                    owned.push(call.clone());
                }
            }
        }
        if owned.is_empty() {
            return Ok(None);
        }
        let mut tools = HashMap::new();
        let mut total_tools = 0_u64;
        for (key, n) in self.tools {
            if !foreign.contains(key.as_str()) {
                total_tools = total_tools
                    .checked_add(n)
                    .filter(|n| *n <= MAX_EXACT_INTEGER)
                    .ok_or(Error::Unreadable)?;
            }
            tools.insert(key, n);
        }
        let requests = Requests::of(&self.prompts);
        let mut last = None;
        let mut models = vec![];
        let mut efforts = vec![];
        let mut groups: Vec<(Vec<Activity<'_>>, Option<&Vec<String>>)> = vec![];
        let mut parents = HashMap::new();
        let mut phases: Vec<Phase<'_>> = vec![];
        let mut intervals = vec![];
        let mut missing = false;
        let mut unresolved = 0;
        let mut partial = false;
        for row in &self.entries {
            if row.user && row.id.is_some() {
                last = row.id.as_deref();
            }
            let call = match &row.message {
                Message::Call(call) => call,
                Message::Idle => continue,
                Message::Refused => return Err(Error::Unreadable),
            };
            let key = row.id.as_ref().ok_or(Error::Unreadable)?;
            let start = call.start.ok_or(Error::Unreadable)?;
            let end = call.interval().map_or(start, |(_, end)| end);
            missing |= call.interval().is_none();
            intervals.push((start, end));
            let parent = if row.current { last } else { row.parent.as_deref() }.filter(|p| users.contains(p));
            let human = parent.filter(|p| self.direct.contains(*p));
            partial |= human.is_none();
            unresolved += u64::from(parent.is_none());
            let position = parent.map_or(groups.len(), |p| *parents.entry(p).or_insert(groups.len()));
            if position == groups.len() {
                if groups.len() == 1024 {
                    return Err(Error::Unreadable);
                }
                groups.push((vec![], human.and_then(|p| requests.ids.get(p))));
            }
            let model = format!("{}/{}", call.provider, call.model);
            let effort = row.effort.as_deref();
            if !models.contains(&model) {
                models.push(model.clone());
            }
            if let Some(e) = effort
                && !efforts.contains(&e)
            {
                efforts.push(e);
            }
            let activity = Activity {
                call,
                start,
                end,
                model,
                effort,
                tools: tools.get(key).copied().unwrap_or_default(),
            };
            if let Some(p) = phases
                .last_mut()
                .filter(|p| p.model == activity.model && p.effort == effort)
            {
                p.end = p.end.max(end);
                p.amount = sum_of(&p.amount, &call.tokens).ok_or(Error::Unreadable)?;
                p.cost = plus(p.cost, call.cost);
            } else {
                if phases.len() == 256 {
                    return Err(Error::Unreadable);
                }
                phases.push(Phase {
                    model: activity.model.clone(),
                    effort,
                    start,
                    end,
                    amount: call.tokens,
                    cost: call.cost,
                });
            }
            groups.get_mut(position).ok_or(Error::Unreadable)?.0.push(activity);
        }
        let times = self
            .entries
            .iter()
            .flat_map(|r| [r.created, r.completed])
            .flatten()
            .chain(requests.times);
        let start = times.clone().min().ok_or(Error::Unreadable)?;
        let end = times.max().ok_or(Error::Unreadable)?;
        let elapsed = end.ms() - start.ms();
        let active = elapsed.min(length_of_union(&mut intervals));
        let turns = groups
            .iter()
            .enumerate()
            .map(|(i, (calls, ids))| turn(i, calls, *ids))
            .collect::<Result<Vec<_>, _>>()?;
        let phases: Vec<_> = phases.iter().map(Phase::value).collect();
        let Some(work) = Work::of(&owned, start) else {
            return Ok(None);
        };
        let total = owned
            .iter()
            .try_fold(TokenCounts::default(), |sum, c| sum_of(&sum, &c.tokens))
            .ok_or(Error::Unreadable)?;
        let projection = json!({
            "calls": work.calls,
            "durationMs": work.active_ms,
            "partial": work.is_partial || has_foreign,
            "tokens": tokens(total),
            "tools": total_tools,
            "turns": self.direct.len(),
            "modelSegments": segments(work.segments)?,
        });
        let discovery = if self.omitted {
            fact("partial", None, &["harness-no-spawn-evidence", "child-budget"])
        } else if self.children.is_empty() {
            complete()
        } else {
            fact("partial", Some(0), &["harness-no-spawn-evidence"])
        };
        let grouping = if unresolved == 0 {
            complete()
        } else {
            fact("partial", Some(unresolved), &["unattributed-activity"])
        };
        let timing = if missing {
            fact("partial", None, &["timing-not-recorded"])
        } else {
            complete()
        };
        let coverage = json!({
            "childDiscovery": discovery,
            "grouping": grouping,
            "recordedTiming": timing,
            "interactionAttribution": unavailable("harness-no-spawn-evidence"),
            "promptBodies": requests.coverage,
        });
        let detail = json!({
            "sourceSessionId": id,
            "startedAt": start,
            "endedAt": end,
            "elapsedDurationMs": elapsed,
            "activeDurationMs": active,
            "idleDurationMs": elapsed - active,
            "coverage": coverage,
            "durationStatus": if missing { "partial" } else { "recorded" },
            "efforts": efforts,
            "models": models,
            "children": self.children,
            "interactions": [],
            "phases": phases,
            "turns": turns,
            "turnsStatus": if partial { "partial" } else { "recorded" },
            "prompts": requests.prompts,
            "promptsTruncated": requests.truncated,
        });
        Ok(Some(json!({"detail":detail,"projection":projection})))
    }
}

fn plus(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    Some(a? + b?).filter(|n| n.is_finite())
}
fn kind(cost: Option<f64>) -> &'static str {
    if cost.is_some() { "reported" } else { "unknown" }
}
fn effort_kind(e: Option<&str>) -> &'static str {
    if e.is_some() { "recorded" } else { "unavailable" }
}

struct Phase<'a> {
    model: String,
    effort: Option<&'a str>,
    start: Instant,
    end: Instant,
    amount: TokenCounts,
    cost: Option<f64>,
}
impl Phase<'_> {
    fn value(&self) -> Value {
        json!({
            "startAt": self.start,
            "endAt": self.end,
            "model": self.model,
            "tokens": tokens(self.amount),
            "cost": self.cost,
            "costKind": kind(self.cost),
            "effort": self.effort,
            "effortKind": effort_kind(self.effort),
        })
    }
}

fn dominant<'a>(calls: &'a [Activity<'_>], select: impl Fn(&'a Activity<'_>) -> Option<&'a str>) -> Option<&'a str> {
    let mut weights = HashMap::new();
    for a in calls {
        *weights.entry(select(a)).or_insert(0_u64) += a.call.tokens.total();
    }
    calls
        .iter()
        .rev()
        .map(select)
        .max_by_key(|key| weights.get(key))
        .flatten()
}

fn turn(index: usize, calls: &[Activity<'_>], ids: Option<&Vec<String>>) -> Result<Value, Error> {
    let start = calls.first().ok_or(Error::Unreadable)?.start;
    let end = calls.iter().map(|a| a.end).max().ok_or(Error::Unreadable)?;
    let mut spans: Vec<(Instant, Instant)> = vec![];
    let mut sum = TokenCounts::default();
    let mut tools = 0_u64;
    let mut cost = Some(0.0);
    for a in calls {
        sum = sum_of(&sum, &a.call.tokens).ok_or(Error::Unreadable)?;
        tools = tools
            .checked_add(a.tools)
            .filter(|t| *t <= MAX_EXACT_INTEGER)
            .ok_or(Error::Unreadable)?;
        cost = plus(cost, a.call.cost);
        if let Some((from, to)) = a.call.interval() {
            if let Some((_, last)) = spans.last_mut().filter(|(_, end)| *end >= from) {
                *last = (*last).max(to);
            } else {
                spans.push((from, to));
            }
        }
    }
    let duration = (!spans.is_empty()).then(|| length_of_union(&mut spans));
    let intervals: Vec<_> = spans.iter().map(|(s, e)| json!({"startAt":s,"endAt":e})).collect();
    let effort = dominant(calls, |a| a.effort);
    let model = dominant(calls, |a| Some(&a.model));
    Ok(json!({
        "startAt": start,
        "endAt": end,
        "index": index,
        "calls": calls.len(),
        "tools": tools,
        "model": model,
        "effort": effort,
        "effortKind": effort_kind(effort),
        "durationMs": duration,
        "timingStatus": if duration.is_some() { "recorded" } else { "unavailable" },
        "intervals": intervals,
        "promptIds": ids.map(Vec::as_slice).unwrap_or_default(),
        "tokens": tokens(sum),
        "cost": cost,
        "costKind": kind(cost),
    }))
}
