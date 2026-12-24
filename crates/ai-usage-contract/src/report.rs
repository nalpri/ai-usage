//! The report as a whole: its current revision, and what a page shows of it before it asks for any list.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use utoipa::openapi::schema::{Discriminator, ObjectBuilder, OneOfBuilder, Type};
use utoipa::openapi::{Ref, RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use crate::number::{Amount, Count, Percent};
use crate::operation::{Access, Operation};
use crate::quota::{ProviderState, ProviderStatusSource, QuotaWindow};
use crate::refusal::Family;
use crate::request::{EmptyRequest, not_null};
use crate::session::SessionRow;
use crate::text::{Instant, Name, Revision};

/// The first answer of a page is no larger. What does not fit is left out and counted.
const MAXIMUM_ANSWER_BYTES: usize = 512 * 1024;
const FAMILIES: &[(Family, u16)] = &[
    (Family::ForbiddenDemo, 500),
    (Family::IncompatibleStore, 500),
    (Family::Unavailable, 500),
];

/// The published revision that a page reads its lists from.
#[derive(Clone, Copy, Debug)]
pub struct RevisionManifest;

impl Operation for RevisionManifest {
    const ID: &'static str = "report.revisionManifest";
    const SUMMARY: &'static str = "The current revision of the report, or why there is none.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAXIMUM_ANSWER_BYTES;

    type Request = EmptyRequest;
    type Answer = ReportManifestResult;
}

/// The same with what a page shows of the revision before it asks for any list.
#[derive(Clone, Copy, Debug)]
pub struct RevisionBootstrap;

impl Operation for RevisionBootstrap {
    const ID: &'static str = "report.revisionBootstrap";
    const SUMMARY: &'static str =
        "The current revision of the report and what a page first shows of it, or why there is none.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAXIMUM_ANSWER_BYTES;

    type Request = EmptyRequest;
    type Answer = ReportBootstrapResult;
}

/// Declares a choice between types that one member of theirs tells apart.
macro_rules! choice {
    ($(#[$attribute:meta])* $name:ident by $tag:literal { $($value:literal => $variant:ident($type:ty)),+ $(,)? }) => {
        $(#[$attribute])*
        #[derive(Clone, Debug, PartialEq, Serialize)]
        #[serde(untagged)]
        pub enum $name {
            $($variant($type)),+
        }

        impl PartialSchema for $name {
            fn schema() -> RefOr<Schema> {
                let variants = [$(($value, <$type>::name())),+];
                let mapping = variants
                    .iter()
                    .map(|(value, name)| (*value, format!("#/components/schemas/{name}")));
                variants
                    .iter()
                    .fold(OneOfBuilder::new(), |choices, (_, name)| choices.item(Ref::from_schema_name(name.as_ref())))
                    .discriminator(Some(Discriminator::with_mapping($tag, mapping)))
                    .into()
            }
        }

        impl ToSchema for $name {
            fn schemas(schemas: &mut Vec<(String, RefOr<Schema>)>) {
                $(
                    schemas.push((<$type>::name().into_owned(), <$type>::schema()));
                    <$type>::schemas(schemas);
                )+
            }
        }
    };
}

choice!(ReportManifestResult by "ok" {
    "true" => Available(AvailableManifest),
    "false" => Unavailable(UnavailableReport),
});

choice!(ReportBootstrapResult by "ok" {
    "true" => Available(AvailableBootstrap),
    "false" => Unavailable(UnavailableReport),
});

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AvailableManifest {
    pub manifest: ReportManifest,
    #[schema(inline)]
    pub ok: Is<true>,
    #[schema(inline)]
    pub request_fingerprint: CurrentFingerprint,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AvailableBootstrap {
    pub bootstrap: Box<ReportSupport>,
    pub manifest: ReportManifest,
    #[schema(inline)]
    pub ok: Is<true>,
    #[schema(inline)]
    pub request_fingerprint: CurrentFingerprint,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnavailableReport {
    pub error: RevisionUnavailable,
    #[schema(inline)]
    pub ok: Is<false>,
    #[schema(inline)]
    pub request_fingerprint: CurrentFingerprint,
}

/// A member that has one value, which tells the type of the object.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Is<const VALUE: bool>;

impl<const VALUE: bool> Serialize for Is<VALUE> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bool(VALUE)
    }
}

impl<const VALUE: bool> PartialSchema for Is<VALUE> {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Boolean)
            .enum_values(Some([VALUE]))
            .into()
    }
}

impl<const VALUE: bool> ToSchema for Is<VALUE> {}

/// The question for the current revision. It has no parts, so it is always the same.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, ToSchema)]
pub enum CurrentFingerprint {
    #[default]
    #[serde(rename = "report-manifest:v1:{}")]
    Current,
}

/// Why there is no report. A page chooses its words by the reason.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RevisionUnavailable {
    #[schema(min_length = 1, max_length = 512)]
    pub message: String,
    pub reason: ReportUnavailableReason,
    #[schema(inline)]
    pub tag: RevisionUnavailableTag,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, ToSchema)]
