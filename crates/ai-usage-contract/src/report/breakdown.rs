//! `report.focusedBreakdown`: what each harness, provider, model and project has in the Sessions that a filter keeps, or
//! how many Sessions each value of a filter would keep.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::scope::{ReportDimension, ReportScope, dimension, scope};
use super::{ProjectSelector, ReportWarning};
use crate::choice::{Is, choice};
use crate::number::{Amount, Count, Percent};
use crate::operation::{Access, Operation};
use crate::read::FailedRead;
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request, not_null};
use crate::session::PriceMeasurement;

/// How long a text that values are looked for with may be, in UTF-16 units.
const MAX_TEXT_UNITS: usize = 512;
const MAX_LEVELS: usize = 2;

#[derive(Clone, Copy, Debug)]
pub struct FocusedBreakdown;

impl Operation for FocusedBreakdown {
    const ID: &'static str = "report.focusedBreakdown";
    const SUMMARY: &'static str = "The harnesses, providers, models and projects of the Sessions that a filter keeps, or the values to filter by.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = super::FOCUSED_FAMILIES;
    /// The groups of a report have no other limit.
    const MAXIMUM_ANSWER_BYTES: usize = 64 * 1024 * 1024;

    type Request = BreakdownRequest;
    type Answer = BreakdownResult;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BreakdownRequest {
    /// Asks for the tokens between projects and models too.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub include_observatory: Option<Is<true>>,
    /// Asks how many Sessions each value has: the values of one dimension, or those of the first of two and then those of
    /// the second under each of them. The two are not the same. An empty list asks for the values of every dimension. The
    /// groups are empty then, unless `includeObservatory` asks for them too.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 2)]
    pub partition: Option<Vec<ReportDimension>>,
    /// Leaves out the values that do not contain it, in any case, in their key or their label. It leaves out no origin, and
    /// no value of a dimension whose name contains it. Without a partition it does nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_length = 512)]
    pub partition_text: Option<String>,
    pub query: ReportScope,
}

impl Request for BreakdownRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["partitionText", "partition", "includeObservatory", "query"]);
        let partition_text = reader.optional_member(&mut members, "partitionText", |reader, value| {
            let text = reader.text(value)?;
            let length = text.encode_utf16().count();
            reader.is_at_most(MAX_TEXT_UNITS, length).then_some(text)
        });
        let partition = reader.optional_member(&mut members, "partition", |reader, value| {
            let levels = reader.entries(value, |reader, value| dimension(reader, &value))?;
            // A list can be wrong in both ways, and is told of both.
            let is_short = reader.is_at_most(MAX_LEVELS, levels.len());
            if (1..levels.len()).any(|place| levels[..place].contains(&levels[place])) {
                return reader.refuse("distinct grouping dimensions");
            }
            is_short.then_some(levels)
        });
        let include_observatory = reader.optional_member(&mut members, "includeObservatory", |reader, value| {
            if value == Value::Bool(true) {
                return Some(Is);
            }
            reader.refuse("true | undefined")
        });
        let query = reader.member(&mut members, "query", scope);
        let request = || {
            Some(Self {
                include_observatory: include_observatory?,
                partition: partition?,
                partition_text: partition_text?,
                query: query?,
            })
        };
        reader.finish(request())
    }
}

choice!(BreakdownResult by "ok" {
    "true" => Read(ReadBreakdown),
    "false" => Failed(FailedRead),
});

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadBreakdown {
    pub data: Box<Breakdown>,
    #[schema(inline)]
    pub ok: Is<true>,
    pub request_fingerprint: String,
    pub revision: String,
}

/// With a partition and without `includeObservatory`, the groups are empty and the context has nothing.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Breakdown {
    pub context: BreakdownContext,
    pub groups: BreakdownGroups,
    /// There when it was asked for. A dimension with more than 200 values gives 201.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 1407)]
    pub partitions: Option<Vec<SelectionGroup>>,
    pub request_fingerprint: String,
    pub revision: String,
    /// There when it was asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub token_flow: Option<TokenFlow>,
}

/// What the report says of its projects as a whole, whatever the filter.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BreakdownContext {
    /// The groups as they are configured.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub project_group_configs: Option<Vec<ConfiguredProjectGroup>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub project_groups: Option<Vec<ReportedProjectGroup>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub warnings: Option<Vec<ReportWarning>>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ConfiguredProjectGroup {
    pub id: String,
    pub name: String,
    pub sources: Vec<ProjectSelector>,
}

