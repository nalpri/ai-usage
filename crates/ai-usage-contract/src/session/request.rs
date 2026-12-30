//! What is asked of the Sessions. Lengths are counted in UTF-16 units.

use ai_usage_domain::served_row::SortField;
use ai_usage_domain::text::trimmed;
use serde::{Serialize, Serializer};
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ArrayBuilder, ObjectBuilder, OneOfBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::row::SessionOrigin;
use crate::number::described_whole;
use crate::reader::Reader;
use crate::request::{Issue, Request};
use crate::text::{Instant, Revision};

const MAX_PAGE_SIZE: u32 = 200;
/// How long a value of a filter may be, and the text that is looked for.
const MAX_VALUE_UNITS: usize = 512;
const MAX_VALUES: usize = 100;
/// How long an identity or a cursor may be.
const MAX_IDENTITY_UNITS: usize = 4096;

/// A list of the campaigns of a revision, or of their Sessions, and which page of it.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionQuery {
    /// The `nextCursor` of the page before, with the same members but for this one. Null for the first page.
    #[schema(required, min_length = 1, max_length = 4096)]
    pub cursor: Option<String>,
    pub filters: SessionFilters,
    #[schema(schema_with = described_whole::<1, MAX_PAGE_SIZE>)]
    pub page_size: u32,
    pub range: SessionRange,
    pub revision: Revision,
    /// Each column once. The next one decides between equals.
    #[schema(min_items = 1, max_items = 25)]
    pub sort: Vec<SessionSort>,
}

/// Which Sessions a list holds. A list of values that is empty leaves nothing out.
///
/// In a list, the spaces around a value count for nothing. No text has more than 512 UTF-16 units: a character such as an emoji has two.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionFilters {
    pub fields: SessionFieldFilters,
    #[schema(schema_with = harnesses)]
    pub harness: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub local_time_cell: Option<LocalTimeCell>,
    #[schema(schema_with = machines)]
    pub machine: Vec<String>,
    /// A Session of unknown origin is never left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 100)]
    pub origin: Option<Vec<SessionOrigin>>,
    /// A text that the names of a Session contain, in any case.
    #[schema(max_length = 512)]
    pub query: String,
}

/// Exact values. One that is left out leaves nothing out.
#[derive(Clone, Debug, Default, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SessionFieldFilters {
    /// Keys of campaigns.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub campaign: Option<ExactValues>,
    /// Keys of models.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub model: Option<ExactValues>,
    /// Keys of projects.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub project: Option<ExactValues>,
    /// Providers, as they are shown.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub provider: Option<ExactValues>,
}

/// One value, or any of several.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum ExactValues {
    One(String),
    AnyOf(Vec<String>),
}

impl ExactValues {
    pub fn into_list(self) -> Vec<String> {
        match self {
            Self::One(value) => vec![value],
            Self::AnyOf(values) => values,
        }
    }
}

impl PartialSchema for ExactValues {
    fn schema() -> RefOr<Schema> {
        let value = ObjectBuilder::new()
            .schema_type(Type::String)
            .min_length(Some(1))
            .max_length(Some(MAX_VALUE_UNITS));
        OneOfBuilder::new()
            .item(value)
            .item(filter_list().min_items(Some(1)))
            .into()
    }
}

pub(crate) fn harnesses() -> RefOr<Schema> {
    filter_list().description(Some("Harnesses, as they are shown.")).into()
}

pub(crate) fn machines() -> RefOr<Schema> {
    filter_list().description(Some("Identities of machines.")).into()
}

fn filter_list() -> ArrayBuilder {
    ArrayBuilder::new()
        .items(ObjectBuilder::new().schema_type(Type::String).min_length(Some(1)))
        .max_items(Some(MAX_VALUES))
}

impl ToSchema for ExactValues {}

/// One hour of the week, in the time zone of the report.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LocalTimeCell {
    #[schema(schema_with = described_whole::<0, 23>)]
    pub hour: u8,
    /// From 0, which is Monday, to 6.
    #[schema(schema_with = described_whole::<0, 6>)]
    pub weekday: u8,
}

