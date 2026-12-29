//! The calls of models in a Session, and what they come to.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pricing::rates_for;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, ModelSegment, TokenCounts};
use jiff::tz::TimeZone;
use rusqlite::{Row, types::ValueRef};
use serde::{Deserialize, Serialize};

use super::fields::{amount, count_or_zero, instant, name};

/// Its work is in the histories of Claude Code too, since OpenCode has it done by the client of Claude, and is counted
/// there.
const PROVIDER_OF_ANOTHER_HARNESS: &str = "claude-agent";

/// The names of the providers and of the models. There are few of them, and each call has two.
#[derive(Default)]
pub(super) struct Names(HashSet<Rc<str>>);

impl Names {
    fn shared(&mut self, name: &str) -> Rc<str> {
        if let Some(known) = self.0.get(name) {
            return Rc::clone(known);
        }
        let name: Rc<str> = name.into();
        self.0.insert(Rc::clone(&name));
        name
    }
}

/// One call of a model.
#[derive(Clone)]
pub(super) struct Call {
    pub(super) provider: Rc<str>,
    pub(super) model: Rc<str>,
    pub(super) start: Option<Instant>,
    pub(super) end: Option<Instant>,
    pub(super) tokens: TokenCounts,
    /// In US dollars, when OpenCode says it.
    pub(super) cost: Option<f64>,
}

pub(super) enum Message {
    Call(Call),
    /// It says nothing of tokens, so no model was asked.
    Idle,
    /// Counters that make no sense. What they stand for is lost.
    Refused,
}

impl Message {
    /// Reads the columns of the messages of a layout after the ids.
    pub(super) fn read(row: &Row<'_>, names: &mut Names, zone: &TimeZone) -> Result<Self, rusqlite::Error> {
        let counters = [
            row.get_ref(6)?,
            row.get_ref(7)?,
            row.get_ref(8)?,
            row.get_ref(9)?,
            row.get_ref(10)?,
        ];
        let is_object = matches!(row.get_ref(11)?, ValueRef::Text(b"object"));
        if !is_object && counters.iter().all(|counter| *counter == ValueRef::Null) {
            return Ok(Self::Idle);
        }
        let (Some(tokens), Some(cost)) = (tokens_of(counters), amount(row.get_ref(12)?)) else {
            return Ok(Self::Refused);
        };
        Ok(Self::Call(Call {
            provider: names.shared(&name(row.get_ref(2)?)),
            model: names.shared(&name(row.get_ref(3)?)),
            start: instant(row.get_ref(4)?, zone),
            end: instant(row.get_ref(5)?, zone),
            tokens,
            cost,
        }))
    }
}

/// `None` when one of them is no counter, or when no counter holds them together.
fn tokens_of(counters: [ValueRef<'_>; 5]) -> Option<TokenCounts> {
    let [input, output, reasoning, cache_read, cache_write] = counters.map(count_or_zero);
    let tokens = TokenCounts {
        input: input?,
        output: exact_sum(output?, reasoning?)?,
        cache_read: cache_read?,
        cache_write: cache_write?,
    };
    (tokens.total() <= MAX_EXACT_INTEGER).then_some(tokens)
}

fn exact_sum(left: u64, right: u64) -> Option<u64> {
    left.checked_add(right).filter(|sum| *sum <= MAX_EXACT_INTEGER)
}

impl Call {
    pub(super) fn is_of_another_harness(&self) -> bool {
        &*self.provider == PROVIDER_OF_ANOTHER_HARNESS
    }

    /// Before the ones without a date, as the layouts are read one after the other.
    pub(super) fn order(&self) -> (bool, Option<Instant>) {
        (self.start.is_none(), self.start)
    }

    /// How long it took, and `None` when it does not say both dates or ends before it begins.
    pub(super) fn interval(&self) -> Option<(Instant, Instant)> {
        self.start.zip(self.end).filter(|(start, end)| start <= end)
    }
}

/// What the calls of a Session come to.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(super) struct Work {
    pub(super) calls: u64,
    pub(super) start: Option<Instant>,
    pub(super) end: Option<Instant>,
    /// While at least one call went on.
    pub(super) active_ms: i64,
    /// Of at least one call it is not known how long it took, or it is counted elsewhere.
    pub(super) is_partial: bool,
    /// In the order in which they were asked first.
    pub(super) segments: Vec<ModelSegment>,
    /// The model that did most, with its provider.
    pub(super) model: String,
    /// Who was paid, as a report names it.
    pub(super) payee: String,
    /// `None` when OpenCode does not say it of every call.
    pub(super) cost: Option<f64>,
}

/// What the calls of each model come to.
#[derive(Default)]
struct Shares {
    /// In the order in which they were asked first.
    segments: Vec<ModelSegment>,
    /// The place of each model, by its provider and its name.
    places: HashMap<(Rc<str>, Rc<str>), usize>,
    /// And by both as they are written, for each may hold a slash, and two pairs may be written the same way.
    places_as_written: HashMap<String, usize>,
}

