//! Keep the tasks of the chosen rollout. Token deltas come from the same decision as the phase totals.
use ai_usage_domain::{
    instant::Instant,
    pricing::rates_for,
    text::{single_spaced, trimmed},
};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;
use tokio_util::sync::CancellationToken;

use super::activity::Window;
use super::{Analysis, Error, complete, fact, grouping, prefix, prompt_prefix, segments, tokens, unavailable};
use crate::codex_sessions::{
    Budget, CodexPlaces, Reading, RolloutReader, files,
    lineage::{Owner, Sessions, is_better},
    rows,
    session::{CodexSession, Tokens},
    threads::{self, Metadata},
};
use crate::jsonl::{read_records, snapshot::Snapshot};
use crate::session_label::is_usable;

const MAX_TURNS: usize = 1024;
const BODY: usize = 32 * 1024;

#[derive(Default)]
pub(crate) struct Turn {
    pub(crate) tools: u64,
    ids: Vec<String>,
    last: Option<(Instant, [u8; 32])>,
    pending: Option<(Instant, String, usize)>,
    tokens: Tokens,
    models: Vec<(String, Tokens)>,
}

impl Turn {
    pub(crate) fn add(&mut self, model: &str, delta: Tokens) {
        self.tokens = self.tokens.plus(delta).unwrap_or(self.tokens);
        if let Some((_, sum)) = self.models.iter_mut().find(|(name, _)| name == model) {
            *sum = sum.plus(delta).unwrap_or(*sum);
        } else if delta.total() > 0 {
            self.models.push((model.to_owned(), delta));
        }
    }
}

struct Finished {
    turn: Box<Turn>,
    start: Instant,
    end: Instant,
    model: String,
    effort: Option<String>,
}

#[derive(Default)]
pub(crate) struct Capture {
    tasks: Vec<Finished>,
    count: u64,
    unfinished: bool,
    prompts: Vec<Value>,
    bytes: usize,
    truncated: bool,
    missing: u64,
    bodies: u64,
}

impl Capture {
    pub(crate) fn request(&mut self, turn: &mut Turn, text: &str, at: Instant, event: bool, seen: bool) {
        let text = trimmed(text);
        turn.pending = None;
        if (!event && seen) || !is_usable(text) {
            return;
        }
        if !event {
            turn.pending = Some((at, prefix(text, BODY).to_owned(), text.len()));
            return;
        }
        let hash: [u8; 32] = Sha256::digest(single_spaced(text).as_bytes()).into();
        if let Some((last, prior)) = turn.last.replace((at, hash))
            && last.ms().abs_diff(at.ms()) <= 1000
            && prior == hash
        {
            return;
        }
        self.append(turn, text, at, text.len());
    }

    fn append(&mut self, turn: &mut Turn, text: &str, at: Instant, len: usize) {
        if self.prompts.len() >= 1024 {
            self.missing += 1;
            self.truncated = true;
            return;
        }
        let remaining = 1024 * 1024 - self.bytes;
        let limit = BODY.min(remaining);
        let body = prompt_prefix(text, limit, len > limit);
        self.truncated |= len > remaining;
        self.bodies += u64::from(body.is_empty());
        self.bytes += body.len();
        let id = format!("prompt-{}", self.prompts.len() + 1);
        self.prompts
            .push(json!({"id":id,"text":body,"timestamp":at,"truncated":body.len()<len}));
        turn.ids.push(id);
    }

    pub(crate) fn finish(
        &mut self,
        mut turn: Box<Turn>,
        start: Instant,
        end: Instant,
        model: &str,
        effort: Option<&str>,
        open: bool,
    ) {
        if let Some((at, text, len)) = turn.pending.take() {
            self.append(&mut turn, &text, at, len);
        }
        self.count += 1;
        self.unfinished |= open;
        if open || self.tasks.len() < MAX_TURNS {
            self.tasks.push(Finished {
                turn,
                start,
                end,
                model: model.to_owned(),
                effort: effort.map(str::to_owned),
            });
        }
    }

