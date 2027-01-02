//! Detail of the very rounds counted for a report. A second pass retrieves just the bodies of retained requests.
mod links;

use super::{Answer, Counted, MAX_REQUEST_BYTES, MAX_REQUESTS_BYTES, MAX_ROUNDS, Round, union};
use crate::claude_sessions::{
    Budget, ClaudePlaces,
    copies::Reading,
    fields::object_in,
    graph::Graph,
    launches::LaunchRecords,
    names::{Name, Names},
    record::{self, Content, Event},
    sidecars::{SidecarFiles, Sidecars, is_agent},
    transcript::{Outcome, TranscriptReader},
};
use crate::codex_sessions::session_analysis::{
    Analysis, Error, check, complete, fact, prefix, prompt_prefix, segments, tokens,
};
use crate::{input, jsonl::snapshot::Snapshot};
use ai_usage_domain::{
    instant::Instant,
    pricing::rates_for,
    text_order::TextOrder,
    usage_row::{MAX_EXACT_INTEGER, TokenCounts},
};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tokio_util::sync::CancellationToken;

/// Every copy of the transcript of a Session.
fn transcripts_of(id: &str, root: PathBuf, budget: &Budget, cancel: &CancellationToken) -> Result<Vec<PathBuf>, Error> {
    let mut pending = vec![(root, 0)];
    let mut visited = 0;
    let target = format!("{id}.jsonl");
    let mut found = vec![];
    while let Some((directory, depth)) = pending.pop() {
        check(cancel)?;
        if depth > budget.depth {
            return Err(Error::Unreadable);
        }
        for (name, meta) in input::list(&directory).map_err(|_| Error::Unreadable)? {
            check(cancel)?;
            if name.ends_with(".jsonl") && meta.is_file() {
                visited += 1;
                if visited > budget.visited_files {
                    return Err(Error::Unreadable);
                }
            }
            let path = directory.join(&name);
            if name == target {
                if !meta.is_file() {
                    return Err(Error::Unreadable);
                }
                found.push(path);
            } else if meta.is_dir() {
                pending.push((path, depth + 1));
            }
        }
    }
    Ok(found)
}

