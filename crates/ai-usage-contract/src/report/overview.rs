//! `report.focusedOverview`: the sums, the timeline, the calendar and the most notable campaigns of the Sessions that a
//! filter keeps.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ArrayBuilder, Schema};
use utoipa::openapi::{Ref, RefOr};
use utoipa::{PartialSchema, ToSchema};

use super::scope::{ReportDimension, ReportScope, dimension, scope};
use super::{DateDomain, ReportFilters};
use crate::choice::{Is, choice};
use crate::number::{Amount, Count, Finite, described_whole};
use crate::operation::{Access, Operation};
use crate::read::FailedRead;
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::session::{OriginProvenance, PriceMeasurement, SessionRow};
use crate::text::Instant;

#[derive(Clone, Copy, Debug)]
pub struct FocusedOverview;

impl Operation for FocusedOverview {
    const ID: &'static str = "report.focusedOverview";
    const SUMMARY: &'static str =
        "The sums, the timeline, the calendar and the most notable campaigns of the Sessions that a filter keeps.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = super::FOCUSED_FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = 2 * 1024 * 1024;

    type Request = OverviewRequest;
    type Answer = OverviewResult;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverviewRequest {
    /// Asks for the hours of the week and for the campaigns by duration and cost.
    pub include_advanced: bool,
    /// Asks how many Sessions of each day and hour have no token counters.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub include_counter_coverage: Option<Is<true>>,
    pub query: ReportScope,
    pub timeline: TimelineOptions,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TimelineOptions {
    pub dimension: ReportDimension,
    pub granularity: TimelineGranularity,
}

/// How long each part of a timeline is, on the clocks of the machine. A week begins on Monday.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum TimelineGranularity {
    Day,
    Month,
    Week,
}

impl Request for OverviewRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(
            &members,
            &["includeAdvanced", "includeCounterCoverage", "query", "timeline"],
        );
        let include_advanced = reader.member(&mut members, "includeAdvanced", |reader, value| {
            value.as_bool().or_else(|| reader.refuse("boolean"))
        });
        let include_counter_coverage =
            reader.optional_member(&mut members, "includeCounterCoverage", |reader, value| {
                if value == Value::Bool(true) {
                    return Some(Is);
                }
                reader.refuse("true")
            });
        let query = reader.member(&mut members, "query", scope);
        let timeline = reader.member(&mut members, "timeline", |reader, value| {
            let mut members = reader.object(value, &["dimension", "granularity"])?;
            let dimension = reader.member(&mut members, "dimension", |reader, value| dimension(reader, &value));
            let granularity = reader.member(&mut members, "granularity", |reader, value| match value.as_str() {
                Some("day") => Some(TimelineGranularity::Day),
                Some("month") => Some(TimelineGranularity::Month),
                Some("week") => Some(TimelineGranularity::Week),
                _ => reader.refuse(r#""day" | "month" | "week""#),
            });
            Some(TimelineOptions {
                dimension: dimension?,
                granularity: granularity?,
            })
        });
        let request = || {
            Some(Self {
                include_advanced: include_advanced?,
                include_counter_coverage: include_counter_coverage?,
                query: query?,
                timeline: timeline?,
            })
        };
        reader.finish(request())
    }
}

choice!(OverviewResult by "ok" {
    "true" => Read(ReadOverview),
    "false" => Failed(FailedRead),
});

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadOverview {
    pub data: Box<Overview>,
    #[schema(inline)]
    pub ok: Is<true>,
    pub request_fingerprint: String,
    pub revision: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Overview {
    /// Whatever the period that was asked for. Null when no Session has a date.
    #[schema(required)]
    pub date_domain: Option<DateDomain>,
    pub metadata: OverviewMetadata,
    pub request_fingerprint: String,
    pub revision: String,
    pub summary: OverviewSummary,
    /// Whatever the period that was asked for. Null when no Session has a date.
    #[schema(required)]
    pub timeline: Option<Timeline>,
    pub view: OverviewView,
}

/// What the report was made with.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverviewMetadata {
    pub filters: ReportFilters,
    pub generated_at: Instant,
    pub omitted_rows: Count,
    /// The one that the hours of the week are counted in.
    pub time_zone: String,
}

/// The sums of a number of Sessions. Costs are in US dollars.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverviewSummary {
    pub actual_cost: Amount,
    pub cache_read: Amount,
    pub cache_write: Amount,
    pub cost_quota: Amount,
    pub fresh: Amount,
    /// Of the Sessions whose model has a price.
    pub mean_cost: Amount,
    /// Whether `totalCost` is all of the cost.
    pub price_measurement: PriceMeasurement,
    /// The Sessions with token counters whose tokens all have a price. There when it was asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub priced_measured_sessions: Option<Count>,
    pub priced_sessions: Count,
    pub rtk_input: Amount,
    pub rtk_output: Amount,
    pub rtk_saved: Amount,
    /// The Sessions in which RTK saved something.
    pub rtk_sessions: Count,
    pub session_count: Count,
    pub tok_in: Amount,
    pub tok_out: Amount,
    pub tools: Amount,
    pub total_cost: Amount,
    pub turns: Amount,
    /// The Sessions that nothing says the actual cost of.
    pub unknown_actual: Count,
    /// The Sessions without token counters whose usage no other of these Sessions holds.
    pub unmeasured_sessions: Count,
}

