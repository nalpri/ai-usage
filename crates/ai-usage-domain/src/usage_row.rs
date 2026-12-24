//! What is known of one Session: the Rust counterpart of `UsageRow` in `packages/report-core/src/types.ts`.
//!
//! A counter that a harness does not give is `None` where the row can say so, and never zero. The names of the members are
//! the ones of the stored JSON.

mod input;
pub(crate) mod members;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::instant::Instant;
use crate::json_input;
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
    pub tok_in: u64,
    pub tok_out: u64,
    pub tok_cr: u64,
    pub tok_cw: u64,
    /// In US dollars, like every cost here.
    pub cost_actual: Option<f64>,
    /// The value that a subscription gives the work. The outer `None` is a harness that has no such thing.
    #[serde(default, deserialize_with = "nullable")]
    pub cost_quota: Option<Option<f64>>,
    /// At the published prices. Only a part of the cost unless `cost_known`.
    pub cost_approx: f64,
    pub cost_known: bool,
    pub calls: u64,
    pub duration_ms: Option<f64>,
    pub turns: u64,
    pub tools: u64,
    pub lines_added: Option<u64>,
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
    pub tok_cr: u64,
    pub tok_cw: u64,
    pub tok_in: u64,
    pub tok_out: u64,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TokenCounts {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RtkSavings {
    #[serde(rename = "rtkCommandCount")]
    pub command_count: u64,
    #[serde(rename = "rtkInputTokens")]
    pub input_tokens: u64,
    #[serde(rename = "rtkOutputTokens")]
    pub output_tokens: u64,
    #[serde(rename = "rtkSavedTokens")]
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

impl TokenCounts {
    pub const fn total(&self) -> u64 {
        self.input + self.output + self.cache_read + self.cache_write
    }

    /// The tokens that were not read from the cache.
    pub const fn fresh(&self) -> u64 {
        self.input + self.output + self.cache_write
    }
}

impl ModelSegment {
    fn empty(model: String) -> Self {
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

    fn add(&mut self, other: &Self) {
        self.cost_approx += other.cost_approx;
        self.cost_known &= other.is_cost_known();
        self.tok_cr += other.tok_cr;
        self.tok_cw += other.tok_cw;
        self.tok_in += other.tok_in;
        self.tok_out += other.tok_out;
    }

    pub fn api_price(&self) -> Result<ApiPrice, InvalidPrice> {
        ApiPrice::new(self.is_cost_known(), self.tokens().fresh(), self.cost_approx)
    }
}

impl UsageRow {
    /// Reads a stored row that was checked: `ai_usage_store::usage_row` knows the rules, this only the shape.
    pub fn from_stored(json: &str) -> Result<Self, serde_json::Error> {
        json_input::from_str(json)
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
            (added, deleted) => Some(added.unwrap_or(0) + deleted.unwrap_or(0)),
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
        let named = self.models.as_deref().unwrap_or_default();
        let model = match named.split_first() {
            Some((first, others)) if others.iter().any(|other| other != first) => UNSEGMENTED_MODELS,
            Some((first, _)) => first,
            None => &self.model,
        };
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
        let mut contributions: Vec<ModelContribution> = Vec::new();
        for segment in self.segments() {
            let key = group_key(&segment.model);
            let price = segment.api_price()?;
            if let Some(same) = contributions.iter_mut().find(|contribution| contribution.key == key) {
                same.segment.add(&segment);
                same.price = ApiPrice::combine([same.price, price])?;
            } else {
                let mut only = ModelSegment::empty(segment.model.clone());
                only.add(&segment);
                contributions.push(ModelContribution {
                    key,
                    segment: only,
                    price,
                });
            }
        }
        Ok(contributions)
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
        let mut keys: Vec<String> = Vec::new();
        for name in segments.iter().map(|segment| &segment.model).chain(named) {
            let key = group_key(name);
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
        keys
    }

    /// Gives a Claude Session that is only named by its id the title that the Desktop application has for it. A name that
    /// says more stays.
    pub fn set_desktop_title(&mut self, title: &str) {
        if self.source.harness_key != "claude" || self.title_source != Some(TitleSource::Id) {
            return;
        }
        let title = cut(trimmed(title), MAX_DESKTOP_TITLE_UNITS);
        let title = trimmed(&title);
        if !title.is_empty() {
            title.clone_into(&mut self.name);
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

/// A member that is there. One that is not has the default of serde, the outer `None`.
fn nullable<'de, T: Deserialize<'de>, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}
