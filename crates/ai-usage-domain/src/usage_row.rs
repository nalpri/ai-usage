//! What is known of one Session: the Rust counterpart of `UsageRow` in `packages/report-core/src/types.ts`.
//!
//! A counter that a harness does not give is `None` where the row can say so, and never zero. The names of the members are
//! the ones of the stored JSON.

mod input;
pub(crate) mod members;

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

use crate::instant::Instant;
use crate::json_input::{self, ExactJson};
use crate::json_output::stringify;
use crate::model_identity::group_key;
use crate::provenance::{ApiPrice, InvalidPrice};
use crate::text::{cut, trimmed};

pub use input::{Cost, Duration, UsageRowInput};

/// What a row holds at most. The models that come after them are counted together.
pub const MAX_MODEL_SEGMENTS: usize = 64;
/// The name of the work of several models that was not told apart.
pub const UNSEGMENTED_MODELS: &str = "(multi-model, unsegmented)";
/// The largest integer that JavaScript counts to without a gap, which no counter may pass.
pub const MAX_EXACT_INTEGER: u64 = 9_007_199_254_740_991;
/// What the Desktop application gives a Session as a title is cut there.
const MAX_DESKTOP_TITLE_UNITS: usize = 256;

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRow {
    pub date: Option<Instant>,
    pub end_date: Option<Instant>,
    /// The name of the harness, as it is shown. `source.harness_key` is what to compare.
    pub harness: String,
    pub provider: String,
    pub name: String,
    pub origin: Option<SessionOrigin>,
    /// Why there is no origin.
    pub origin_provenance: Option<OriginProvenance>,
    /// The one that did most of the work.
    pub model: String,
    /// The work of each model. `None` when the harness does not tell it apart.
    pub model_segments: Option<Vec<ModelSegment>>,
    pub models: Option<Vec<String>>,
    pub project: String,
    #[serde(deserialize_with = "count")]
    pub tok_in: u64,
    #[serde(deserialize_with = "count")]
    pub tok_out: u64,
    #[serde(deserialize_with = "count")]
    pub tok_cr: u64,
    #[serde(deserialize_with = "count")]
    pub tok_cw: u64,
    /// In US dollars, like every cost here.
    pub cost_actual: Option<f64>,
    /// The value that a subscription gives the work. The outer `None` is a harness that has no such thing.
    #[serde(default, deserialize_with = "nullable")]
    pub cost_quota: Option<Option<f64>>,
    /// At the published prices. Only a part of the cost unless `cost_known`.
    pub cost_approx: f64,
    pub cost_known: bool,
    #[serde(deserialize_with = "count")]
    pub calls: u64,
    pub duration_ms: Option<f64>,
    #[serde(deserialize_with = "count")]
    pub turns: u64,
    #[serde(deserialize_with = "count")]
    pub tools: u64,
    #[serde(default, deserialize_with = "count_or_null")]
    pub lines_added: Option<u64>,
    #[serde(default, deserialize_with = "count_or_null")]
    pub lines_deleted: Option<u64>,
    pub subagent: Option<bool>,
    pub partial: Option<bool>,
    /// The harness gave no counters, so the zeros of this row are not measured.
    pub usage_unavailable: Option<bool>,
    pub ambiguous: Option<bool>,
    pub title_source: Option<TitleSource>,
    pub source: RowSource,
    /// Never in the stored row: the savings have a table of their own, and whoever reads both puts them here.
    #[serde(skip)]
    pub rtk: Option<RtkSavings>,
    /// The JSON of a stored name that was cut inside a character, where `name` has U+FFFD.
    #[serde(skip)]
    cut_name: Option<String>,
}

/// Where a Session was read. In the members that are `Option<Option<_>>`, the outer `None` is a member that is not there and
/// the inner one a `null`, which are two different contents to the digest of the row.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowSource {
    pub harness_key: String,
    pub launch_mode: Option<LaunchMode>,
    pub source_session_id: Option<String>,
    pub delegated_sessions: Option<Vec<DelegatedSession>>,
    #[serde(default, deserialize_with = "nullable")]
    pub parent_source_session_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub root_source_session_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub source_path: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub artifact_path: Option<Option<String>>,
    /// The repository, branches and pull requests of the Session, as it is stored.
    pub vcs: Option<Value>,
    /// A collector leaves both out. Whoever stores the row gives them.
    pub machine_id: Option<String>,
    pub machine_label: Option<String>,
}

/// How the harness says that the Session was started.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LaunchMode {
    Exec,
    Interactive,
}