/// What was used over time, by the values of one dimension.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Timeline {
    /// Without a gap from the first to the last.
    pub buckets: Vec<TimelineBucket>,
    pub dimension: ReportDimension,
    pub first: Instant,
    pub grand_sessions: Count,
    pub grand_tokens: Count,
    pub grand_total: Amount,
    pub granularity: TimelineGranularity,
    pub last: Instant,
    pub max_bucket_sessions: Count,
    pub max_bucket_tokens: Count,
    pub max_bucket_total: Amount,
    pub price_measurement: PriceMeasurement,
    /// Null unless the period that was asked for is made of whole days.
    #[schema(required)]
    pub range_totals: Option<TimelineRangeTotals>,
    /// From the greatest cost to the smallest. The last one may stand for all that come after it.
    #[schema(max_items = 12)]
    pub series: Vec<TimelineSeries>,
    /// The Sessions without a value.
    #[schema(required)]
    pub unclassified: Option<TimelineGap>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineBucket {
    /// By the key of the series. One that has nothing here is left out.
    pub by_key: BTreeMap<String, TimelineEntry>,
    /// When it begins.
    pub date: Instant,
    pub price_measurement: PriceMeasurement,
    pub sessions: Count,
    pub tokens: Count,
    pub total: Amount,
    #[schema(required)]
    pub unclassified: Option<TimelineGap>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineEntry {
    pub cost: Amount,
    pub price_measurement: PriceMeasurement,
    pub sessions: Count,
    pub tokens: Count,
}

/// The sums of the days of the period that was asked for.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineRangeTotals {
    pub by_key: BTreeMap<String, TimelineEntry>,
    /// On the clocks of the machine.
    #[schema(pattern = r"^\d{4}-\d{2}-\d{2}$")]
    pub first_day: String,
    #[schema(pattern = r"^\d{4}-\d{2}-\d{2}$")]
    pub last_day: String,
    pub price_measurement: PriceMeasurement,
    pub sessions: Count,
    pub tokens: Count,
    pub total: Amount,
    #[schema(required)]
    pub unclassified: Option<TimelineGap>,
}

/// One value of the dimension, or the ones past the first eleven together.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineSeries {
    pub key: String,
    pub label: String,
    /// Its Sessions name it in several ways.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub label_conflict: Option<Is<true>>,
    /// The keys that it stands for.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub member_keys: Option<Vec<String>>,
    /// The first of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 10)]
    pub member_summaries: Option<Vec<TimelineMember>>,
    pub price_measurement: PriceMeasurement,
    pub sessions: Count,
    pub tokens: Count,
    pub total: Amount,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TimelineMember {
    pub label: String,
    pub sessions: Count,
    pub total: Amount,
}