pub(crate) fn read(home: &Path, id: &str, cancel: &CancellationToken) -> Analysis {
    if id.len() > 512
        || !id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Ok(None);
    }
    let root = ClaudePlaces::below(home).projects;
    if !root.exists() {
        return Ok(None);
    }
    let budget = Budget::default();
    let order = TextOrder::new().map_err(|_| Error::Unreadable)?;
    let zone = TimeZone::system();
    let mut best: Option<(Reading, Detail, Snapshot)> = None;
    // The search ends before anything is read: what appears from then on cannot make it fail.
    for path in transcripts_of(id, root, &budget, cancel)? {
        check(cancel)?;
        // Listed before the transcript is opened: an agent that starts from now on is not shown without its launch.
        // The detail checks existence directly. A dangling link can only be seen by the collection walk.
        let agents = path.with_extension("").join("subagents");
        let beside = (!is_agent(id) && agents.exists()).then(|| SidecarFiles::listed(&agents, &order));
        let mut snapshot = Snapshot::open(&path, budget.limits())?;
        let mut reader = TranscriptReader::new(id, &zone);
        let mut detail = Detail::default();
        let whole = snapshot.read(&path, cancel, |line| reader.visit(line))?;
        let sidecars = match beside {
            Some(files) => files.read(cancel).ok_or(Error::Cancelled)?,
            None => Sidecars::default(),
        };
        check(cancel)?;
        let transcript = reader.finish_with(whole.oversized, &sidecars, &order, Some(&mut detail));
        let reading = Reading {
            path,
            id: id.to_owned(),
            transcript: Some(transcript),
        };
        if best
            .as_ref()
            .is_none_or(|(prior, ..)| reading.compare(prior, &order, |s| s.tokens.counts().total()).is_lt())
        {
            best = Some((reading, detail, snapshot));
        }
    }
    let Some((reading, mut detail, mut snapshot)) = best else {
        return Ok(None);
    };
    let Some(transcript) = reading.transcript else {
        return Ok(None);
    };
    let Outcome::Session(s) = transcript.outcome else {
        return Ok(None);
    };
    if detail.too_large {
        return Err(Error::TooLarge);
    }
    if !detail.prompts.is_empty() {
        detail.bodies(&reading.path, &mut snapshot, cancel)?;
    }
    let lost = transcript.unreadable_lines + transcript.oversized_lines;
    if transcript.is_cut {
        detail.reasons.push("record-budget");
    }
    if transcript.unreadable_lines > 0 {
        detail.reasons.push("record-malformed");
    }
    if transcript.oversized_lines > 0 {
        detail.reasons.push("record-oversized");
    }
    let grouping = if detail.reasons.is_empty() {
        complete()
    } else {
        fact(
            "partial",
            (!transcript.is_cut).then_some(detail.unattributed + lost),
            &detail.reasons,
        )
    };
    let links = detail.links;
    let coverage = json!({
        "grouping": grouping,
        "recordedTiming": detail.timing,
        "promptBodies": detail.bodies_coverage,
        "childDiscovery": links.discovery(detail.omitted_threads),
        "interactionAttribution": links.attribution(),
    });
    let elapsed = s.end.ms() - s.start.ms();
    let models: Vec<_> = s.segments.iter().map(|m| &m.model).collect();
    let value = json!({
        "sourceSessionId": id,
        "startedAt": s.start,
        "endedAt": s.end,
        "elapsedDurationMs": elapsed,
        "activeDurationMs": s.active_ms,
        "idleDurationMs": s.active_ms.map(|a| (elapsed - a).max(0)),
        "coverage": coverage,
        "durationStatus": detail.status,
        "efforts": [],
        "models": models,
        "children": links.children,
        "interactions": links.interactions,
        "phases": detail.phases,
        "turns": detail.turns,
        "turnsStatus": if detail.partial { "partial" } else { "recorded" },
        "prompts": detail.prompts,
        "promptsTruncated": detail.truncated,
    });
    let projection = json!({
        "calls": s.calls,
        "durationMs": s.active_ms,
        "turns": s.requests,
        "tools": s.tools,
        "tokens": tokens(s.tokens.counts()),
        "partial": s.is_partial,
        "modelSegments": segments(s.segments)?,
    });
    Ok(Some(json!({"detail":value,"projection":projection})))
}

#[derive(Default)]
pub(in crate::claude_sessions) struct Detail {
    prompts: Vec<Value>,
    lines: HashMap<usize, (usize, usize)>,
    omitted: usize,
    truncated: bool,
    bodies_coverage: Value,
    timing: Value,
    status: &'static str,
    phases: Vec<Value>,
    turns: Vec<Value>,
    partial: bool,
    too_large: bool,
    unattributed: u64,
    reasons: Vec<&'static str>,
    links: links::Links,
    pub(in crate::claude_sessions) omitted_threads: usize,
}