impl Shares {
    fn of(&mut self, call: &Call) -> &mut ModelSegment {
        let names = (Rc::clone(&call.provider), Rc::clone(&call.model));
        let place = *self.places.entry(names).or_insert_with_key(|(provider, model)| {
            let written = format!("{provider}/{model}");
            *self.places_as_written.entry(written).or_insert_with_key(|written| {
                self.segments.push(ModelSegment::empty(written.clone()));
                self.segments.len() - 1
            })
        });
        &mut self.segments[place]
    }
}

impl Work {
    /// `None` when a sum is larger than a counter. A call without any date has the prices of `now`.
    pub(super) fn of(calls: &[Call], now: Instant) -> Option<Self> {
        let mut shares = Shares::default();
        let mut all = TokenCounts::default();
        for call in calls {
            all = sum_of(&all, &call.tokens)?;
            let at = call.end.or(call.start).unwrap_or(now);
            let rates = rates_for(&call.model, at);
            shares.of(call).add(&ModelSegment {
                cost_approx: rates.map_or(0.0, |rates| rates.cost(&call.tokens)),
                cost_known: rates.is_some(),
                tok_cr: call.tokens.cache_read,
                tok_cw: call.tokens.cache_write,
                tok_in: call.tokens.input,
                tok_out: call.tokens.output,
                ..ModelSegment::empty(String::new())
            });
        }
        let segments = shares.segments;
        let most = segments.iter().map(|segment| segment.tokens().total()).max()?;
        // The first one of several that did as much.
        let dominant = segments.iter().find(|segment| segment.tokens().total() == most)?;
        let model = dominant.model.clone();
        let started = || calls.iter().filter(|call| call.start.is_some());
        let mut intervals: Vec<_> = calls.iter().filter_map(Call::interval).collect();
        Some(Self {
            calls: u64::try_from(calls.len()).ok()?,
            start: started().filter_map(|call| call.start).min(),
            end: started().filter_map(|call| call.end.or(call.start)).max(),
            is_partial: intervals.len() < calls.len(),
            active_ms: length_of_union(&mut intervals),
            payee: payee_of(calls, &model)?,
            cost: cost_of(calls.iter())?,
            segments,
            model,
        })
    }
}

pub(super) fn sum_of(left: &TokenCounts, right: &TokenCounts) -> Option<TokenCounts> {
    let sum = TokenCounts {
        input: left.input.checked_add(right.input)?,
        output: left.output.checked_add(right.output)?,
        cache_read: left.cache_read.checked_add(right.cache_read)?,
        cache_write: left.cache_write.checked_add(right.cache_write)?,
    };
    (sum.total() <= MAX_EXACT_INTEGER).then_some(sum)
}

/// What the calls cost by OpenCode, when it says it of each. The outer `None` is a sum past all numbers.
fn cost_of<'calls>(mut calls: impl Iterator<Item = &'calls Call>) -> Option<Option<f64>> {
    let (mut sum, mut is_known) = (0.0, true);
    calls.try_for_each(|call| {
        sum += call.cost.unwrap_or(0.0);
        is_known &= call.cost.is_some();
        sum.is_finite().then_some(())
    })?;
    Some(is_known.then_some(sum))
}

/// Who was paid for the model that did most.
fn payee_of(calls: &[Call], model: &str) -> Option<String> {
    let provider = model.split_once('/').map_or(model, |(provider, _)| provider);
    let mut paid = calls.iter().filter(|call| &*call.provider == provider).peekable();
    // A provider with a slash in its name is cut there, and nobody knows then what its calls cost.
    let is_paid = paid.peek().is_some();
    Some(match provider {
        // The subscription costs nothing by the call.
        "openai" => match cost_of(paid)?.filter(|_| is_paid) {
            None => "OpenAI via OpenCode".to_owned(),
            Some(cost) if cost > 0.0 => "OpenAI API".to_owned(),
            Some(_) => "Codex sub (OC)".to_owned(),
        },
        "anthropic" => "Anthropic API".to_owned(),
        "opencode" => "OpenCode Zen".to_owned(),
        "opencode-go" => "OpenCode Go".to_owned(),
        "cursor" => "via Cursor (OC)".to_owned(),
        _ => provider.to_owned(),
    })
}

/// How long at least one of them lasted.
pub(super) fn length_of_union(intervals: &mut [(Instant, Instant)]) -> i64 {
    intervals.sort_unstable();
    let mut reached = i64::MIN;
    intervals.iter().fold(0, |length, (start, end)| {
        let start = start.ms().max(reached);
        reached = reached.max(end.ms());
        length + (end.ms() - start).max(0)
    })
}
