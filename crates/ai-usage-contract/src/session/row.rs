//! A Session as a revision holds it.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::number::{Amount, Count, Finite};
use crate::request::not_null;

/// A Session, or a whole campaign in the place of the Session it began with. Costs are in US dollars.
///
/// A campaign has a `campaignKey`. Its counters, costs and lines are the sums of its Sessions that pass the filter and of
/// its automated reviews. What names it is of its first Session.
///
/// A date in a year before 0 or after 9999 has a sign and six digits for it, which `date-time` does not know.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionRow {
    /// When it was last active: its end, or its start when the end is not known.
    #[schema(required, format = DateTime)]
    pub active_date: Option<String>,
    /// The same in milliseconds since 1970.
    #[schema(required)]
    pub active_time: Option<Finite>,
    /// Its project may be another one.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub ambiguous: Option<bool>,
    pub calls: Count,
    /// How many of its Sessions have no actual cost, beside the sum of the others.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub campaign_actual_unknown_count: Option<Count>,
    /// Its automated reviews.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub campaign_classifier_count: Option<Count>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub campaign_classifier_fresh_tokens: Option<Count>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 4096)]
    pub campaign_key: Option<String>,
    /// How many of its Sessions have no quota cost, beside the sum of the others.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub campaign_quota_unknown_count: Option<Count>,
    /// Its Sessions, whether they pass the filter or not.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub campaign_total_count: Option<Count>,
    /// Its Sessions that pass the filter.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub campaign_visible_count: Option<Count>,
    /// What was billed for it. Null when nothing says so.
    #[schema(required)]
    pub cost_actual: Option<Amount>,
    /// What its tokens cost at the prices of the API.
    pub cost_approx: Amount,
    /// Whether every model it used has a price.
    pub cost_known: bool,
    /// What it took of a subscription. Left out when its harness has none.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub cost_quota: Option<Option<Amount>>,
    /// When it began.
    #[schema(required, format = DateTime)]
    pub date: Option<String>,
    #[schema(required)]
    pub duration_ms: Option<Amount>,
    #[schema(required, format = DateTime)]
    pub end_date: Option<String>,
    /// Every token but those read from a cache.
    pub fresh_tokens: Count,
    /// The harness as it is shown.
    pub harness: String,
    #[schema(required)]
    pub line_delta: Option<Count>,
    #[schema(required)]
    pub lines_added: Option<Count>,
    #[schema(required)]
    pub lines_deleted: Option<Count>,
    #[schema(min_length = 1)]
    pub model: String,
    pub model_key: String,
    pub model_label: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub model_segments: Option<Vec<ModelSegment>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub models: Option<Vec<String>>,
    pub name: String,
    /// Who began it.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub origin: Option<SessionOrigin>,
    /// Why `origin` is left out.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub origin_provenance: Option<OriginProvenance>,
    /// Some of it could not be read.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub partial: Option<bool>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub price_measurement: Option<PriceMeasurement>,
    pub project: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub project_group_id: Option<String>,
    pub project_key: String,
    pub project_label: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub project_source_id: Option<String>,
    pub provider: String,
    pub provider_display: String,
    /// The project as the harness names it.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub raw_project: Option<String>,
    /// Names the row in this revision. It changes while the Session goes on.
    #[schema(min_length = 1)]
    pub row_id: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub rtk_command_count: Option<Count>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub rtk_input_tokens: Option<Count>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub rtk_output_tokens: Option<Count>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub rtk_saved_tokens: Option<Count>,
    /// What a search looks in.
    pub search_text: String,
    pub session_label: String,
    pub sort_date: Finite,
    pub sort_harness: String,
    pub sort_machine: String,
    pub sort_model: String,
    pub sort_project: String,
    pub sort_provider: String,
    pub sort_session: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub source: Option<SessionSource>,
    /// Another Session began it.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub subagent: Option<bool>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub title_source: Option<TitleSource>,
    /// Read from a cache.
    pub tok_cr: Count,
    /// Written to a cache.
    pub tok_cw: Count,
    pub tok_in: Count,
    pub tok_out: Count,
    pub token_total: Count,
    pub tools: Count,
    pub turns: Count,
    /// Its harness did not say what it used.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub usage_unavailable: Option<bool>,
}