/// When the Sessions were last active, both ends included. `from` is not after `to`.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SessionRange {
    #[schema(required)]
    pub from: Option<Instant>,
    #[schema(required)]
    pub to: Option<Instant>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SessionSort {
    pub desc: bool,
    pub id: SessionSortColumn,
}

/// A column of a list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SessionSortColumn(pub SortField);

impl Serialize for SessionSortColumn {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.0.as_str())
    }
}

impl PartialSchema for SessionSortColumn {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .enum_values(Some(SortField::ALL.map(SortField::as_str)))
            .into()
    }
}

impl ToSchema for SessionSortColumn {}

/// The Sessions of one campaign, but for its first one.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionCampaignChildrenRequest {
    /// Without spaces around it.
    #[schema(min_length = 1, max_length = 512)]
    pub campaign_key: String,
    pub query: SessionQuery,
}

/// The Sessions around one, in the order of a list. The cursor and the size of the page say nothing here.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionNeighborRequest {
    pub query: SessionQuery,
    /// Without spaces around it.
    #[schema(min_length = 1, max_length = 4096)]
    pub row_id: String,
}

/// One Session, by the identity of its row, or else by what its harness calls it.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionLookupRequest {
    /// Without spaces around it.
    #[schema(min_length = 1, max_length = 4096)]
    pub revision: String,
    /// Without spaces around it.
    #[schema(min_length = 1, max_length = 4096)]
    pub row_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub source: Option<SessionLookupSource>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionLookupSource {
    /// The harness, as it is shown.
    #[schema(min_length = 1, max_length = 4096)]
    pub harness: String,
    #[schema(min_length = 1, max_length = 4096)]
    pub machine_id: String,
    #[schema(min_length = 1, max_length = 4096)]
    pub source_session_id: String,
}

const NO_OBJECT: &str = "Expected object";

impl Request for SessionQuery {
    const NO_OBJECT: &'static str = NO_OBJECT;

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        let query = query(&mut reader, Value::Object(members));
        reader.finish(query)
    }
}

impl Request for SessionCampaignChildrenRequest {
    const NO_OBJECT: &'static str = NO_OBJECT;

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["campaignKey", "query"]);
        let campaign_key = reader.member(&mut members, "campaignKey", |reader, value| {
            trimmed_text(reader, value, MAX_VALUE_UNITS)
        });
        let query = reader.member(&mut members, "query", query);
        reader.finish(
            campaign_key
                .zip(query)
                .map(|(campaign_key, query)| Self { campaign_key, query }),
        )
    }
}

impl Request for SessionNeighborRequest {
    const NO_OBJECT: &'static str = NO_OBJECT;

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["query", "rowId"]);
        let query = reader.member(&mut members, "query", query);
        let row_id = reader.member(&mut members, "rowId", identity);
        reader.finish(query.zip(row_id).map(|(query, row_id)| Self { query, row_id }))
    }
}

impl Request for SessionLookupRequest {
    const NO_OBJECT: &'static str = NO_OBJECT;

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["revision", "rowId", "source"]);
        let revision = reader.member(&mut members, "revision", identity);
        let row_id = reader.member(&mut members, "rowId", identity);
        let source = reader.optional_member(&mut members, "source", |reader, value| {
            let mut members = reader.object(value, &["harness", "machineId", "sourceSessionId"])?;
            let mut name = |member: &str| {
                reader.member(&mut members, member, |reader, value| {
                    reader.bounded_text(value, 1, MAX_IDENTITY_UNITS)
                })
            };
            let (harness, machine_id, source_session_id) =
                (name("harness"), name("machineId"), name("sourceSessionId"));
            Some(SessionLookupSource {
                harness: harness?,
                machine_id: machine_id?,
                source_session_id: source_session_id?,
            })
        });
        let request = || {
            Some(Self {
                revision: revision?,
                row_id: row_id?,
                source: source?,
            })
        };
        reader.finish(request())
    }
}

