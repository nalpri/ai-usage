//! `report.activityRange`: how many Sessions were active in each hour of a period.

use std::fmt;

use serde::ser::SerializeTuple as _;
use serde::{Serialize, Serializer};
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ArrayBuilder, ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::RevisionUnavailable;
use crate::choice::{Is, choice};
use crate::number::{Count, described_whole};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::session::request::{exact_fields, filter_values, harnesses, local_time_cell, machines, text_query};
use crate::session::{LocalTimeCell, SessionFieldFilters, SessionOrigin};
use crate::text::{Day, Instant, Revision};

/// The last whole number that a double holds with every one before it.
const MAX_EXACT_INTEGER: i64 = (1 << 53) - 1;

#[derive(Clone, Copy, Debug)]
pub struct ActivityRange;

impl Operation for ActivityRange {
    const ID: &'static str = "report.activityRange";
    const SUMMARY: &'static str = "How many Sessions were active in each hour of a period, or why there is no report.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = super::FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = super::MAXIMUM_ANSWER_BYTES;

    type Request = ReportActivitySelection;
    type Answer = ReportActivityResult;
}

/// Which Sessions are counted, and of which days. A list that is empty leaves nothing out.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportActivitySelection {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub fields: Option<SessionFieldFilters>,
    #[schema(schema_with = harnesses)]
    pub harness: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub local_time_cell: Option<LocalTimeCell>,
    #[schema(schema_with = machines)]
    pub machine: Vec<String>,
    /// A Session of unknown origin is never left out.
    #[schema(max_items = 3)]
    pub origin: Vec<SessionOrigin>,
    /// A text that the names of a Session contain, in any case.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_length = 512)]
    pub query: Option<String>,
    pub range: ReportActivityPeriod,
    /// The current one when it is left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub revision: Option<Revision>,
}

/// The days of a period, as the address of a page names them.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReportActivityPeriod {
    /// The day that the report was made on.
    Today,
    LastDays(RollingDays),
    All,
    /// It leaves nothing out either.
    Custom,
    /// Both days included.
    Between([Option<Day>; 2]),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RollingDays {
    Seven,
    Thirty,
    Ninety,
}

impl RollingDays {
    pub const fn count(self) -> u16 {
        match self {
            Self::Seven => 7,
            Self::Thirty => 30,
            Self::Ninety => 90,
        }
    }
}

impl ReportActivityPeriod {
    pub fn parse(text: &str) -> Option<Self> {
        let day = |text: &str| match text {
            "" => Some(None),
            text => Day::parse(text).map(Some),
        };
        match text {
            "today" => Some(Self::Today),
            "7d" => Some(Self::LastDays(RollingDays::Seven)),
            "30d" => Some(Self::LastDays(RollingDays::Thirty)),
            "90d" => Some(Self::LastDays(RollingDays::Ninety)),
            "all" => Some(Self::All),
            "custom" => Some(Self::Custom),
            days => {
                let (from, to) = days.split_once("..")?;
                Some(Self::Between([day(from)?, day(to)?]))
            }
        }
    }
}

impl fmt::Display for ReportActivityPeriod {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Today => formatter.write_str("today"),
            Self::LastDays(days) => write!(formatter, "{}d", days.count()),
            Self::All => formatter.write_str("all"),
            Self::Custom => formatter.write_str("custom"),
            Self::Between([from, to]) => {
                let text = |day: &Option<Day>| day.as_ref().map(ToString::to_string).unwrap_or_default();
                write!(formatter, "{}..{}", text(from), text(to))
            }
        }
    }
}

impl Serialize for ReportActivityPeriod {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl PartialSchema for ReportActivityPeriod {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .pattern(Some(
                r"^(today|7d|30d|90d|all|custom|(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?)$",
            ))
            .description(Some(
                "The days of a period: `today`, the last `7d`, `30d` or `90d`, `all`, `custom` which is all of them too, or the first and the last day with two dots between them, of which either may be left out. Each is a day that exists.",
            ))
            .into()
    }
}

impl ToSchema for ReportActivityPeriod {}

