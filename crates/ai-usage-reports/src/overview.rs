//! The overview of the Sessions that a filter keeps: their sums, how these spread over time, and the campaigns that stand
//! out. The Rust counterpart of `packages/report-core/src/focused-report-overview.ts`.
//!
//! The Overview page asks for all of it, which is made from every row of the revision ([`rows`]). The other pages ask for
//! less, which is made from the sums of SQLite ([`counted`]). Both give costs that are summed in the order of the
//! TypeScript application, so that they are the same to the last digit.

mod calendar;
mod counted;
pub(crate) mod coverage;
mod days;
mod executive;
mod heatmap;
mod rows;
mod shape;
mod timeline;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::provenance::{ApiPrice, InvalidPrice};
use ai_usage_domain::served_row::fnv1a64;
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_store::report_overview::sums::TimelineDimension;
use ai_usage_store::report_support::stored_support;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::session_filter::SessionFilter;
use ai_usage_store::session_row::SessionRow;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreFailure, StoreSnapshot};
use jiff::tz::TimeZone;
use serde_json::{Value, json};

use crate::scope::{ReadError, ReportScope};
use crate::support::stored::StoredSupport;
use calendar::Calendar;

pub use executive::{ExecutiveGroup, ExecutiveOverview};
pub use heatmap::{CalendarDay, CalendarHeatmap};
pub use shape::{Axis, AxisTick, SessionShape, ShapeHarness, ShapePoint};
pub use timeline::{
    SeriesMembers, Sums, Timeline, TimelineBucket, TimelineEntry, TimelineGap, TimelineRangeTotals, TimelineSeries,
};

/// How long each part of a timeline is. A week begins on Monday.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Granularity {
    Day,
    Week,
    Month,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OverviewQuery {
    pub scope: ReportScope,
    /// Asks for the hours of the week and for the campaigns by duration and cost.
    pub is_advanced: bool,
    /// Asks how many Sessions of each day and hour have no token counters.
    pub has_counter_coverage: bool,
    pub dimension: TimelineDimension,
    pub granularity: Granularity,
    /// How many parts of a timeline an answer can hold.
    pub max_buckets: usize,
}

impl OverviewQuery {
    pub fn fingerprint(&self) -> String {
        let mut identity = json!({ "includeAdvanced": self.is_advanced });
        if self.has_counter_coverage {
            identity["includeCounterCoverage"] = json!(true);
        }
        identity["query"] = self.scope.identity();
        identity["timeline"] = json!({
            "dimension": name_of(self.dimension),
            "granularity": match self.granularity {
                Granularity::Day => "day",
                Granularity::Week => "week",
                Granularity::Month => "month",
            },
        });
        format!("focused-overview-v1:{}", fnv1a64(&stringify(&identity)))
    }
}

const fn name_of(dimension: TimelineDimension) -> &'static str {
    match dimension {
        TimelineDimension::Campaign => "campaign",
        TimelineDimension::Harness => "harness",
        TimelineDimension::Machine => "machine",
        TimelineDimension::Model => "model",
        TimelineDimension::Origin => "origin",
        TimelineDimension::Project => "project",
        TimelineDimension::Provider => "provider",
    }
}

/// Costs are in US dollars. Tokens are sums of doubles.
#[derive(Clone, Debug, PartialEq)]
pub struct Overview {
    pub metadata: OverviewMetadata,
    /// When the first and the last Session were active, whatever the period.
    pub dates: Option<[Instant; 2]>,
    pub summary: SessionSummary,
    /// Whatever the period.
    pub timeline: Option<Timeline>,
    pub executive: ExecutiveOverview,
    /// Whatever the period.
    pub heatmap: Option<CalendarHeatmap>,
    /// Of as long a time before the period.
    pub previous_summary: Option<SessionSummary>,
    pub punchcard: Option<Punchcard>,
    pub records: Option<OverviewRecords>,
    pub shape: Option<SessionShape<OverviewItem>>,
    /// The campaigns that cost the most.
    pub top_items: Vec<OverviewItem>,
}