    fn result(mut self, s: &CodexSession, owner: Owner, metadata: &Metadata) -> Analysis {
        let (Some(start), Some(end), Some(id)) = (s.start, s.end, &s.id) else {
            return Ok(None);
        };
        self.tasks.sort_by_key(|t| t.start);
        self.tasks.truncate(MAX_TURNS);
        let omitted = self.count - self.tasks.len() as u64;
        let elapsed = end.ms() - start.ms();
        let active = if omitted == 0 {
            s.active_ms
        } else {
            let mut last = i64::MIN;
            self.tasks
                .iter()
                .map(|t| {
                    let duration = (t.end.ms() - t.start.ms().max(last)).max(0);
                    last = last.max(t.end.ms());
                    duration
                })
                .sum::<i64>()
                .min(elapsed)
        };
        let turns: Vec<_> = self
            .tasks
            .iter()
            .enumerate()
            .map(|(i, t)| t.value(i, &s.model))
            .collect();
        let mut efforts = Vec::new();
        let phases: Vec<_> = s
            .phases
            .iter()
            .filter_map(|p| {
                if let Some(e) = &p.effort
                    && !efforts.contains(&e)
                {
                    efforts.push(e);
                }
                let from = p.start.max(start);
                let until = p.end.min(end);
                let cost = rates_for(&p.model, until).map(|r| r.cost(&p.tokens.counts()));
                (from <= until).then(|| {
                    json!({
                        "model": p.model,
                        "effort": p.effort,
                        "effortKind": effort_kind(p.effort.as_deref()),
                        "cost": cost,
                        "costKind": cost_kind(cost),
                        "tokens": tokens(p.tokens.counts()),
                        "startAt": from,
                        "endAt": until,
                    })
                })
            })
            .collect();
        let (children, discovery) = children(metadata, id);
        let timing = if omitted > 0 {
            fact("partial", Some(omitted), &["turn-budget"])
        } else if self.unfinished {
            fact("partial", None, &["timing-rejected"])
        } else {
            complete()
        };
        let bodies = if self.truncated {
            let mut reasons = vec!["prompt-body-budget"];
            if self.missing > 0 {
                reasons.push("prompt-budget");
            }
            fact("partial", Some(self.missing + self.bodies), &reasons)
        } else {
            complete()
        };
        let coverage = json!({
            "childDiscovery": discovery,
            "grouping": grouping(omitted, s.unreadable_records, s.oversized_records),
            "interactionAttribution": unavailable("harness-no-spawn-evidence"),
            "promptBodies": bodies,
            "recordedTiming": timing,
        });
        let detail = json!({
            "activeDurationMs": active,
            "children": children,
            "coverage": coverage,
            "durationStatus": if self.unfinished || omitted > 0 { "partial" } else { "recorded" },
            "efforts": efforts,
            "elapsedDurationMs": elapsed,
            "endedAt": end,
            "idleDurationMs": (elapsed - active).max(0),
            "interactions": [],
            "models": s.models,
            "phases": phases,
            "prompts": self.prompts,
            "promptsTruncated": self.truncated,
            "sourceSessionId": id,
            "startedAt": start,
            "turns": turns,
            "turnsStatus": "recorded",
        });
        let models = match owner {
            Owner::Itself => json!(segments(rows::segments(s, end))?),
            Owner::Root if s.models.len() == 1 => json!([{"model":s.model,"tokens":tokens(Default::default())}]),
            Owner::Root | Owner::Unknown => Value::Null,
        };
        let projection = json!({
            "calls": 1,
            "durationMs": s.active_ms,
            "modelSegments": models,
            "partial": s.is_partial,
            "tokens": (s.has_usage && owner == Owner::Itself).then(|| tokens(s.tokens.counts())),
            "tools": s.tools,
            "turns": s.turns,
        });
        Ok(Some(json!({"detail":detail,"projection":projection})))
    }
}

fn effort_kind(e: Option<&str>) -> &'static str {
    if e.is_some() { "recorded" } else { "default" }
}
fn cost_kind(c: Option<f64>) -> &'static str {
    if c.is_some() { "approximate" } else { "unknown" }
}

impl Finished {
    fn value(&self, index: usize, fallback: &str) -> Value {
        let model = |name: &str| {
            if name == "codex" {
                fallback.to_owned()
            } else {
                name.to_owned()
            }
        };
        let cost = self.turn.models.iter().try_fold(0.0, |sum, (name, t)| {
            Some(sum + rates_for(&model(name), self.end)?.cost(&t.counts()))
        });
        json!({
            "calls": null,
            "cost": cost,
            "costKind": cost_kind(cost),
            "durationMs": self.end.ms() - self.start.ms(),
            "effort": self.effort,
            "effortKind": effort_kind(self.effort.as_deref()),
            "endAt": self.end,
            "index": index,
            "intervals": [{ "startAt": self.start, "endAt": self.end }],
            "model": model(&self.model),
            "promptIds": self.turn.ids,
            "startAt": self.start,
            "timingStatus": "recorded",
            "tokens": tokens(self.turn.tokens.counts()),
            "tools": self.turn.tools,
        })
    }
}

fn children(metadata: &Metadata, id: &str) -> (Vec<Value>, Value) {
    let links = match metadata {
        Metadata::Missing => return (vec![], unavailable("harness-no-child-evidence")),
        Metadata::Failed => None,
        Metadata::Open(db) => threads::children(db, id).ok(),
    };
    let Some(links) = links else {
        return (vec![], unavailable("thread-metadata-unreadable"));
    };
    if links.is_empty() {
        return (vec![], complete());
    }
    let mut reasons = vec!["harness-no-spawn-evidence"];
    let omitted = links.len().saturating_sub(512);
    if omitted > 0 {
        reasons.push("child-budget");
    }
    let items = links
        .into_iter()
        .take(512)
        .map(|(id, name)| {
            json!({
                "agentType": null,
                "evidence": "codex-thread-edge",
                "label": name,
                "sourceSessionId": id,
                "spawnTurnIndex": null,
            })
        })
        .collect();
    (items, fact("partial", Some(omitted as u64), &reasons))
}