fn query(reader: &mut Reader, value: Value) -> Option<SessionQuery> {
    let mut members = reader.object(value, &["cursor", "filters", "pageSize", "range", "revision", "sort"])?;
    // Each is read before any of them ends the reading: a refusal names all that is wrong.
    let cursor = reader.member(&mut members, "cursor", |reader, value| {
        reader.text_or_null(value, 1, MAX_IDENTITY_UNITS)
    });
    let filters = reader.member(&mut members, "filters", filters);
    let page_size = reader.member(&mut members, "pageSize", |reader, value| {
        whole_number(reader, &value, 1..=MAX_PAGE_SIZE, "an integer from 1 to 200")
    });
    let range = reader.member(&mut members, "range", range);
    let revision = reader.member(&mut members, "revision", |reader, value| revision(reader, &value));
    let sort = reader.member(&mut members, "sort", |reader, value| match sort_of(value) {
        Some(sort) => Some(sort),
        None => reader.refuse("a non-empty bounded sort with each field once"),
    });
    Some(SessionQuery {
        cursor: cursor?,
        filters: filters?,
        page_size: page_size?,
        range: range?,
        revision: revision?,
        sort: sort?,
    })
}

/// Declares a question about the Session behind one row of a revision.
macro_rules! row_request {
    ($name:ident) => {
        #[derive(Clone, Debug, PartialEq, serde::Serialize, utoipa::ToSchema)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name {
            pub revision: crate::text::Revision,
            #[schema(min_length = 1, max_length = 512)]
            pub row_id: String,
        }

        impl crate::request::Request for $name {
            const NO_OBJECT: &'static str = "Expected object";

            fn of_members(
                members: serde_json::Map<String, serde_json::Value>,
            ) -> Result<Self, Vec<crate::request::Issue>> {
                let (revision, row_id) = crate::session::request::row_of(members)?;
                Ok(Self { revision, row_id })
            }
        }
    };
}
pub(crate) use row_request;

pub(crate) fn row_of(mut members: Map<String, Value>) -> Result<(Revision, String), Vec<Issue>> {
    let mut reader = Reader::default();
    reader.known(&members, &["revision", "rowId"]);
    let revision = reader.member(&mut members, "revision", |reader, value| revision(reader, &value));
    let row_id = reader.member(&mut members, "rowId", |reader, value| {
        reader.bounded_text(value, 1, 512)
    });
    reader.finish(revision.zip(row_id))
}

pub(crate) fn revision(reader: &mut Reader, value: &Value) -> Option<Revision> {
    match value.as_str().and_then(Revision::parse) {
        Some(revision) => Some(revision),
        None => reader.refuse("a canonical opaque identifier"),
    }
}

pub(crate) fn filters(reader: &mut Reader, value: Value) -> Option<SessionFilters> {
    let names = ["fields", "harness", "localTimeCell", "machine", "origin", "query"];
    let mut members = reader.object(value, &names)?;
    let fields = reader.member(&mut members, "fields", exact_fields);
    let harness = reader.member(&mut members, "harness", filter_values);
    let local_time_cell = reader.optional_member(&mut members, "localTimeCell", local_time_cell);
    let machine = reader.member(&mut members, "machine", filter_values);
    let origin = reader.optional_member(&mut members, "origin", |reader, value| {
        reader.list(value, MAX_VALUES, |reader, value| {
            let origin = reader.text(value)?;
            match trimmed(&origin) {
                "human" => Some(SessionOrigin::Human),
                "subagent" => Some(SessionOrigin::Subagent),
                "classifier" => Some(SessionOrigin::Classifier),
                _ => reader.refuse("a session origin"),
            }
        })
    });
    let query = reader.member(&mut members, "query", text_query);
    Some(SessionFilters {
        fields: fields?,
        harness: harness?,
        local_time_cell: local_time_cell?,
        machine: machine?,
        origin: origin?,
        query: query?,
    })
}

pub(crate) fn exact_fields(reader: &mut Reader, value: Value) -> Option<SessionFieldFilters> {
    let mut members = reader.object(value, &["campaign", "model", "project", "provider"])?;
    let mut values = |field: &str| reader.optional_member(&mut members, field, exact_values);
    let (campaign, model, project, provider) = (
        values("campaign"),
        values("model"),
        values("project"),
        values("provider"),
    );
    Some(SessionFieldFilters {
        campaign: campaign?,
        model: model?,
        project: project?,
        provider: provider?,
    })
}

