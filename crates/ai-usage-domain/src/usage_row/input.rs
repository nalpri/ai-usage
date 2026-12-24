//! From what a harness says of a Session to its row.

use super::{
    MAX_MODEL_SEGMENTS, ModelSegment, OriginProvenance, RowSource, SessionOrigin, TitleSource, TokenCounts,
    UNSEGMENTED_MODELS, UsageRow,
};
use crate::instant::Instant;
use crate::pricing::rates_for;

/// What a collector read of a Session. Start from the default: it knows nothing.
#[derive(Clone, Debug, Default)]
pub struct UsageRowInput {
    pub harness: String,
    pub provider: String,
    pub name: String,
    pub title_source: Option<TitleSource>,
    pub origin: Option<SessionOrigin>,
    pub origin_provenance: Option<OriginProvenance>,
    pub project: String,
    pub source: RowSource,
    pub date: Option<Instant>,
    pub end_date: Option<Instant>,
    pub duration: Duration,
    pub model: String,
    /// The name to look the price up with, when it is not `model`.
    pub pricing_model: Option<String>,
    /// Every model that is named, or `None` when the harness only names one.
    pub models: Option<Vec<String>>,
    /// The work of each model. When there are some, they say the tokens and the cost of the row.
    pub model_segments: Vec<ModelSegment>,
    pub tokens: TokenCounts,
    pub cost: Cost,
    /// The cost at the published prices, when the harness gives better than the price of `model`.
    pub cost_approx: Option<f64>,
    pub cost_known: Option<bool>,
    pub cost_quota: Option<Option<f64>>,
    pub calls: u64,
    pub turns: u64,
    pub tools: u64,
    pub lines_added: Option<u64>,
    pub lines_deleted: Option<u64>,
    pub subagent: Option<bool>,
    pub partial: Option<bool>,
    pub usage_unavailable: Option<bool>,
    pub ambiguous: Option<bool>,
}

/// What was paid for the Session.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Cost {
    /// The published prices, as far as they are known.
    #[default]
    AtApiPrices,
    /// What the harness says, if it says something.
    Charged(Option<f64>),
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Duration {
    #[default]
    BetweenTheDates,
    Unknown,
    /// In milliseconds. A negative one is no duration.
    Measured(f64),
}

impl UsageRowInput {
    /// The row of the Session. A Session without a date has the prices of `now`.
    pub fn normalize(self, now: Instant) -> UsageRow {
        let segments = bounded(self.model_segments, &self.model);
        let has_model = segments.iter().any(|segment| segment.model == self.model);
        let model = match segments.first() {
            Some(first) if !has_model => first.model.clone(),
            _ => self.model.clone(),
        };
        let models = self.models.map(|named| {
            if segments.is_empty() {
                unique(std::iter::once(model.clone()).chain(named))
            } else {
                segments.iter().map(|segment| segment.model.clone()).collect()
            }
        });
        let (tokens, cost_approx, cost_known) = if segments.is_empty() {
            let priced = self.pricing_model.as_deref().unwrap_or(&self.model);
            let rates = rates_for(priced, self.end_date.or(self.date).unwrap_or(now));
            let cost = || rates.map_or(0.0, |rates| rates.cost(&self.tokens));
            (
                self.tokens,
                self.cost_approx.unwrap_or_else(cost),
                self.cost_known.unwrap_or(rates.is_some()),
            )
        } else {
            let mut all = ModelSegment::empty(String::new());
            segments.iter().for_each(|segment| all.add(segment));
            (all.tokens(), all.cost_approx, all.cost_known)
        };
        let duration_ms = match self.duration {
            Duration::BetweenTheDates => self.end_date.zip(self.date).map(|(end, start)| end.ms_since(start)),
            Duration::Unknown => None,
            Duration::Measured(ms) => Some(ms),
        };
        UsageRow {
            date: self.date,
            end_date: self.end_date,
            harness: self.harness,
            provider: self.provider,
            name: self.name,
            origin: self.origin,
            origin_provenance: self.origin_provenance,
            model,
            model_segments: (!segments.is_empty()).then_some(segments),
            models,
            project: self.project,
            tok_in: tokens.input,
            tok_out: tokens.output,
            tok_cr: tokens.cache_read,
            tok_cw: tokens.cache_write,
            cost_actual: match self.cost {
                Cost::Charged(amount) => amount,
                Cost::AtApiPrices => cost_known.then_some(cost_approx),
            },
            cost_quota: self.cost_quota,
            cost_approx,
            cost_known,
            calls: self.calls,
            // A Session that ends before it begins has a clock that is wrong, and no negative duration.
            duration_ms: duration_ms.filter(|duration| *duration >= 0.0),
            turns: self.turns,
            tools: self.tools,
            lines_added: self.lines_added,
            lines_deleted: self.lines_deleted,
            subagent: self.subagent,
            partial: self.partial,
            usage_unavailable: self.usage_unavailable,
            ambiguous: self.ambiguous,
            title_source: self.title_source,
            source: self.source,
            rtk: None,
        }
    }
}

/// One segment for each model, and no more than a row may hold. The dominant one is always among them.
fn bounded(segments: Vec<ModelSegment>, dominant: &str) -> Vec<ModelSegment> {
    let mut merged: Vec<ModelSegment> = Vec::new();
    for segment in segments {
        match merged.iter_mut().find(|other| other.model == segment.model) {
            Some(same) => same.add(&segment),
            None => {
                let mut only = ModelSegment::empty(segment.model.clone());
                only.add(&segment);
                merged.push(only);
            }
        }
    }
    if merged.len() <= MAX_MODEL_SEGMENTS {
        return merged;
    }
    let named = |segment: &ModelSegment| segment.model != UNSEGMENTED_MODELS;
    let mut kept: Vec<usize> = (0..merged.len()).filter(|index| named(&merged[*index])).collect();
    let dominant = kept.iter().copied().find(|index| merged[*index].model == dominant);
    kept.truncate(MAX_MODEL_SEGMENTS - 1);
    if let (Some(dominant), Some(last)) = (dominant, kept.last_mut()) {
        *last = dominant.max(*last);
    }
    let mut rest = ModelSegment::empty(UNSEGMENTED_MODELS.to_owned());
    let mut bounded = Vec::with_capacity(MAX_MODEL_SEGMENTS);
    for (index, segment) in merged.into_iter().enumerate() {
        if kept.contains(&index) {
            bounded.push(segment);
        } else {
            rest.add(&segment);
        }
    }
    bounded.push(rest);
    bounded
}

fn unique(names: impl Iterator<Item = String>) -> Vec<String> {
    let mut unique: Vec<String> = Vec::new();
    for name in names {
        if !unique.contains(&name) {
            unique.push(name);
        }
    }
    unique
}