pub enum RevisionUnavailableTag {
    #[default]
    RevisionUnavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ReportUnavailableReason {
    NoStore,
    /// Nothing was published yet.
    NoPublication,
    StoreNewer,
    StoreOlder,
    StoreCorrupt,
    StoreBusy,
    ReadFailed,
}

/// What was published, and when.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportManifest {
    /// The digest of what the revision was made from.
    #[schema(min_length = 1, max_length = 512)]
    pub capture_fingerprint: String,
    /// In milliseconds since 1970. The current revision can be read after it too.
    pub expires_at: Count,
    pub generated_at: Instant,
    /// In milliseconds since 1970.
    pub published_at: Count,
    pub revision: Revision,
    pub rows_bytes: Count,
    pub support_bytes: Count,
}

/// What a page shows of a revision before it asks for any list.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportSupport {
    /// Null when no Session has a date.
    #[schema(required)]
    pub date_domain: Option<DateDomain>,
    pub filter_options: FilterOptions,
    pub machine_freshness: MachineFreshness,
    /// One Session of each provider on each machine.
    #[schema(max_items = 100)]
    pub provider_rows: Vec<SessionRow>,
    pub request_fingerprint: String,
    pub revision: Revision,
    pub support: PublishedSupport,
    pub truncation: SupportTruncation,
}

/// The first and the last time a Session was active.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DateDomain {
    pub first: Instant,
    pub last: Instant,
}

/// The values that a list can be filtered by.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FilterOptions {
    #[schema(max_items = 100)]
    pub harness: Vec<String>,
    #[schema(max_items = 100)]
    pub machine: Vec<MachineOption>,
    /// The revision has more options, or more providers, than there are here.
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MachineOption {
    #[schema(min_length = 1)]
    pub label: String,
    /// The identity of the machine.
    #[schema(min_length = 1)]
    pub value: String,
}

choice!(
    /// When each machine was last seen.
    #[derive(Deserialize)]
    MachineFreshness by "kind" {
        "available" => Available(SeenMachines),
        "unavailable" => Unavailable(UnseenMachines),
    }
);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SeenMachines {
    #[schema(inline)]
    pub kind: SeenMachinesKind,
    #[schema(max_items = 100)]
    pub machines: Vec<SeenMachine>,
    pub observed_at: Instant,
    pub omitted_machines: Count,
    /// Rows that name no machine or no time.
    pub skipped_rows: Count,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SeenMachinesKind {
    Available,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SeenMachine {
    #[schema(min_length = 1)]
    pub id: String,
    #[schema(min_length = 1)]
    pub label: String,
    pub last_seen_at: Instant,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnseenMachines {
    #[schema(inline)]
    pub kind: UnseenMachinesKind,
    pub observed_at: Instant,
    pub omitted_machines: Count,
    pub reason: UnseenMachinesReason,
    pub skipped_rows: Count,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum UnseenMachinesKind {
    Unavailable,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum UnseenMachinesReason {
    /// They do not fit in the answer.
    BootstrapBudget,
    /// The report was made without looking.
    NotCaptured,
}

/// What was published beside the Sessions.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PublishedSupport {
    pub analytics: AnalyticsSummary,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub datasets: Option<ReportDatasets>,
    pub filters: ReportFilters,
    pub generated_at: Instant,
    pub omitted_rows: Count,
    /// The one that the days and hours of the report are counted in.
    pub time_zone: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 100)]
    pub warnings: Option<Vec<ReportWarning>>,
}

/// The sums of a report. Costs are in US dollars. Its groups are left out: the breakdown of the report has them.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalyticsSummary {
    #[schema(required)]
    pub average_duration_ms: Option<Amount>,
    #[schema(max_items = 0)]
    pub by_harness: Vec<AnalyticsGroup>,
    #[schema(max_items = 0)]
    pub by_model: Vec<AnalyticsGroup>,
    #[schema(max_items = 0)]
    pub by_provider: Vec<AnalyticsGroup>,
    #[serde(rename = "costPer100Lines")]
    #[schema(required)]
    pub cost_per_100_lines: Option<Amount>,
    pub duration_ms: Amount,
    pub duration_rows: Count,
    pub line_count: Amount,
    pub lines_a: Amount,
    pub lines_d: Amount,
    pub mean_cost: Amount,
    pub median_cost: Amount,
    pub priced_count: Count,
    pub recent_sessions: Count,
    pub session_count: Count,
    pub tools: Amount,
    pub total_cost: Amount,
    pub turns: Amount,
    pub unpriced_count: Count,
}

/// The same for the Sessions of one harness, model or provider. A cost that is null has nothing to be made from.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalyticsGroup {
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
    pub priced: Count,
    pub provider: String,
    pub sessions: Count,
    pub tools: Amount,
    pub turns: Amount,
    pub unpriced: Count,
    /// Of the Sessions without a price.
    pub unpriced_fresh_tokens: Count,
    pub usage_unavailable: Count,
}