impl Detail {
    pub(in crate::claude_sessions) fn capture(
        &mut self,
        c: &Counted,
        events: &[Event],
        names: &Names,
        graph: &Graph,
        launches: &LaunchRecords<'_>,
        skip: usize,
    ) {
        let mut turns = Vec::new();
        let mut places = HashMap::new();
        let mut remaining = MAX_REQUESTS_BYTES;
        self.omitted = c.prompts.omitted;
        self.bodies_coverage = complete();
        for &i in &c.prompts.indices {
            let Some(e) = events.get(i) else { continue };
            let Content::Request { bytes } = e.content else {
                continue;
            };
            let id = graph
                .identity(e)
                .map_or_else(|| format!("prompt-{}", e.index + 1), |uuid| names.owned(uuid));
            let index = self.prompts.len();
            let limit = bytes.min(MAX_REQUEST_BYTES).min(remaining);
            // A split UTF-8 character may leave a few bytes for the next prompt.
            self.lines
                .insert(skip + e.index, (index, (limit + 3 * index).min(MAX_REQUEST_BYTES)));
            remaining -= limit;
            self.prompts
                .push(json!({"id":id,"timestamp":e.at,"truncated":bytes>limit,"text":""}));
            let key = Round::Of(index);
            places.insert(key, turns.len());
            turns.push(Turn::new(key, e.at, Some(id)));
        }
        let mut phase: Option<Phase> = None;
        for (i, a) in c.answers.counted.iter().enumerate() {
            if phase.as_ref().is_some_and(|p| p.model != a.model)
                && let Some(p) = phase.take()
            {
                self.phases.push(p.value(names));
                if self.phases.len() >= 256 {
                    self.too_large = true;
                    return;
                }
            }
            phase.get_or_insert_with(|| Phase::new(a)).add(a, names);
            let key = a.uuid.map_or(Round::Unnamed(i), |uuid| {
                c.placed.rounds.get(&uuid).copied().unwrap_or(Round::Alone(uuid))
            });
            if !c.rounds.known.contains_key(&key) {
                continue;
            }
            let place = *places.entry(key).or_insert_with(|| {
                turns.push(Turn::new(key, a.at, None));
                turns.len() - 1
            });
            if let Some(turn) = turns.get_mut(place) {
                turn.add(a, names);
            }
        }
        if let Some(p) = phase {
            self.phases.push(p.value(names));
        }
        for e in events {
            if matches!(e.content, Content::Results(_))
                && let Some(key) = e.parent.and_then(|id| c.placed.rounds.get(&id))
                && let Some(t) = places.get(key).and_then(|i| turns.get_mut(*i))
            {
                t.end = t.end.max(e.at);
            }
        }
        for t in &mut turns {
            if let Some(times) = c.rounds.known.get(&t.key) {
                if !times.is_refused && times.spans.len() > 2048 {
                    self.too_large = true;
                    return;
                }
                for &(from, to) in &times.spans {
                    if let (Some(from), Some(to)) = (Instant::from_ms(from), Instant::from_ms(to)) {
                        t.start = t.start.min(from);
                        t.end = t.end.max(to);
                        if !times.is_refused {
                            t.intervals.push(json!({"startAt":from,"endAt":to}));
                        }
                    }
                }
                if !times.is_refused {
                    t.duration = union(times.spans.clone());
                }
            }
        }
        turns.sort_by_key(|t| t.start);
        let recorded = turns.iter().filter(|t| t.duration.is_some()).count();
        // The reference stops adding tokens to this and later turns at the first overflow.
        let mut overflow = false;
        for (i, t) in turns.iter_mut().enumerate() {
            if overflow {
                t.amount = TokenCounts::default();
            }
            overflow |= t.overflow;
            places.insert(t.key, i);
            self.turns.push(t.value(i, names));
        }
        self.links = links::Links::of(launches, names, graph, c, &places);
        self.status = if recorded == 0 {
            "unavailable"
        } else if recorded == turns.len() {
            "recorded"
        } else {
            "partial"
        };
        let mut timing = vec![];
        if recorded < turns.len() {
            timing.push("timing-not-recorded");
        }
        if c.rounds.timing_partial {
            timing.push("timing-rejected");
        }
        self.timing = if timing.is_empty() {
            complete()
        } else {
            fact(
                if recorded == 0 { "unavailable" } else { "partial" },
                Some((turns.len() - recorded) as u64),
                &timing,
            )
        };
        self.unattributed = c.placed.unattributed;
        self.partial = c.prompts.grouping_partial
            || graph.has_conflicts
            || c.placed.is_partial
            || c.cycle
            || c.exhausted
            || c.rounds.is_partial;
        for (present, reason) in [
            (self.unattributed > 0, "unattributed-activity"),
            (c.cycle, "ancestry-cycle"),
            (c.exhausted, "ancestry-budget"),
            (graph.has_conflicts, "ancestry-conflict"),
            (c.rounds.ungrouped && turns.len() >= MAX_ROUNDS, "turn-budget"),
            (self.omitted > 0, "prompt-budget"),
        ] {
            if present {
                self.reasons.push(reason);
            }
        }
    }