/// A Session of another harness that this one started.
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegatedSession {
    /// Only `codex` so far.
    pub harness: String,
    pub source_session_id: String,
}

/// The tokens and the cost of one model in a row.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSegment {
    pub cost_approx: f64,
    pub cost_known: bool,
    pub model: String,
    #[serde(deserialize_with = "count")]
    pub tok_cr: u64,
    #[serde(deserialize_with = "count")]
    pub tok_cw: u64,
    #[serde(deserialize_with = "count")]
    pub tok_in: u64,
    #[serde(deserialize_with = "count")]
    pub tok_out: u64,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Deserialize, Serialize)]
pub struct TokenCounts {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RtkSavings {
    #[serde(rename = "rtkCommandCount", deserialize_with = "count")]
    pub command_count: u64,
    #[serde(rename = "rtkInputTokens", deserialize_with = "count")]
    pub input_tokens: u64,
    #[serde(rename = "rtkOutputTokens", deserialize_with = "count")]
    pub output_tokens: u64,
    #[serde(rename = "rtkSavedTokens", deserialize_with = "count")]
    pub saved_tokens: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionOrigin {
    Human,
    Subagent,
    /// An automated review.
    Classifier,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum OriginProvenance {
    /// The harness does not record it.
    OriginUnsupported,
    /// This Session does not.
    OriginAbsent,
    /// The history was read in part only.
    OriginDegraded,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TitleSource {
    Ai,
    FirstPrompt,
    AgentRole,
    Id,
    Desktop,
}

/// What a row adds to the model `key` of a report.
#[derive(Clone, Debug, PartialEq)]
pub struct ModelContribution {
    pub key: String,
    /// All the variants of the model together, under the name of the first.
    pub segment: ModelSegment,
    pub price: ApiPrice,
}

/// A sum that no counter holds is the largest number, which no row may have. So a damaged history ends in a row that is
/// refused, and never in a small number.
impl TokenCounts {
    pub const fn total(&self) -> u64 {
        added(&[self.input, self.output, self.cache_read, self.cache_write])
    }

    /// The tokens that were not read from the cache.
    pub const fn fresh(&self) -> u64 {
        added(&[self.input, self.output, self.cache_write])
    }
}

/// The sum of the counters as JavaScript makes it, one after the other: from 2^53 on, each step is rounded to a double. A
/// row with such a sum is stored, and its digest covers the sum.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "a sum below 2^53 is exact, and one that no counter holds becomes the largest number"
)]
const fn added(counters: &[u64]) -> u64 {
    let (mut sum, mut at) = (0.0, 0);
    while at < counters.len() {
        sum += counters[at] as f64;
        at += 1;
    }
    sum as u64
}

impl ModelSegment {
    /// No work of this model.
    pub const fn empty(model: String) -> Self {
        Self {
            cost_approx: 0.0,
            cost_known: true,
            model,
            tok_cr: 0,
            tok_cw: 0,
            tok_in: 0,
            tok_out: 0,
        }
    }

    pub const fn tokens(&self) -> TokenCounts {
        TokenCounts {
            input: self.tok_in,
            output: self.tok_out,
            cache_read: self.tok_cr,
            cache_write: self.tok_cw,
        }
    }

    /// Without tokens there is nothing to price.
    const fn is_cost_known(&self) -> bool {
        self.cost_known || self.tokens().total() == 0
    }

    /// Counts more work of the same model.
    pub fn add(&mut self, other: &Self) {
        self.cost_approx += other.cost_approx;
        self.cost_known &= other.is_cost_known();
        self.count(&other.tokens());
    }

    /// Counts more tokens, and says nothing of their price.
    pub const fn count(&mut self, tokens: &TokenCounts) {
        self.tok_cr = added(&[self.tok_cr, tokens.cache_read]);
        self.tok_cw = added(&[self.tok_cw, tokens.cache_write]);
        self.tok_in = added(&[self.tok_in, tokens.input]);
        self.tok_out = added(&[self.tok_out, tokens.output]);
    }

    pub fn api_price(&self) -> Result<ApiPrice, InvalidPrice> {
        ApiPrice::new(self.is_cost_known(), self.tokens().fresh(), self.cost_approx)
    }
}

impl UsageRow {
    /// Reads a stored row that was checked: `ai_usage_store::usage_row` knows the rules, this only the shape.
    pub fn from_stored(json: &str) -> Result<Self, serde_json::Error> {
        let mut row: Self = json_input::from_str(json)?;
        if row.name.contains('\u{fffd}') {
            let exact = ExactJson::read(json)?;
            row.cut_name = exact.value().get("name").and_then(|name| {
                let whole = stringify(name);
                let spelled = exact.spelled(&whole);
                // The mark that stands for a half may also be a character of the name itself.
                (spelled != whole).then(|| spelled.into_owned())
            });
        }
        Ok(row)
    }

