//! What a report comes to: sums, means and medians of all its Sessions and of its models, providers and harnesses. The
//! Rust counterpart of `packages/report-core/src/analytics.ts`.
//!
//! The sums of costs are doubles, so they depend on the order of the Sessions, which is the one of the report.

use std::cmp::Ordering;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::InvalidPrice;
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::usage_row::UsageRow;
use indexmap::IndexMap;
use serde::Serialize;

use super::number::count;

const RECENT_MS: f64 = 5.0 * 60_000.0;

/// The members are the ones of `AnalyticsSummary`, in its order.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analytics {
    pub session_count: u64,
    /// At the published prices, as far as they are known.
    pub total_cost: f64,
    /// The Sessions with a price for all of their work.
    pub priced_count: u64,
    pub unpriced_count: u64,
    /// Of the priced Sessions, like the median.
    pub mean_cost: f64,
    pub median_cost: f64,
    #[serde(rename = "linesA")]
    pub lines_added: f64,
    #[serde(rename = "linesD")]
    pub lines_deleted: f64,
    pub line_count: f64,
    #[serde(rename = "costPer100Lines")]
    pub cost_per_100_lines: Option<f64>,
    pub turns: f64,
    pub tools: f64,
    pub duration_ms: f64,
    pub duration_rows: u64,
    pub average_duration_ms: Option<f64>,
    /// The Sessions that were active in the last five minutes.
    pub recent_sessions: u64,
    pub by_model: Vec<Group>,
    pub by_provider: Vec<Group>,
    pub by_harness: Vec<Group>,
}

/// The members are the ones of `AnalyticsGroup`, in its order.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub key: String,
    /// The harness and the provider of its first Session.
    pub harness: String,
    pub provider: String,
    pub sessions: u64,
    pub priced: u64,
    pub unpriced: u64,
    pub usage_unavailable: u64,
    pub ambiguous: u64,
    pub fresh: f64,
    pub inp: f64,
    pub cache: f64,
    pub cache_hit_pct: f64,
    pub cost_sum: f64,
    pub cost_per_session: Option<f64>,
    pub median_cost: Option<f64>,
    #[serde(rename = "linesA")]
    pub lines_added: f64,
    #[serde(rename = "linesD")]
    pub lines_deleted: f64,
    pub line_count: f64,
    #[serde(rename = "costPer100Lines")]
    pub cost_per_100_lines: Option<f64>,
    pub cost_percent: f64,
    pub turns: f64,
    pub tools: f64,
    pub unpriced_fresh_tokens: f64,
}

/// What one Session adds to a group.
struct Share<'a> {
    row: &'a UsageRow,
    fresh: f64,
    input: f64,
    cache: f64,
    lines: [f64; 2],
    turns: f64,
    tools: f64,
    /// `None` when a part of the work has no price.
    priced_cost: Option<f64>,
    /// What is known of the cost otherwise.
    known_cost: f64,
    unpriced_fresh_tokens: f64,
}

/// The sums of a group. The members that are calculated from others are left for the end.
struct Draft {
    group: Group,
    costs: Vec<f64>,
    priced_cost: f64,
}

type Drafts = IndexMap<String, Draft>;

/// Give it one Session after the other, in the order of the report.
pub(super) struct Calculation {
    /// A Session that was active from then on is recent.
    recent_from: f64,
    sums: Analytics,
    priced_costs: Vec<f64>,
    priced_cost: f64,
    model_cost: f64,
    models: Drafts,
    providers: Drafts,
    harnesses: Drafts,
}