/// A project of the report, with the sources that it was made from.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportedProjectGroup {
    pub cache: Amount,
    pub cost: Amount,
    pub fresh: Amount,
    /// Whether the configuration made it.
    pub grouped: bool,
    pub id: String,
    pub lines_added: Amount,
    pub lines_deleted: Amount,
    pub name: String,
    pub priced: Count,
    pub sessions: Count,
    pub sources: Vec<ReportedProjectSource>,
    pub tokens: Amount,
    pub tools: Amount,
    pub turns: Amount,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportedProjectSource {
    pub git_remote: String,
    pub id: String,
    pub machine_id: String,
    pub machine_label: String,
    pub project: String,
    pub sessions: Count,
    pub source_path: String,
    pub tokens: Amount,
}

/// Each list goes from the greatest cost to the smallest.
#[derive(Clone, Debug, Default, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BreakdownGroups {
    pub harnesses: Vec<BreakdownGroup>,
    /// The providers of each harness.
    pub harness_providers: Vec<BreakdownGroup>,
    /// A Session with several models is in the group of each.
    pub models: Vec<BreakdownGroup>,
    pub projects: Vec<ProjectBreakdown>,
    pub providers: Vec<BreakdownGroup>,
}

/// The Sessions of one harness, model or provider. Costs are in US dollars. One that is null has nothing to be made from.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BreakdownGroup {
    pub ambiguous: Count,
    pub cache: Amount,
    pub cache_hit_pct: Percent,
    #[serde(rename = "costPer100Lines")]
    #[schema(required)]
    pub cost_per_100_lines: Option<Amount>,
    /// Of all the costs.
    pub cost_percent: Percent,
    #[schema(required)]
    pub cost_per_session: Option<Amount>,
    pub cost_sum: Amount,
    pub fresh: Amount,
    pub harness: String,
    pub inp: Amount,
    pub key: String,
    pub line_count: Amount,
    pub lines_a: Amount,
    pub lines_d: Amount,
    #[schema(required)]
    pub median_cost: Option<Amount>,
    /// The Sessions whose model has a price.
    pub priced: Count,
    /// Whether `costSum` is all of the cost.
    pub price_measurement: PriceMeasurement,
    pub provider: String,
    pub sessions: Count,
    pub tools: Amount,
    pub turns: Amount,
    /// The Sessions without token counters whose usage no other Session of the group holds.
    pub unmeasured_sessions: Count,
    pub unpriced: Count,
    /// Of the Sessions without a price.
    pub unpriced_fresh_tokens: Count,
    /// Every Session without token counters.
    pub usage_unavailable: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectBreakdown {
    pub cache: Amount,
    pub cost: Amount,
    pub fresh: Amount,
    pub key: String,
    pub label: String,
    pub line_measurement: LineMeasurement,
    pub lines_added: Amount,
    pub lines_deleted: Amount,
    pub priced: Count,
    pub price_measurement: PriceMeasurement,
    pub sessions: Count,
    pub tools: Amount,
    pub turns: Amount,
    pub unmeasured_sessions: Count,
}

/// How many of the Sessions have counted lines.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LineMeasurement {
    pub measured_sessions: Count,
    pub total_sessions: Count,
}

/// A value to filter by.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SelectionGroup {
    pub dimension: ReportDimension,
    /// Null for the Sessions that have no value.
    #[schema(required)]
    pub key: Option<String>,
    pub label: String,
    /// The value of the first dimension that this one is under, with a partition of two.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<Option<String>>,
    pub sessions: Count,
}

/// The tokens that each project spent on each model.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TokenFlow {
    #[schema(max_items = 117)]
    pub links: Vec<TokenFlowLink>,
    /// The Sessions that are not known whole.
    pub partial_sessions: Count,
    pub sessions: Count,
    pub total: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TokenFlowLink {
    pub cache_read: Count,
    pub cache_write: Count,
    pub input: Count,
    /// Null for the models past the first twelve.
    #[schema(required, max_length = 2048)]
    pub model: Option<String>,
    pub output: Count,
    /// Null for the projects past the first eight.
    #[schema(required, max_length = 2048)]
    pub project_key: Option<String>,
    #[schema(max_length = 2048)]
    pub project_label: String,
}