/// What the report was made with. The filters are those of its publication, not of the question.
#[derive(Clone, Debug, PartialEq)]
pub struct OverviewMetadata {
    pub filters: Value,
    pub generated_at: Value,
    pub omitted_rows: Value,
    pub time_zone: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SessionSummary {
    pub sessions: u64,
    /// Its known cost is the total.
    pub price: ApiPrice,
    /// Of the Sessions whose model has a price.
    pub mean_cost: f64,
    pub priced_sessions: u64,
    /// The Sessions with token counters whose tokens all have a price, when it was asked for.
    pub priced_measured_sessions: Option<u64>,
    pub actual_cost: f64,
    pub quota_cost: f64,
    pub unknown_actual: u64,
    pub fresh: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub tok_in: f64,
    pub tok_out: f64,
    pub rtk_saved: f64,
    pub rtk_input: f64,
    pub rtk_output: f64,
    pub rtk_sessions: u64,
    pub turns: f64,
    pub tools: f64,
    /// The Sessions without token counters whose usage no other of these holds.
    pub unmeasured_sessions: u64,
}

/// The hours of the week in the time zone of the report: seven days from Monday, each with its 24 hours.
#[derive(Clone, Debug, PartialEq)]
pub struct Punchcard {
    pub cells: Vec<Vec<PunchcardCell>>,
    pub max_sessions: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PunchcardCell {
    /// Of the Sessions whose model has a price.
    pub cost: f64,
    pub sessions: u64,
    pub unmeasured_sessions: Option<u64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OverviewRecords {
    pub busiest: Option<BusiestDay>,
    pub longest: Option<OverviewItem>,
    pub costliest: Option<OverviewItem>,
    /// How many days in a row have a Session, up to the last one.
    pub streak: u64,
    pub last_day: Option<Instant>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BusiestDay {
    pub start: Instant,
    pub cost: f64,
    pub sessions: u64,
    pub unmeasured_sessions: Option<u64>,
}

/// A campaign with the sums of its Sessions that pass the filter and of its automated reviews.
#[derive(Clone, Debug, PartialEq)]
pub struct OverviewItem {
    /// Whether it is a campaign. It is a Session alone otherwise.
    pub is_campaign: bool,
    pub cost: f64,
    pub is_cost_known: bool,
    pub duration_ms: Option<f64>,
    pub harness: String,
    pub label: String,
    /// Its Sessions that pass the filter.
    pub sessions: u64,
    pub unmeasured_sessions: u64,
    pub row: SessionRow,
}

/// `zone` is the one of the machine, which days are counted in, and `now` is in milliseconds since 1970.
pub fn overview(
    snapshot: &StoreSnapshot,
    query: &OverviewQuery,
    zone: &TimeZone,
    now: i64,
) -> Result<Overview, ReadError> {
    let overview = ServedRevision::read(snapshot, Some(query.scope.revision()), now, |revision| {
        let support = StoredSupport::of(stored_support(revision)?)?;
        let question = Question::new(query, &support, zone, now)?;
        if query.is_advanced {
            rows::overview(revision, &question)
        } else {
            counted::overview(revision, &question)
        }
    })?;
    Ok(overview)
}

/// What both forms need to answer.
struct Question<'a> {
    query: &'a OverviewQuery,
    /// The filter without its period.
    everlasting: SessionFilter,
    metadata: OverviewMetadata,
    report_zone: ReportTimeZone,
    zone: &'a TimeZone,
    calendar: Calendar,
    order: TextOrder,
    now: i64,
}

impl<'a> Question<'a> {
    fn new(
        query: &'a OverviewQuery,
        support: &StoredSupport,
        zone: &'a TimeZone,
        now: i64,
    ) -> Result<Self, StoreFailure> {
        let time_zone = support.member("timeZone").as_str().unwrap_or_default();
        Ok(Self {
            query,
            everlasting: SessionFilter {
                from: None,
                to: None,
                ..query.scope.filter().clone()
            },
            metadata: OverviewMetadata {
                filters: support.member("filters").clone(),
                generated_at: support.member("generatedAt").clone(),
                omitted_rows: support.member("omittedRows").clone(),
                time_zone: time_zone.to_owned(),
            },
            report_zone: ReportTimeZone::parse(time_zone).map_err(|error| StoreFailure::corrupt(error.to_string()))?,
            zone,
            calendar: Calendar::new(zone.clone()),
            order: TextOrder::new()?,
            now,
        })
    }

    /// The first and the last millisecond of as long a time before the period, and of a day at least. A period without an
    /// end ends when the report was made.
    fn previous_period(&self) -> Option<[i64; 2]> {
        const DAY_MS: i64 = 86_400_000;
        let filter = self.query.scope.filter();
        let from = filter.from?.ms();
        let generated_at = || self.metadata.generated_at.as_str().and_then(Instant::parse);
        let to = filter.to.or_else(generated_at)?.ms();
        Some([from - DAY_MS.max(to - from), from - 1])
    }
}

/// Only sums that are out of range make no price: each part of them was checked.
fn price_failure(error: InvalidPrice) -> StoreFailure {
    StoreFailure::corrupt(error.to_string())
}

fn together(prices: impl IntoIterator<Item = ApiPrice>) -> Result<ApiPrice, StoreFailure> {
    ApiPrice::combine(prices).map_err(price_failure)
}

fn nothing() -> Result<ApiPrice, StoreFailure> {
    together([])
}