impl Request for ReportActivitySelection {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(
            &members,
            &[
                "revision",
                "fields",
                "query",
                "localTimeCell",
                "harness",
                "machine",
                "origin",
                "range",
            ],
        );
        let revision = reader.optional_member(&mut members, "revision", |reader, value| {
            match value.as_str().and_then(Revision::parse) {
                Some(revision) => Some(revision),
                // The words of the TypeScript application, which says more for the other operations.
                None => reader.refuse("<Declaration>"),
            }
        });
        let fields = reader.optional_member(&mut members, "fields", exact_fields);
        let query = reader.optional_member(&mut members, "query", text_query);
        let local_time_cell = reader.optional_member(&mut members, "localTimeCell", local_time_cell);
        let harness = reader.member(&mut members, "harness", filter_values);
        let machine = reader.member(&mut members, "machine", filter_values);
        let origin = reader.member(&mut members, "origin", |reader, value| {
            reader.list(value, 3, |reader, value| match value.as_str() {
                Some("human") => Some(SessionOrigin::Human),
                Some("subagent") => Some(SessionOrigin::Subagent),
                Some("classifier") => Some(SessionOrigin::Classifier),
                _ => reader.refuse(r#""human" | "subagent" | "classifier""#),
            })
        });
        let range = reader.member(&mut members, "range", |reader, value| {
            let text = reader.text(value)?;
            ReportActivityPeriod::parse(&text).or_else(|| reader.refuse("a dashboard range in its URL form"))
        });
        let request = || {
            Some(Self {
                fields: fields?,
                harness: harness?,
                local_time_cell: local_time_cell?,
                machine: machine?,
                origin: origin?,
                query: query?,
                range: range?,
                revision: revision?,
            })
        };
        reader.finish(request())
    }
}

choice!(ReportActivityResult by "ok" {
    "true" => Read(ReadActivity),
    "false" => Unavailable(UnavailableActivity),
});

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReadActivity {
    #[schema(inline)]
    pub ok: Is<true>,
    pub range: ReportActivityRange,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UnavailableActivity {
    pub error: RevisionUnavailable,
    #[schema(inline)]
    pub ok: Is<false>,
}

/// The Sessions of each hour, by the last moment each was active, on the clocks of the machine of the server.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportActivityRange {
    /// Only the hours with Sessions, in their order.
    #[schema(max_items = 43_920)]
    pub cells: Vec<ReportActivityCell>,
    /// The first day. The last one is at most five years later.
    pub from: Day,
    pub generated_at: Instant,
    /// When each hour of the day begins, and the next day, in milliseconds since 1970. Only when there is one day.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = hour_boundaries)]
    pub hour_boundaries: Option<Vec<i64>>,
    /// Null when no Session is counted.
    #[schema(required)]
    pub latest: Option<ReportActivityLatest>,
    pub revision: Revision,
    pub to: Day,
}

fn hour_boundaries() -> RefOr<Schema> {
    ArrayBuilder::new()
        .items(
            ObjectBuilder::new()
                .schema_type(Type::Integer)
                .minimum(Some(-MAX_EXACT_INTEGER))
                .maximum(Some(MAX_EXACT_INTEGER)),
        )
        .min_items(Some(25))
        .max_items(Some(25))
        .description(Some(
            "When each hour of the day begins, and the next day, in milliseconds since 1970. Only when there is one day.",
        ))
        .into()
}

/// One hour with Sessions.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReportActivityCell {
    /// From the first day, which is 0.
    pub day: Count,
    pub hour: u8,
    pub sessions: Count,
}

impl Serialize for ReportActivityCell {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut cell = serializer.serialize_tuple(3)?;
        cell.serialize_element(&self.day)?;
        cell.serialize_element(&self.hour)?;
        cell.serialize_element(&self.sessions)?;
        cell.end()
    }
}

impl PartialSchema for ReportActivityCell {
    fn schema() -> RefOr<Schema> {
        ArrayBuilder::new()
            .items(Count::schema())
            .min_items(Some(3))
            .max_items(Some(3))
            .description(Some(
                "One hour with Sessions: its day, counted from the first one which is 0, the hour from 0 to 23, and how many Sessions it has, at least one.",
            ))
            .into()
    }
}

impl ToSchema for ReportActivityCell {}

/// The Session that was active last.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportActivityLatest {
    /// From the first day, which is 0.
    pub day: Count,
    #[schema(schema_with = described_whole::<0, 23>)]
    pub hour: u8,
    /// How long before the report was made.
    pub minutes_ago: Count,
}