    /// The name as JavaScript writes it in JSON, with the half of a character that it may end with.
    pub(crate) fn name_json(&self) -> String {
        let cut = self.cut_name.as_ref().filter(|_| self.name.contains('\u{fffd}'));
        cut.cloned()
            .unwrap_or_else(|| stringify(&Value::from(self.name.as_str())))
    }

    pub const fn tokens(&self) -> TokenCounts {
        TokenCounts {
            input: self.tok_in,
            output: self.tok_out,
            cache_read: self.tok_cr,
            cache_write: self.tok_cw,
        }
    }

    pub const fn token_total(&self) -> u64 {
        self.tokens().total()
    }

    pub const fn fresh_tokens(&self) -> u64 {
        self.tokens().fresh()
    }

    /// When the Session was last active.
    pub fn active_at(&self) -> Option<Instant> {
        self.end_date.or(self.date)
    }

    /// The lines that were added and deleted together, when at least one of the two is known.
    pub fn line_delta(&self) -> Option<u64> {
        match (self.lines_added, self.lines_deleted) {
            (None, None) => None,
            (added, deleted) => Some(added.unwrap_or(0).saturating_add(deleted.unwrap_or(0))),
        }
    }

    pub fn priced_cost(&self) -> Option<f64> {
        self.cost_known.then_some(self.cost_approx)
    }

    /// The work of each model. A row that does not tell it apart has it all under its model, or under
    /// [`UNSEGMENTED_MODELS`] when it names several.
    pub fn segments(&self) -> Vec<ModelSegment> {
        if let Some(segments) = self.model_segments.as_ref().filter(|segments| !segments.is_empty()) {
            return segments.clone();
        }
        let model = unsegmented_model(&self.model, self.models.as_deref().unwrap_or_default());
        vec![ModelSegment {
            cost_approx: self.cost_approx,
            cost_known: self.cost_known,
            model: model.to_owned(),
            tok_cr: self.tok_cr,
            tok_cw: self.tok_cw,
            tok_in: self.tok_in,
            tok_out: self.tok_out,
        }]
    }

    /// The work of each model of the report, in the order in which the row names them.
    pub fn contributions(&self) -> Result<Vec<ModelContribution>, InvalidPrice> {
        contributions_of(&self.segments())
    }

    pub fn api_price(&self) -> Result<ApiPrice, InvalidPrice> {
        let prices: Result<Vec<_>, _> = self.segments().iter().map(ModelSegment::api_price).collect();
        ApiPrice::combine(prices?)
    }

    /// Every model a filter finds this row by.
    pub fn model_keys(&self) -> Vec<String> {
        let segments = self.segments();
        let named = self.models.as_deref().filter(|models| !models.is_empty());
        let named = named.unwrap_or(std::slice::from_ref(&self.model));
        let names = segments.iter().map(|segment| &segment.model).chain(named);
        input::unique(names.map(|name| group_key(name)))
    }

    /// Gives a Claude Session that is only named by its id the title that the Desktop application has for that id. A name
    /// that says more stays.
    pub fn set_desktop_title(&mut self, title: &str) {
        let has_id = self.source.source_session_id.as_ref().is_some_and(|id| !id.is_empty());
        if self.source.harness_key != "claude" || self.title_source != Some(TitleSource::Id) || !has_id {
            return;
        }
        let title = cut(trimmed(title), MAX_DESKTOP_TITLE_UNITS);
        let title = trimmed(&title);
        if !title.is_empty() {
            title.clone_into(&mut self.name);
            self.cut_name = None;
            self.title_source = Some(TitleSource::Desktop);
        }
    }
}

impl RowSource {
    /// The id of the Session that started this one, when it is known.
    pub fn parent(&self) -> Option<&str> {
        self.parent_source_session_id.as_ref()?.as_deref()
    }

    pub fn declared_root(&self) -> Option<&str> {
        self.root_source_session_id.as_ref()?.as_deref()
    }

    pub fn path(&self) -> Option<&str> {
        self.source_path.as_ref()?.as_deref()
    }