impl Calculation {
    pub(super) fn at(now: Instant) -> Self {
        Self {
            recent_from: exact(now) - RECENT_MS,
            sums: Analytics {
                session_count: 0,
                total_cost: 0.0,
                priced_count: 0,
                unpriced_count: 0,
                mean_cost: 0.0,
                median_cost: 0.0,
                lines_added: 0.0,
                lines_deleted: 0.0,
                line_count: 0.0,
                cost_per_100_lines: None,
                turns: 0.0,
                tools: 0.0,
                duration_ms: 0.0,
                duration_rows: 0,
                average_duration_ms: None,
                recent_sessions: 0,
                by_model: Vec::new(),
                by_provider: Vec::new(),
                by_harness: Vec::new(),
            },
            priced_costs: Vec::new(),
            priced_cost: 0.0,
            model_cost: 0.0,
            models: Drafts::new(),
            providers: Drafts::new(),
            harnesses: Drafts::new(),
        }
    }

    pub(super) fn add(&mut self, row: &UsageRow) -> Result<(), InvalidPrice> {
        let price = row.api_price()?;
        let share = Share {
            row,
            fresh: count(row.fresh_tokens()),
            input: count(row.tok_in),
            cache: count(row.tok_cr),
            lines: [row.lines_added, row.lines_deleted].map(|lines| count(lines.unwrap_or(0))),
            turns: count(row.turns),
            tools: count(row.tools),
            priced_cost: row.priced_cost(),
            known_cost: price.known_cost,
            unpriced_fresh_tokens: count(price.unpriced_fresh_tokens),
        };
        self.add_to_sums(&share);
        add_to(&mut self.providers, &row.provider, &share);
        add_to(&mut self.harnesses, &row.harness, &share);
        for contribution in row.contributions()? {
            let (segment, tokens) = (&contribution.segment, contribution.segment.tokens());
            self.model_cost += segment.cost_approx;
            let share = Share {
                row,
                fresh: count(tokens.fresh()),
                input: count(tokens.input),
                cache: count(tokens.cache_read),
                // Nobody knows which model wrote a line or called a tool.
                lines: [0.0; 2],
                turns: 0.0,
                tools: 0.0,
                priced_cost: segment.cost_known.then_some(segment.cost_approx),
                known_cost: segment.cost_approx,
                unpriced_fresh_tokens: count(contribution.price.unpriced_fresh_tokens),
            };
            add_to(&mut self.models, &contribution.key, &share);
        }
        Ok(())
    }

    fn add_to_sums(&mut self, share: &Share<'_>) {
        let sums = &mut self.sums;
        let [added, deleted] = share.lines;
        sums.session_count += 1;
        sums.total_cost += share.known_cost;
        if let Some(cost) = share.priced_cost {
            sums.priced_count += 1;
            self.priced_cost += cost;
            self.priced_costs.push(cost);
        } else {
            sums.unpriced_count += 1;
        }
        sums.lines_added += added;
        sums.lines_deleted += deleted;
        sums.turns += share.turns;
        sums.tools += share.tools;
        if let Some(duration) = share.row.duration_ms.filter(|duration| *duration > 0.0) {
            sums.duration_ms += duration;
            sums.duration_rows += 1;
        }
        if share.row.active_at().map_or(0.0, exact) >= self.recent_from {
            sums.recent_sessions += 1;
        }
    }

    pub(super) fn finish(self) -> Analytics {
        let Analytics {
            total_cost,
            lines_added,
            lines_deleted,
            duration_ms,
            duration_rows,
            ..
        } = self.sums;
        let line_count = lines_added + lines_deleted;
        Analytics {
            mean_cost: self.priced_cost / count(self.sums.priced_count.max(1)),
            median_cost: median(self.priced_costs).unwrap_or(0.0),
            line_count,
            cost_per_100_lines: (line_count > 0.0).then_some(self.priced_cost / line_count * 100.0),
            average_duration_ms: (duration_rows > 0).then_some(duration_ms / count(duration_rows)),
            by_model: finished(self.models, self.model_cost),
            by_provider: finished(self.providers, total_cost),
            by_harness: finished(self.harnesses, total_cost),
            ..self.sums
        }
    }
}