    fn bodies(&mut self, path: &Path, snapshot: &mut Snapshot, cancel: &CancellationToken) -> Result<(), Error> {
        let mut index = 0;
        snapshot.read(path, cancel, |line| {
            let Some(record) = object_in(line) else { return };
            if let Some((place, limit)) = self.lines.get(&index)
                && let Some(prompt) = self.prompts.get_mut(*place)
                && let Some(text) = record.get("message").and_then(record::request)
            {
                prompt["text"] = json!(prefix(&text, *limit));
                prompt["truncated"] = json!(text.len() > *limit);
            }
            index += 1;
        })?;
        let mut remaining = MAX_REQUESTS_BYTES;
        let mut missed = 0;
        let mut reasons = vec![];
        for p in &mut self.prompts {
            if remaining == 0 {
                missed += 1;
            }
            let text = p["text"].as_str().ok_or(Error::Unreadable)?;
            let limit = remaining.min(MAX_REQUEST_BYTES);
            let cut = text.len() > limit || p["truncated"] == true;
            let body = prompt_prefix(text, limit, cut);
            remaining -= body.len();
            p["text"] = json!(body);
            p["truncated"] = json!(cut);
            self.truncated |= cut;
        }
        if self.truncated {
            reasons.push("prompt-body-budget");
        }
        if self.omitted > 0 {
            reasons.push("prompt-budget");
            self.truncated = true;
        }
        self.bodies_coverage = if reasons.is_empty() {
            complete()
        } else {
            fact("partial", Some((missed + self.omitted) as u64), &reasons)
        };
        Ok(())
    }
}

fn add(sum: &mut TokenCounts, t: TokenCounts) -> bool {
    if sum.total() + t.total() <= MAX_EXACT_INTEGER {
        sum.input += t.input;
        sum.output += t.output;
        sum.cache_read += t.cache_read;
        sum.cache_write += t.cache_write;
        true
    } else {
        false
    }
}

struct Phase {
    start: Instant,
    end: Instant,
    model: Name,
    amount: TokenCounts,
    cost: Option<f64>,
}
impl Phase {
    fn new(a: &Answer) -> Self {
        Self {
            start: a.at,
            end: a.at,
            model: a.model,
            amount: TokenCounts::default(),
            cost: Some(0.0),
        }
    }
    fn add(&mut self, a: &Answer, names: &Names) {
        self.end = a.at;
        add(&mut self.amount, a.tokens);
        self.cost = self
            .cost
            .and_then(|sum| Some(sum + rates_for(names.text(a.model), a.at)?.cost(&a.tokens)));
    }
    fn value(&self, names: &Names) -> Value {
        json!({
            "startAt": self.start,
            "endAt": self.end,
            "model": names.text(self.model),
            "tokens": tokens(self.amount),
            "cost": self.cost,
            "costKind": kind(self.cost),
            "effort": null,
            "effortKind": "unavailable",
        })
    }
}
fn kind(cost: Option<f64>) -> &'static str {
    if cost.is_some() { "approximate" } else { "unknown" }
}

struct Turn {
    key: Round,
    start: Instant,
    end: Instant,
    ids: Vec<String>,
    model: Option<Name>,
    amount: TokenCounts,
    overflow: bool,
    calls: usize,
    tools: usize,
    cost: Option<f64>,
    intervals: Vec<Value>,
    duration: Option<i64>,
}
impl Turn {
    fn new(key: Round, at: Instant, id: Option<String>) -> Self {
        Self {
            key,
            start: at,
            end: at,
            ids: id.into_iter().collect(),
            model: None,
            amount: TokenCounts::default(),
            overflow: false,
            calls: 0,
            tools: 0,
            cost: Some(0.0),
            intervals: vec![],
            duration: None,
        }
    }
    fn add(&mut self, a: &Answer, names: &Names) {
        self.start = self.start.min(a.at);
        self.end = self.end.max(a.at);
        self.model = Some(a.model);
        self.calls += 1;
        self.tools += a.tools;
        if !self.overflow {
            self.overflow = !add(&mut self.amount, a.tokens);
        }
        if a.tokens.total() > 0 {
            self.cost = self
                .cost
                .and_then(|sum| Some(sum + rates_for(names.text(a.model), a.at)?.cost(&a.tokens)));
        }
    }
    fn value(&self, i: usize, names: &Names) -> Value {
        json!({
            "startAt": self.start,
            "endAt": self.end,
            "index": i,
            "calls": self.calls,
            "tools": self.tools,
            "model": self.model.map_or("unknown", |m|names.text(m)),
            "effort": null,
            "effortKind": "unavailable",
            "durationMs": self.duration,
            "timingStatus": if self.duration.is_some() { "recorded" } else { "unavailable" },
            "intervals": self.intervals,
            "promptIds": self.ids,
            "tokens": tokens(self.amount),
            "cost": self.cost,
            "costKind": kind(self.cost),
        })
    }
}