fn valid(id: &str) -> bool {
    id.len() <= 128
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

struct Histories<'a> {
    places: CodexPlaces,
    listed: files::ListedFiles,
    zone: TimeZone,
    cancel: &'a CancellationToken,
}

impl Histories<'_> {
    fn read(&self, path: &Path, bytes: u64, mut capture: Option<&mut Capture>) -> Result<(Reading, u64), Error> {
        let mut limits = Budget::default().limits();
        limits.file_bytes = bytes;
        let (_, result) = files::read_where_it_went(path, &self.places.archived_sessions, |found| {
            let mut snapshot = capture.as_ref().map(|_| Snapshot::open(found, limits)).transpose()?;
            // Copy selection and ownership only need counters, never timings.
            let measure = capture.is_some();
            let mut pass = |from, detail: Option<&mut Capture>| {
                let mut window = Window::new(from);
                let mut observe = |start, end| {
                    if measure {
                        window.add(start, end);
                    }
                };
                let mut reader = RolloutReader::new(&self.zone);
                reader.activity = Some(&mut observe);
                reader.detail = detail;
                let whole = match &mut snapshot {
                    Some(input) => input.read(found, self.cancel, |line| reader.visit(line))?,
                    None => read_records(found, limits, self.cancel, |line| reader.visit(line))?,
                };
                let session = reader.finish(whole.oversized);
                Ok::<_, crate::input::HistoryError>((session, whole.bytes, window.duration()))
            };
            if let Some(detail) = capture.as_deref_mut() {
                *detail = Capture::default();
            }
            let (mut session, bytes, (mut active, mut next)) = pass(i64::MIN, capture.as_deref_mut())?;
            while let Some(lower) = next {
                let (_, _, (duration, after)) = pass(lower, None)?;
                active += duration;
                next = after;
            }
            session.active_ms = active;
            Ok((
                Reading {
                    path: path.to_owned(),
                    session,
                },
                bytes,
            ))
        })?;
        Ok(result)
    }

    fn pick(&self, id: &str, mut capture: Option<&mut Capture>, remaining: &mut u64) -> Result<Option<Reading>, Error> {
        if !valid(id) {
            return Ok(None);
        }
        let mut paths = self
            .listed
            .paths
            .iter()
            .filter(|p| files::session_ids_in(files::stem_of_path(p)).any(|candidate| candidate == id))
            .peekable();
        let Some(first) = paths.next() else { return Ok(None) };
        let several = paths.peek().is_some();
        let mut best = None;
        for path in std::iter::once(first).chain(paths) {
            let (reading, bytes) = self.read(path, *remaining, if several { None } else { capture.take() })?;
            if capture.is_none() {
                *remaining = remaining.saturating_sub(bytes);
            }
            if reading.session.id.as_deref() == Some(id)
                && !reading.session.is_import()
                && best.as_ref().is_none_or(|prior| is_better(&reading, prior))
            {
                best = Some(reading);
            }
        }
        if several && let (Some(kept), Some(detail)) = (&best, capture) {
            let (r, _) = self.read(&kept.path, *remaining, Some(detail))?;
            return Ok((r.session.id.as_deref() == Some(id) && !r.session.is_import()).then_some(r));
        }
        Ok(best)
    }
}

pub(super) fn read(home: &Path, id: &str, cancel: &CancellationToken) -> Analysis {
    if !valid(id) {
        return Ok(None);
    }
    let places = CodexPlaces::below(home);
    let budget = Budget::default();
    let listed = files::list(&places, &budget, cancel)?;
    let incomplete = listed.is_incomplete();
    if listed
        .omitted
        .iter()
        .any(|name| files::session_ids_in(name).any(|s| s == id))
    {
        return Err(Error::Unreadable);
    }
    let files = Histories {
        places,
        listed,
        zone: TimeZone::system(),
        cancel,
    };
    let mut detail = Capture::default();
    let mut limit = budget.file_bytes;
    let Some(mut target) = files.pick(id, Some(&mut detail), &mut limit)? else {
        return if incomplete { Err(Error::Unreadable) } else { Ok(None) };
    };
    let mut metadata = Metadata::read(&files.places.databases, cancel);
    metadata.merge(&mut target.session);
    let mut remaining = 128 * 1024 * 1024;
    let mut ancestors = Vec::<Reading>::new();
    let mut parent = target.session.parent.clone();
    let mut unreadable = false;
    for _ in 0..32 {
        let Some(next) = parent else { break };
        if next == id || ancestors.iter().any(|r| r.session.id.as_ref() == Some(&next)) {
            break;
        }
        let mut ancestor = match files.pick(&next, None, &mut remaining) {
            Ok(Some(reading)) => reading,
            Ok(None) => break,
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(_) => {
                unreadable = true;
                break;
            }
        };
        metadata.merge(&mut ancestor.session);
        parent = ancestor.session.parent.clone();
        ancestors.push(ancestor);
    }
    let (owner, counts) = Sessions::new(&ancestors).owner(&target.session, &|_| incomplete || unreadable);
    target.session.tokens = counts;
    detail.result(&target.session, owner, &metadata)
}