pub(crate) fn local_time_cell(reader: &mut Reader, value: Value) -> Option<LocalTimeCell> {
    let mut members = reader.object(value, &["hour", "weekday"])?;
    let hour = reader.member(&mut members, "hour", |reader, value| {
        whole_number(reader, &value, 0..=23, "an hour from 0 to 23")
    });
    let weekday = reader.member(&mut members, "weekday", |reader, value| {
        whole_number(reader, &value, 0..=6, "a weekday from 0 to 6")
    });
    Some(LocalTimeCell {
        hour: hour?,
        weekday: weekday?,
    })
}

/// The text that is looked for.
pub(crate) fn text_query(reader: &mut Reader, value: Value) -> Option<String> {
    reader.bounded_text(value, 0, MAX_VALUE_UNITS)
}

fn exact_values(reader: &mut Reader, value: Value) -> Option<ExactValues> {
    if value.is_string() {
        return trimmed_text(reader, value, MAX_VALUE_UNITS).map(ExactValues::One);
    }
    if !value.is_array() {
        return reader.refuse("string | array");
    }
    let values = filter_values(reader, value)?;
    if values.is_empty() {
        return reader.refuse("a value with a length of at least 1");
    }
    Some(ExactValues::AnyOf(values))
}

pub(crate) fn filter_values(reader: &mut Reader, value: Value) -> Option<Vec<String>> {
    reader.list(value, MAX_VALUES, |reader, value| {
        let value = reader.text(value)?;
        if (1..=MAX_VALUE_UNITS).contains(&units(trimmed(&value))) {
            return Some(value);
        }
        reader.refuse("a string that is not blank once trimmed")
    })
}

pub(crate) fn range(reader: &mut Reader, value: Value) -> Option<SessionRange> {
    let mut members = reader.object(value, &["from", "to"])?;
    let is_exact = members.keys().all(|name| name == "from" || name == "to");
    let mut end = |name: &str| {
        reader.member(&mut members, name, |reader, value| {
            if value.is_null() {
                return Some(None);
            }
            match value.as_str().and_then(Instant::parse) {
                Some(instant) => Some(Some(instant)),
                None => reader.refuse("a canonical ISO timestamp"),
            }
        })
    };
    let (from, to) = (end("from"), end("to"));
    let range = SessionRange { from: from?, to: to? };
    // The texts are compared, as the other server does: years past 9999 come before every other.
    let is_reversed = matches!(&range, SessionRange { from: Some(from), to: Some(to) } if from.as_str() > to.as_str());
    if is_exact && is_reversed {
        return reader.refuse("a range whose start is not after its end");
    }
    Some(range)
}

/// Its defects are not told apart.
fn sort_of(value: Value) -> Option<Vec<SessionSort>> {
    let Value::Array(entries) = value else {
        return None;
    };
    if !(1..=SortField::ALL.len()).contains(&entries.len()) {
        return None;
    }
    let mut sort: Vec<SessionSort> = Vec::with_capacity(entries.len());
    for entry in entries {
        let members = entry.as_object().filter(|members| members.len() == 2)?;
        let entry = SessionSort {
            desc: members.get("desc")?.as_bool()?,
            id: SessionSortColumn(SortField::parse(members.get("id")?.as_str()?)?),
        };
        if sort.iter().any(|earlier| earlier.id == entry.id) {
            return None;
        }
        sort.push(entry);
    }
    Some(sort)
}

fn identity(reader: &mut Reader, value: Value) -> Option<String> {
    trimmed_text(reader, value, MAX_IDENTITY_UNITS)
}

fn trimmed_text(reader: &mut Reader, value: Value, maximum: usize) -> Option<String> {
    let text = reader.text(value)?;
    if (1..=maximum).contains(&units(&text)) && trimmed(&text) == text {
        return Some(text);
    }
    reader.refuse(&format!("a non-empty trimmed string of at most {maximum} characters"))
}

fn whole_number<T: TryFrom<u32>>(
    reader: &mut Reader,
    value: &Value,
    range: std::ops::RangeInclusive<u32>,
    expected: &str,
) -> Option<T> {
    let number = reader.number(value)?;
    let number = range.into_iter().find(|whole| f64::from(*whole) == number);
    match number.and_then(|number| T::try_from(number).ok()) {
        Some(number) => Some(number),
        None => reader.refuse(expected),
    }
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}