fn add_to(drafts: &mut Drafts, key: &str, share: &Share<'_>) {
    if let Some(draft) = drafts.get_mut(key) {
        draft.add(share);
        return;
    }
    let mut draft = Draft::of(key, share.row);
    draft.add(share);
    drafts.insert(key.to_owned(), draft);
}

impl Draft {
    fn of(key: &str, first: &UsageRow) -> Self {
        Self {
            group: Group {
                key: key.to_owned(),
                harness: first.harness.clone(),
                provider: first.provider.clone(),
                sessions: 0,
                priced: 0,
                unpriced: 0,
                usage_unavailable: 0,
                ambiguous: 0,
                fresh: 0.0,
                inp: 0.0,
                cache: 0.0,
                cache_hit_pct: 0.0,
                cost_sum: 0.0,
                cost_per_session: None,
                median_cost: None,
                lines_added: 0.0,
                lines_deleted: 0.0,
                line_count: 0.0,
                cost_per_100_lines: None,
                cost_percent: 0.0,
                turns: 0.0,
                tools: 0.0,
                unpriced_fresh_tokens: 0.0,
            },
            costs: Vec::new(),
            priced_cost: 0.0,
        }
    }

    fn add(&mut self, share: &Share<'_>) {
        let group = &mut self.group;
        let [added, deleted] = share.lines;
        group.sessions += 1;
        group.usage_unavailable += u64::from(share.row.usage_unavailable == Some(true));
        group.ambiguous += u64::from(share.row.ambiguous == Some(true));
        group.fresh += share.fresh;
        group.inp += share.input;
        group.cache += share.cache;
        group.lines_added += added;
        group.lines_deleted += deleted;
        group.turns += share.turns;
        group.tools += share.tools;
        if let Some(cost) = share.priced_cost {
            group.priced += 1;
            group.cost_sum += cost;
            self.priced_cost += cost;
            self.costs.push(cost);
        } else {
            group.unpriced += 1;
            group.cost_sum += share.known_cost;
        }
        group.unpriced_fresh_tokens += share.unpriced_fresh_tokens;
    }

    fn finish(self, total_cost: f64) -> Group {
        let group = self.group;
        let line_count = group.lines_added + group.lines_deleted;
        let read = group.inp + group.cache;
        Group {
            cache_hit_pct: if read > 0.0 { group.cache / read * 100.0 } else { 0.0 },
            cost_per_session: (group.priced > 0).then(|| self.priced_cost / count(group.priced)),
            median_cost: median(self.costs),
            line_count,
            cost_per_100_lines: (line_count > 0.0 && group.priced > 0).then(|| self.priced_cost / line_count * 100.0),
            cost_percent: if total_cost > 0.0 {
                group.cost_sum / total_cost * 100.0
            } else {
                0.0
            },
            ..group
        }
    }
}

/// The groups, the costliest first.
fn finished(drafts: Drafts, total_cost: f64) -> Vec<Group> {
    let mut groups: Vec<Group> = drafts.into_values().map(|draft| draft.finish(total_cost)).collect();
    groups.sort_by(|left, right| {
        let by_cost = right.cost_sum.partial_cmp(&left.cost_sum).unwrap_or(Ordering::Equal);
        by_cost.then_with(|| utf16_order(&left.key, &right.key))
    });
    groups
}

/// `None` when there is nothing to have a middle.
fn median(mut costs: Vec<f64>) -> Option<f64> {
    costs.sort_by(f64::total_cmp);
    let middle = costs.len() / 2;
    let upper = *costs.get(middle)?;
    if costs.len() % 2 == 1 {
        return Some(upper);
    }
    let lower = *costs.get(middle.checked_sub(1)?)?;
    Some((lower + upper) / 2.0)
}

/// A moment as a number. A date has far less than the 53 bits of a double.
#[expect(clippy::cast_precision_loss, reason = "a date is an exact double")]
const fn exact(at: Instant) -> f64 {
    at.ms() as f64
}