/// Keeps a null apart from a member that is left out.
#[expect(clippy::option_option, reason = "a null says something else than nothing")]
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

/// What a Session used of one model.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelSegment {
    pub cost_approx: Amount,
    pub cost_known: bool,
    #[schema(min_length = 1)]
    pub model: String,
    pub tok_cr: Count,
    pub tok_cw: Count,
    pub tok_in: Count,
    pub tok_out: Count,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionOrigin {
    Human,
    Subagent,
    /// An automated review.
    Classifier,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum OriginProvenance {
    /// The harness never says.
    OriginUnsupported,
    OriginAbsent,
    /// What says it could not be read.
    OriginDegraded,
}

/// Where the title of a Session comes from.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum TitleSource {
    Ai,
    FirstPrompt,
    AgentRole,
    Id,
    Desktop,
}

/// How much of the tokens has a price.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PriceMeasurement {
    pub known_cost: Amount,
    pub state: PriceState,
    pub unpriced_fresh_tokens: Count,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum PriceState {
    Measured,
    #[serde(rename = "partially measured")]
    PartiallyMeasured,
    Zero,
}

/// Where a Session was recorded.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionSource {
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub artifact_path: Option<Option<String>>,
    /// The Sessions of another harness that it began.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub delegated_sessions: Option<Vec<DelegatedSession>>,
    #[schema(min_length = 1)]
    pub harness_key: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub launch_mode: Option<LaunchMode>,
    #[schema(min_length = 1)]
    pub machine_id: String,
    pub machine_label: String,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub parent_source_session_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub root_source_session_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub source_path: Option<Option<String>>,
    /// As its harness names it.
    #[schema(required)]
    pub source_session_id: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub vcs: Option<VcsContext>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum LaunchMode {
    Exec,
    Interactive,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DelegatedSession {
    pub harness: DelegatedHarness,
    pub source_session_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum DelegatedHarness {
    Codex,
}

/// The source control of the directory a Session worked in.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VcsContext {
    #[schema(max_items = 32)]
    pub branches: Vec<VcsBranch>,
    #[schema(required)]
    pub head_commit: Option<VcsCommit>,
    /// There was more than there is here.
    pub partial: bool,
    #[schema(max_items = 16)]
    pub pull_requests: Vec<VcsPullRequest>,
    #[schema(required)]
    pub repository: Option<VcsRepository>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VcsBranch {
    #[schema(required, format = DateTime)]
    pub first_observed_at: Option<String>,
    #[schema(required, format = DateTime)]
    pub last_observed_at: Option<String>,
    #[schema(min_length = 1)]
    pub name: String,
    pub provenance: VcsProvenance,
    #[schema(required)]
    pub web_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VcsCommit {
    #[schema(min_length = 1)]
    pub hash: String,
    #[schema(required, format = DateTime)]
    pub observed_at: Option<String>,
    pub provenance: VcsProvenance,
    #[schema(required)]
    pub web_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VcsPullRequest {
    #[schema(required)]
    pub number: Option<Count>,
    #[schema(required, format = DateTime)]
    pub observed_at: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub provenance: Option<PullRequestProvenance>,
    #[schema(required)]
    pub repository: Option<String>,
    #[schema(min_length = 1)]
    pub url: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VcsRepository {
    #[schema(min_length = 1)]
    pub host: String,
    #[schema(min_length = 1)]
    pub owner_path: String,
    pub provenance: VcsProvenance,
    #[schema(required)]
    pub web_url: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum VcsProvenance {
    HarnessRecorded,
    /// Read from the directory after the Session.
    LocalDerived,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum PullRequestProvenance {
    SessionPrLink,
}