/// The states of the providers when the report was made.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportDatasets {
    pub provider_status: ProviderStatusDataset,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderStatusDataset {
    #[schema(format = DateTime)]
    pub generated_at: String,
    #[schema(max_items = 100)]
    pub providers: Vec<ReportedProviderStatus>,
    #[schema(schema_with = version_one)]
    pub schema_version: Count,
}

fn version_one() -> RefOr<Schema> {
    ObjectBuilder::new()
        .schema_type(Type::Integer)
        .minimum(Some(1))
        .maximum(Some(1))
        .into()
}

/// The state of one account of a provider, in the words of whoever reported it.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportedProviderStatus {
    #[serde(default, deserialize_with = "nullable", skip_serializing_if = "Option::is_none")]
    pub account_label: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable", skip_serializing_if = "Option::is_none")]
    pub credits_balance: Option<Option<String>>,
    #[schema(format = DateTime)]
    pub generated_at: String,
    pub key: Name,
    pub label: Name,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub machine_id: Option<Name>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub machine_label: Option<Name>,
    #[serde(default, deserialize_with = "nullable", skip_serializing_if = "Option::is_none")]
    pub plan: Option<Option<String>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub reset_credits: Option<Vec<ReportedResetCredit>>,
    #[serde(default, deserialize_with = "nullable", skip_serializing_if = "Option::is_none")]
    pub reset_credits_available: Option<Option<Amount>>,
    pub source: ProviderStatusSource,
    pub state: ProviderState,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub warnings: Option<Vec<Name>>,
    pub windows: Vec<QuotaWindow>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportedResetCredit {
    #[schema(required)]
    pub days_left: Option<Amount>,
    #[schema(required, format = DateTime)]
    pub expires_at: Option<String>,
    #[schema(required, format = DateTime)]
    pub granted_at: Option<String>,
    pub status: String,
    pub title: String,
}

/// What the report was made with.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportFilters {
    #[schema(required)]
    pub limit: Option<Count>,
    pub min_tokens: Count,
    #[schema(required)]
    pub project: Option<String>,
    #[schema(required)]
    pub since: Option<Instant>,
    pub sort: ReportSort,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ReportSort {
    Cost,
    Date,
    Tokens,
}

/// Something that the report could not do as it was asked to.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportWarning {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub group_id: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub group_name: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub harness: Option<String>,
    pub message: String,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub operation: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub path: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub reason: Option<ProjectGroupingReason>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub selectors: Option<Vec<ProjectSelector>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub sql: Option<String>,
}

/// What is wrong with a configured group of projects.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectGroupingReason {
    BroadSelector,
    LegacyAlias,
    PartialGroup,
    UnmatchedGroup,
}

/// The sources that have every one of these members. It has at least one.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectSelector {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1)]
    pub git_remote: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1)]
    pub machine_id: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1)]
    pub project: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1)]
    pub source_path: Option<String>,
}

/// How much of each list is not in the answer.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SupportTruncation {
    /// 1 when the filter is too long.
    pub filter_project_omitted: Count,
    pub filter_since_omitted: Count,
    pub harness_options_omitted: Count,
    pub machine_options_omitted: Count,
    pub provider_rows_omitted: Count,
    pub provider_statuses_omitted: Count,
    pub warnings_omitted: Count,
}

/// Tells a member that is null from one that is left out.
fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}
