//! What a report says of all its Sessions together, and by model, provider and harness. The counterpart of
//! `packages/report-core/src/analytics.ts`.
//!
//! The sums are made in the order of the report, one Session after the other: a sum of doubles depends on it.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::InvalidPrice;
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::usage_row::{ModelContribution, UsageRow};
use serde::Serialize;

/// A Session that was active so long before the report, or later, is recent.
const RECENT_MS: i64 = 5 * 60 * 1000;

/// The names that Sessions share, each told by a number.
#[derive(Debug, Default)]
pub(super) struct Names {
    numbers: HashMap<String, usize>,
    names: Vec<String>,
}

impl Names {
    fn number(&mut self, name: &str) -> usize {
        if let Some(number) = self.numbers.get(name) {
            return *number;
        }
        let number = self.names.len();
        self.numbers.insert(name.to_owned(), number);
        self.names.push(name.to_owned());
        number
    }

    fn name(&self, number: usize) -> &str {
        self.names.get(number).map_or("", String::as_str)
    }
}

/// What one Session adds.
#[derive(Debug)]
pub(super) struct SessionNumbers {
    pub(super) active_at: Option<Instant>,
    harness: usize,
    provider: usize,
    duration_ms: Option<f64>,
    amounts: Amounts,
    models: Vec<(usize, Amounts)>,
}

/// What a Session, or one of its models, adds to a group.
#[derive(Clone, Copy, Debug)]
struct Amounts {
    is_unavailable: bool,
    is_ambiguous: bool,
    fresh: u64,
    input: u64,
    cache: u64,
    /// All that is known of the cost.
    known_cost: f64,
    /// The cost, when all of it is known.
    priced_cost: Option<f64>,
    lines_added: u64,
    lines_deleted: u64,
    turns: u64,
    tools: u64,
    unpriced_fresh_tokens: u64,
}