/// The Sessions without a value, and why they have none.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineGap {
    #[schema(max_items = 3)]
    pub causes: Vec<TimelineGapCause>,
    pub price_measurement: PriceMeasurement,
    pub sessions: Count,
    pub tokens: Count,
    pub total: Amount,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TimelineGapCause {
    pub kind: OriginProvenance,
    pub sessions: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverviewView {
    /// Null when neither `punchcard` nor `sessionShape` is there.
    #[schema(required)]
    pub advanced_summary: Option<AdvancedSummary>,
    pub executive: ExecutiveOverview,
    #[schema(required)]
    pub heatmap: Option<CalendarHeatmap>,
    /// The sums of as long a time before the period that was asked for. Null when that has no start or nothing was used.
    #[schema(required)]
    pub previous_summary: Option<OverviewSummary>,
    /// Null when it was not asked for.
    #[schema(required)]
    pub punchcard: Option<Punchcard>,
    #[schema(required)]
    pub records: Option<OverviewRecords>,
    /// Null when it was not asked for, or with less than three campaigns that have a cost and a duration.
    #[schema(required)]
    pub session_shape: Option<SessionShape>,
    /// The campaigns that cost the most.
    #[schema(max_items = 5)]
    pub top_sessions: Vec<OverviewItem>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdvancedSummary {
    pub has_punchcard: bool,
    pub has_session_shape: bool,
    /// The same in words.
    pub summary: String,
}

/// The groups that cost the most, from the greatest cost to the smallest.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ExecutiveOverview {
    /// The last one may stand for all that come after it.
    #[schema(max_items = 5)]
    pub harnesses: Vec<ExecutiveGroup>,
    #[schema(max_items = 5)]
    pub models: Vec<ExecutiveGroup>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutiveGroup {
    #[schema(min_length = 1)]
    pub key: String,
    #[schema(min_length = 1)]
    pub label: String,
    pub price_measurement: PriceMeasurement,
    pub processed_tokens: Amount,
    pub sessions: Count,
    pub total: Amount,
    pub unmeasured_sessions: Count,
}

/// A calendar of at most two years up to the last day with a Session, whatever the period that was asked for.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CalendarHeatmap {
    /// One for each week: the month when it is another one than the week before, and else an empty text.
    #[schema(max_items = 106)]
    pub month_labels: Vec<String>,
    /// The day it is, as `YYYY-MM-DD` on the clocks of the machine.
    pub today_key: String,
    #[schema(max_items = 106)]
    pub weeks: Vec<CalendarWeek>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CalendarWeek {
    /// From Monday. Null before the first day of the calendar and after its last.
    #[schema(min_items = 7, max_items = 7)]
    pub days: Vec<Option<CalendarDay>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CalendarDay {
    pub cost: Amount,
    /// When it begins.
    pub date: Instant,
    /// From 0, which is a day without a Session, to 4.
    #[schema(schema_with = described_whole::<0, 4>)]
    pub level: u8,
    pub price_measurement: PriceMeasurement,
    pub sessions: Count,
    /// There when it was asked for and the day has a Session.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub unmeasured_sessions: Option<Count>,
}

/// The hours of the week, in the time zone of the report.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Punchcard {
    /// The days from Monday.
    #[schema(min_items = 7, max_items = 7)]
    pub cells: Vec<PunchcardDay>,
    pub max_sessions: Count,
}

/// The 24 hours of a day from midnight.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PunchcardDay(pub Vec<PunchcardCell>);

impl PartialSchema for PunchcardDay {
    fn schema() -> RefOr<Schema> {
        ArrayBuilder::new()
            .description(Some("The 24 hours of a day from midnight."))
            .items(Ref::from_schema_name(PunchcardCell::name()))
            .min_items(Some(24))
            .max_items(Some(24))
            .into()
    }
}

impl ToSchema for PunchcardDay {
    fn schemas(schemas: &mut Vec<(String, RefOr<Schema>)>) {
        schemas.push((PunchcardCell::name().into_owned(), PunchcardCell::schema()));
        PunchcardCell::schemas(schemas);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PunchcardCell {
    /// Of the Sessions whose model has a price.
    pub cost: Amount,
    pub sessions: Count,
    /// There when it was asked for and the hour has a Session.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub unmeasured_sessions: Option<Count>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverviewRecords {
    /// The day that cost the most.
    #[schema(required)]
    pub busiest: Option<BusiestDay>,
    #[schema(required)]
    pub longest: Option<OverviewItem>,
    /// How many days in a row have a Session, up to `streakEnd`.
    pub streak: Count,
    /// The last day with a Session.
    #[schema(required)]
    pub streak_end: Option<Instant>,
    #[schema(required)]
    pub top_cost: Option<OverviewItem>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BusiestDay {
    pub cost: Amount,
    /// When it begins.
    pub date: Instant,
    pub sessions: Count,
    /// There when it was asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub unmeasured_sessions: Option<Count>,
}

/// A campaign, with the sums of its Sessions that pass the filter and of its automated reviews.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverviewItem {
    pub cost_approx: Amount,
    pub cost_known: bool,
    #[schema(required)]
    pub duration_ms: Option<Amount>,
    pub harness: String,
    pub kind: OverviewItemKind,
    pub label: String,
    pub row: Box<SessionRow>,
    /// The Sessions that pass the filter.
    pub session_count: Count,
    pub unmeasured_sessions: Count,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum OverviewItemKind {
    Campaign,
    /// A Session that belongs to no campaign.
    Session,
}

/// The campaigns by their duration and their cost, both on logarithmic scales.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionShape {
    #[schema(max_items = 240)]
    pub harnesses: Vec<String>,
    #[schema(max_items = 240)]
    pub harness_summaries: Vec<ShapeHarness>,
    /// The campaigns that cost the most, lasted the longest, or did both.
    #[schema(max_items = 6)]
    pub outliers: Vec<OverviewItem>,
    /// One campaign for all that are close to each other.
    #[schema(max_items = 240)]
    pub points: Vec<ShapePoint>,
    /// The Sessions of all these campaigns.
    pub total_points: Count,
    /// The logarithms of durations in milliseconds.
    pub x_domain: AxisDomain,
    #[schema(max_items = 4)]
    pub x_ticks: Vec<AxisTick>,
    /// The logarithms of costs.
    pub y_domain: AxisDomain,
    #[schema(max_items = 5)]
    pub y_ticks: Vec<AxisTick>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShapeHarness {
    pub cost_max: Amount,
    pub cost_min: Amount,
    pub duration_max: Amount,
    pub duration_min: Amount,
    /// Its campaigns.
    pub groups: Count,
    pub harness: String,
    pub sessions: Count,
}

/// The campaign that costs the most and lasts the longest of the ones near it.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShapePoint {
    /// The Sessions of all the campaigns that it stands for.
    pub aggregate_count: Count,
    pub cost_approx: Amount,
    pub cost_known: bool,
    #[schema(required)]
    pub duration_ms: Option<Amount>,
    pub harness: String,
    pub kind: OverviewItemKind,
    pub label: String,
    pub row: Box<SessionRow>,
    pub session_count: Count,
    pub unmeasured_sessions: Count,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AxisDomain {
    pub max: Finite,
    pub min: Finite,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AxisTick {
    pub label: String,
    pub value: Amount,
}