    pub fn artifact(&self) -> Option<&str> {
        self.artifact_path.as_ref()?.as_deref()
    }
}

/// What the work of a row is counted under when it does not tell its models apart.
pub fn unsegmented_model<'a>(model: &'a str, named: &'a [String]) -> &'a str {
    match named.split_first() {
        Some((first, others)) if others.iter().any(|other| other != first) => UNSEGMENTED_MODELS,
        Some((first, _)) => first,
        None => model,
    }
}

/// What the segments of one row add to the models of a report, in their order.
pub fn contributions_of(segments: &[ModelSegment]) -> Result<Vec<ModelContribution>, InvalidPrice> {
    let mut contributions: Vec<ModelContribution> = Vec::new();
    for segment in segments {
        let key = group_key(&segment.model);
        let price = segment.api_price()?;
        if let Some(same) = contributions.iter_mut().find(|contribution| contribution.key == key) {
            same.segment.add(segment);
            same.price = ApiPrice::combine([same.price, price])?;
        } else {
            let mut only = ModelSegment::empty(segment.model.clone());
            only.add(segment);
            contributions.push(ModelContribution {
                key,
                segment: only,
                price,
            });
        }
    }
    Ok(contributions)
}

/// A counter, however it is written: `0`, `-0`, `0.0` and `0e0` are one number to JavaScript.
fn count<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    let number = Number::deserialize(deserializer)?;
    exact_count(&number).ok_or_else(|| D::Error::custom("a number that is no counter"))
}

fn count_or_null<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<u64>, D::Error> {
    let number: Option<Number> = Option::deserialize(deserializer)?;
    let count =
        number.map(|number| exact_count(&number).ok_or_else(|| D::Error::custom("a number that is no counter")));
    count.transpose()
}

/// A whole number that JavaScript holds exactly, however it is written.
pub fn exact_count(number: &Number) -> Option<u64> {
    if let Some(count) = number.as_u64() {
        return Some(count);
    }
    let count = number.as_f64()?;
    #[expect(clippy::cast_precision_loss, reason = "2^53 - 1 is exact")]
    let is_count = count.fract() == 0.0 && (0.0..=MAX_EXACT_INTEGER as f64).contains(&count);
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number between 0 and 2^53"
    )]
    is_count.then_some(count as u64)
}

/// A member that is there. One that is not has the default of serde, the outer `None`.
fn nullable<'de, T: Deserialize<'de>, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

#[cfg(test)]
mod tests {
    use super::{Instant, ModelSegment, TokenCounts, UsageRowInput};

    #[test]
    fn a_sum_that_no_double_holds_is_rounded_at_each_counter() {
        let sums = |[input, output, cache_read, cache_write]: [u64; 4]| {
            let tokens = TokenCounts {
                input,
                output,
                cache_read,
                cache_write,
            };
            (tokens.total(), tokens.fresh())
        };
        // What JavaScript answers for `input + output + cacheRead + cacheWrite` and for `input + output + cacheWrite`.
        assert_eq!(sums([1, 20, 300, 4_000]), (4_321, 4_021));
        let largest = 9_007_199_254_740_991;
        assert_eq!(sums([largest, 2, 1, 0]), (9_007_199_254_740_992, 9_007_199_254_740_992));
        assert_eq!(sums([largest, 0, 2, 2]), (9_007_199_254_740_994, 9_007_199_254_740_992));
        assert_eq!(sums([largest, 0, 3, 0]), (9_007_199_254_740_994, largest));
        // The same for the work of several models, each counter for itself.
        let mut all = ModelSegment::empty(String::new());
        for tok_in in [largest, 2, 1] {
            all.add(&ModelSegment {
                tok_cr: tok_in,
                tok_cw: tok_in,
                tok_in,
                tok_out: tok_in,
                ..ModelSegment::empty(String::new())
            });
        }
        let rounded = 9_007_199_254_740_992;
        assert_eq!(
            [all.tok_in, all.tok_out, all.tok_cr, all.tok_cw, all.tokens().total()],
            [rounded, rounded, rounded, rounded, 4 * rounded]
        );
    }

    #[test]
    fn a_sum_past_all_counters_is_the_largest_number() {
        let full = ModelSegment {
            tok_cr: u64::MAX,
            tok_cw: u64::MAX,
            tok_in: u64::MAX,
            tok_out: u64::MAX,
            ..ModelSegment::empty("model".to_owned())
        };
        let mut sum = full.clone();
        sum.add(&full);
        assert_eq!(sum, full);
        assert_eq!((sum.tokens().fresh(), sum.tokens().total()), (u64::MAX, u64::MAX));
        let row = UsageRowInput {
            lines_added: Some(u64::MAX),
            lines_deleted: Some(1),
            ..UsageRowInput::default()
        };
        assert_eq!(row.normalize(Instant::from_ms(0).unwrap()).line_delta(), Some(u64::MAX));
    }
}