impl SessionNumbers {
    pub(super) fn of(row: &UsageRow, names: &mut Names) -> Result<Self, InvalidPrice> {
        let price = row.api_price()?;
        let amounts = Amounts {
            is_unavailable: row.usage_unavailable == Some(true),
            is_ambiguous: row.ambiguous == Some(true),
            fresh: row.fresh_tokens(),
            input: row.tok_in,
            cache: row.tok_cr,
            known_cost: price.known_cost,
            priced_cost: row.priced_cost(),
            lines_added: row.lines_added.unwrap_or(0),
            lines_deleted: row.lines_deleted.unwrap_or(0),
            turns: row.turns,
            tools: row.tools,
            unpriced_fresh_tokens: price.unpriced_fresh_tokens,
        };
        let of_model = |ModelContribution { key, segment, price }| {
            let of_model = Amounts {
                fresh: segment.tokens().fresh(),
                input: segment.tok_in,
                cache: segment.tok_cr,
                known_cost: segment.cost_approx,
                priced_cost: segment.cost_known.then_some(segment.cost_approx),
                // A Session says how much it changed, not which of its models did.
                lines_added: 0,
                lines_deleted: 0,
                turns: 0,
                tools: 0,
                unpriced_fresh_tokens: price.unpriced_fresh_tokens,
                ..amounts
            };
            (names.number(&key), of_model)
        };
        let models = row.contributions()?.into_iter().map(of_model).collect();
        Ok(Self {
            active_at: row.active_at(),
            harness: names.number(&row.harness),
            provider: names.number(&row.provider),
            duration_ms: row.duration_ms,
            amounts,
            models,
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Analytics {
    session_count: usize,
    total_cost: f64,
    priced_count: usize,
    unpriced_count: usize,
    mean_cost: f64,
    median_cost: f64,
    #[serde(rename = "linesA")]
    lines_added: u64,
    #[serde(rename = "linesD")]
    lines_deleted: u64,
    line_count: u64,
    #[serde(rename = "costPer100Lines")]
    cost_per_100_lines: Option<f64>,
    turns: u64,
    tools: u64,
    duration_ms: f64,
    duration_rows: usize,
    average_duration_ms: Option<f64>,
    recent_sessions: usize,
    by_model: Vec<Group>,
    by_provider: Vec<Group>,
    by_harness: Vec<Group>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    key: String,
    harness: String,
    provider: String,
    sessions: usize,
    priced: usize,
    unpriced: usize,
    usage_unavailable: usize,
    ambiguous: usize,
    fresh: u64,
    inp: u64,
    cache: u64,
    cache_hit_pct: f64,
    cost_sum: f64,
    cost_per_session: Option<f64>,
    median_cost: Option<f64>,
    #[serde(rename = "linesA")]
    lines_added: u64,
    #[serde(rename = "linesD")]
    lines_deleted: u64,
    line_count: u64,
    #[serde(rename = "costPer100Lines")]
    cost_per_100_lines: Option<f64>,
    cost_percent: f64,
    turns: u64,
    tools: u64,
    unpriced_fresh_tokens: u64,
}

impl Analytics {
    /// `sessions` are in the order of the report, which is made at `now`.
    pub(super) fn of(sessions: &[SessionNumbers], names: &Names, now: Instant) -> Self {
        let of_sessions = || sessions.iter().map(|session| &session.amounts);
        // A sum that no counter holds is none that a report can tell.
        let total = |count: fn(&Amounts) -> u64| of_sessions().map(count).fold(0, u64::saturating_add);
        let mut priced_costs: Vec<f64> = of_sessions().filter_map(|amounts| amounts.priced_cost).collect();
        let fully_priced = sum(priced_costs.iter().copied());
        let total_cost = sum(of_sessions().map(|amounts| amounts.known_cost));
        let lines_added = total(|amounts| amounts.lines_added);
        let lines_deleted = total(|amounts| amounts.lines_deleted);
        let line_count = lines_added.saturating_add(lines_deleted);
        let durations = || {
            sessions
                .iter()
                .filter_map(|session| session.duration_ms.filter(|ms| *ms > 0.0))
        };
        let (duration_rows, duration_ms) = (durations().count(), sum(durations()));
        let recent_from = now.ms().saturating_sub(RECENT_MS);
        let is_recent = |session: &&SessionNumbers| session.active_at.map_or(0, Instant::ms) >= recent_from;
        let by = |name: fn(&SessionNumbers) -> usize| {
            let sessions = sessions.iter().map(|session| (name(session), session, session.amounts));
            groups(sessions, names, total_cost)
        };
        let models = || {
            sessions.iter().flat_map(|session| {
                let of_model = move |(model, amounts): &'_ (usize, Amounts)| (*model, session, *amounts);
                session.models.iter().map(of_model)
            })
        };
        let models_cost = sum(models().map(|(_, _, amounts)| amounts.known_cost));
        Self {
            session_count: sessions.len(),
            total_cost,
            priced_count: priced_costs.len(),
            unpriced_count: sessions.len() - priced_costs.len(),
            mean_cost: fully_priced / number(priced_costs.len().max(1)),
            median_cost: median(&mut priced_costs),
            lines_added,
            lines_deleted,
            line_count,
            cost_per_100_lines: (line_count > 0).then(|| (fully_priced / amount(line_count)) * 100.0),
            turns: total(|amounts| amounts.turns),
            tools: total(|amounts| amounts.tools),
            duration_ms,
            duration_rows,
            average_duration_ms: (duration_rows > 0).then(|| duration_ms / number(duration_rows)),
            recent_sessions: sessions.iter().filter(is_recent).count(),
            by_model: groups(models(), names, models_cost),
            by_provider: by(|session| session.provider),
            by_harness: by(|session| session.harness),
        }
    }
}

/// A group while its Sessions are counted.
#[derive(Default)]
struct Draft {
    harness: usize,
    provider: usize,
    sessions: usize,
    unavailable: usize,
    ambiguous: usize,
    fresh: u64,
    input: u64,
    cache: u64,
    cost: f64,
    priced_costs: Vec<f64>,
    lines_added: u64,
    lines_deleted: u64,
    turns: u64,
    tools: u64,
    unpriced_fresh_tokens: u64,
}

/// The groups, the most expensive first.
fn groups<'a>(
    items: impl Iterator<Item = (usize, &'a SessionNumbers, Amounts)>,
    names: &Names,
    total_cost: f64,
) -> Vec<Group> {
    let mut drafts: HashMap<usize, Draft> = HashMap::new();
    for (key, session, amounts) in items {
        let draft = drafts.entry(key).or_insert_with(|| Draft {
            // The group is named by its first Session.
            harness: session.harness,
            provider: session.provider,
            ..Draft::default()
        });
        draft.sessions += 1;
        draft.unavailable += usize::from(amounts.is_unavailable);
        draft.ambiguous += usize::from(amounts.is_ambiguous);
        draft.fresh = draft.fresh.saturating_add(amounts.fresh);
        draft.input = draft.input.saturating_add(amounts.input);
        draft.cache = draft.cache.saturating_add(amounts.cache);
        draft.lines_added = draft.lines_added.saturating_add(amounts.lines_added);
        draft.lines_deleted = draft.lines_deleted.saturating_add(amounts.lines_deleted);
        draft.turns = draft.turns.saturating_add(amounts.turns);
        draft.tools = draft.tools.saturating_add(amounts.tools);
        draft.unpriced_fresh_tokens = draft
            .unpriced_fresh_tokens
            .saturating_add(amounts.unpriced_fresh_tokens);
        draft.cost += amounts.priced_cost.unwrap_or(amounts.known_cost);
        draft.priced_costs.extend(amounts.priced_cost);
    }
    let mut groups: Vec<Group> = drafts
        .into_iter()
        .map(|(key, draft)| draft.finish(names.name(key), names, total_cost))
        .collect();
    groups.sort_by(|left, right| {
        right
            .cost_sum
            .total_cmp(&left.cost_sum)
            .then_with(|| utf16_order(&left.key, &right.key))
    });
    groups
}

impl Draft {
    fn finish(mut self, key: &str, names: &Names, total_cost: f64) -> Group {
        let priced = self.priced_costs.len();
        let is_priced = priced > 0;
        let priced_cost = sum(self.priced_costs.iter().copied());
        let line_count = self.lines_added.saturating_add(self.lines_deleted);
        let read = self.input.saturating_add(self.cache);
        let share = |part: f64, whole: f64| if whole > 0.0 { (part / whole) * 100.0 } else { 0.0 };
        Group {
            key: key.to_owned(),
            harness: names.name(self.harness).to_owned(),
            provider: names.name(self.provider).to_owned(),
            sessions: self.sessions,
            priced,
            unpriced: self.sessions - priced,
            usage_unavailable: self.unavailable,
            ambiguous: self.ambiguous,
            fresh: self.fresh,
            inp: self.input,
            cache: self.cache,
            cache_hit_pct: share(amount(self.cache), amount(read)),
            cost_sum: self.cost,
            cost_per_session: is_priced.then(|| priced_cost / number(priced)),
            median_cost: is_priced.then(|| median(&mut self.priced_costs)),
            lines_added: self.lines_added,
            lines_deleted: self.lines_deleted,
            line_count,
            cost_per_100_lines: (is_priced && line_count > 0).then(|| (priced_cost / amount(line_count)) * 100.0),
            cost_percent: share(self.cost, total_cost),
            turns: self.turns,
            tools: self.tools,
            unpriced_fresh_tokens: self.unpriced_fresh_tokens,
        }
    }
}

/// The sum of doubles from left to right, from a positive zero.
pub(super) fn sum(values: impl Iterator<Item = f64>) -> f64 {
    values.fold(0.0, |total, value| total + value)
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_by(f64::total_cmp);
    let at = |index: usize| values.get(index).copied().unwrap_or(0.0);
    let middle = values.len() / 2;
    if values.len().is_multiple_of(2) && middle > 0 {
        return (at(middle - 1) + at(middle)) / 2.0;
    }
    at(middle)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a counter and its sums are exact doubles, or JavaScript would have lost the same digits"
)]
fn amount(count: u64) -> f64 {
    count as f64
}

fn number(count: usize) -> f64 {
    amount(u64::try_from(count).unwrap_or(u64::MAX))
}
