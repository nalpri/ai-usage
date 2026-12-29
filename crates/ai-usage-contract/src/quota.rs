//! Subscription quotas: their history, and the resets a provider announces in public.

use ai_usage_domain::quota::history;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use crate::number::{Count, Percent, Seconds, whole_number};
use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::{EmptyRequest, Issue, Request, decode_whole, not_null};
use crate::text::{Instant, Name};

/// How full each allowance was over a period, and the latest state of each account.
#[derive(Clone, Copy, Debug)]
pub struct History;

impl Operation for History {
    const ID: &'static str = "quota.history";
    const SUMMARY: &'static str = "How full each allowance was over a period, and the latest state of each account.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::ForbiddenDemo, 500),
        (Family::InvalidInput, 500),
        (Family::Unavailable, 500),
    ];
    const MAXIMUM_ANSWER_BYTES: usize = 2 * 1024 * 1024;

    type Request = QuotaHistoryRequest;
    type Answer = QuotaHistory;
}

/// The latest resets that OpenAI announced for Codex, read from a public page.
#[derive(Clone, Copy, Debug)]
pub struct Announcements;

impl Operation for Announcements {
    const ID: &'static str = "quota.announcements";
    const SUMMARY: &'static str = "The latest resets announced for Codex, as a public page lists them.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[(Family::ForbiddenDemo, 500), (Family::Unavailable, 500)];

    type Request = EmptyRequest;
    type Answer = ResetAnnouncements;
}

/// `from` is not after `to`.
#[derive(Clone, Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaHistoryRequest {
    pub from: Instant,
    /// One machine. All of them when it is left out.
    #[serde(default, deserialize_with = "not_null")]
    #[schema(nullable = false)]
    pub machine_id: Option<Name>,
    /// 1000 when it is left out or null.
    #[serde(default)]
    pub maximum_points: Option<PointBudget>,
    /// One provider. All of them when it is left out.
    #[serde(default, deserialize_with = "not_null")]
    #[schema(nullable = false)]
    pub provider_key: Option<Name>,
    pub to: Instant,
}

impl Request for QuotaHistoryRequest {
    const NO_OBJECT: &'static str = "Invalid provider quota history request.";

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let request: Self = decode_whole(members, Self::NO_OBJECT)?;
        if request.from.epoch_ms() > request.to.epoch_ms() {
            return Err(vec![Issue::of_whole(Self::NO_OBJECT)]);
        }
        Ok(request)
    }
}

/// How many points an answer may hold.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PointBudget(u32);

impl PointBudget {
    const MINIMUM: u32 = 2;

    pub fn get(self) -> u32 {
        self.0
    }
}

impl Default for PointBudget {
    fn default() -> Self {
        Self(history::DEFAULT_MAXIMUM_POINTS)
    }
}

impl<'de> Deserialize<'de> for PointBudget {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let points = whole_number(deserializer)?;
        if !(Self::MINIMUM..=history::MAXIMUM_POINTS).contains(&points) {
            return Err(serde::de::Error::custom("out of its range"));
        }
        Ok(Self(points))
    }
}

impl PartialSchema for PointBudget {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Integer)
            .minimum(Some(Self::MINIMUM))
            .maximum(Some(history::MAXIMUM_POINTS))
            .into()
    }
}

impl ToSchema for PointBudget {}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaHistory {
    /// Of every point that was read, before some were left out.
    pub coverage: Vec<QuotaCoverage>,
    pub generated_at: Instant,
    pub latest: Vec<ProviderStatus>,
    /// Oldest first.
    pub points: Vec<QuotaHistoryPoint>,
    /// Stored readings that could not be read.
    pub skipped: Count,
    /// The period holds more points than there are here.
    pub truncated: bool,
}

/// One allowance in one reading, over the time it was seen unchanged.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaHistoryPoint {
    /// The first measurement after a reading without any, of the same account and source. Left out otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub resumed: Option<Resumed>,
    #[schema(required)]
    pub account_scope: Option<String>,
    pub blocked: bool,
    pub first_observed_at: Instant,
    #[schema(required)]
    pub group: Option<Name>,
    pub last_observed_at: Instant,
    #[schema(required)]
    pub limit_seconds: Option<Seconds>,
    pub machine_id: Name,
    #[schema(required)]
    pub machine_label: Option<String>,
    #[schema(required)]
    pub plan: Option<String>,
    pub provider_key: Name,
    pub provider_label: Name,
    #[schema(required)]
    pub reset_at: Option<Instant>,
    pub source: QuotaSource,
    /// Null when the provider did not say.
    #[schema(required)]
    pub used_percent: Option<Percent>,
    pub window_id: Name,
    pub window_label: Name,
}

/// Always `true`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Resumed;

impl Serialize for Resumed {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bool(true)
    }
}

impl PartialSchema for Resumed {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Boolean)
            .enum_values(Some([true]))
            .into()
    }
}

impl ToSchema for Resumed {}

/// Where a reading comes from.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct QuotaSource {
    pub confidence: QuotaConfidence,
    pub key: Name,
    pub mode: QuotaSourceMode,
}

/// How far a source is to be believed, best first.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum QuotaConfidence {
    Authoritative,
    Derived,
    Historical,
}

/// How a source came by a reading.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum QuotaSourceMode {
    Poll,
    Push,
    Backfill,
}

/// How well the readings of one allowance cover the period.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaCoverage {
    #[schema(required)]
    pub account_scope: Option<String>,
    pub first_observed_at: Instant,
    pub last_observed_at: Instant,
    pub largest_gap_ms: Count,
    pub machine_id: Name,
    pub point_count: Count,
    pub provider_key: Name,
    pub source_confidence: QuotaConfidence,
    pub source_key: Name,
    pub window_id: Name,
}

/// The last known state of one account of a provider on one machine.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderStatus {
    /// When it was last confirmed.
    pub generated_at: Instant,
    /// The provider, followed by `:` and the account when it is known.
    pub key: Name,
    pub label: Name,
    pub machine_id: Name,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub machine_label: Option<Name>,
    #[schema(required)]
    pub plan: Option<String>,
    /// Left out when the source says nothing of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub reset_credits_available: Option<Count>,
    /// Left out when the source gives no list.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub reset_credits: Option<Vec<ResetCredit>>,
    pub source: ProviderStatusSource,
    pub state: ProviderState,
    pub windows: Vec<QuotaWindow>,
}

/// What kind of source a status rests on.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderStatusSource {
    LocalHistory,
    LiveApi,
    Manual,
    Unsupported,
}

/// What a reading is worth.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderState {
    Ok,
    Partial,
    AuthRequired,
    Unsupported,
    Stale,
    Error,
}

/// A reset that the account may still use, or has used.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResetCredit {
    #[schema(required)]
    pub expires_at: Option<Instant>,
    #[schema(required)]
    pub granted_at: Option<Instant>,
    pub status: ResetCreditStatus,
    #[schema(required)]
    pub days_left: Option<Count>,
    pub title: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ResetCreditStatus {
    Available,
    Redeeming,
    Redeemed,
    Unknown,
}

/// What a provider says of one allowance. Null is a fact it did not give, never a zero.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaWindow {
    pub blocked: bool,
    #[schema(required)]
    pub group: Option<Name>,
    pub id: Name,
    pub label: Name,
    #[schema(required)]
    pub limit_seconds: Option<Seconds>,
    #[schema(required)]
    pub remaining_percent: Option<Percent>,
    /// An RFC 3339 instant, in the spelling of the provider.
    #[schema(required, format = DateTime)]
    pub resets_at: Option<String>,
    pub scope: QuotaWindowScope,
    #[schema(required)]
    pub used_percent: Option<Percent>,
}

/// What a window limits.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum QuotaWindowScope {
    Global,
    Model,
    Provider,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResetAnnouncements {
    /// When the page was last read.
    pub checked_at: Instant,
    /// Latest first.
    #[schema(max_items = 256)]
    pub events: Vec<ResetAnnouncement>,
    /// The page could not be read since.
    pub stale: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResetAnnouncement {
    #[schema(min_length = 1, max_length = 100)]
    pub id: String,
    pub announced_at: Instant,
    pub kind: ResetAnnouncementKind,
    /// The post that says so.
    #[schema(required, min_length = 1, max_length = 256)]
    pub url: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ResetAnnouncementKind {
    /// Every allowance starts again.
    Automatic,
    /// A reset to use later.
    Banked,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::request::Step;

    fn decode(body: &str) -> Result<QuotaHistoryRequest, Vec<Issue>> {
        QuotaHistoryRequest::decode(serde_json::from_str(body).unwrap())
    }

    const RANGE: &str = r#""from":"2026-07-15T09:00:00.000Z","to":"2026-07-15T11:00:00.000Z""#;

    #[test]
    fn a_request_is_read_as_json_parse_reads_it() {
        for (budget, expected) in [
            ("", None),
            (r#","maximumPoints":null"#, None),
            (r#","maximumPoints":2"#, Some(2)),
            (r#","maximumPoints":2.0"#, Some(2)),
            (r#","maximumPoints":3e1"#, Some(30)),
            (r#","maximumPoints":5000"#, Some(5000)),
            (r#","maximumPoints":1,"maximumPoints":7"#, Some(7)),
        ] {
            let request = decode(&format!("{{{RANGE}{budget}}}")).unwrap();
            assert_eq!(request.maximum_points.map(PointBudget::get), expected, "{budget}");
        }
        let request = decode(&format!(r#"{{"from":"9",{RANGE},"machineId":"  a "}}"#)).unwrap();
        assert_eq!(request.machine_id.as_ref().map(Name::trimmed), Some("a"));
        assert_eq!(request.provider_key, None);
    }

    #[test]
    fn a_request_that_breaks_a_bound_is_refused_whole() {
        for body in [
            "null".to_owned(),
            "[]".to_owned(),
            "{}".to_owned(),
            r#""text""#.to_owned(),
            format!(r#"{{{RANGE},"maximumPoints":1}}"#),
            format!(r#"{{{RANGE},"maximumPoints":5001}}"#),
            format!(r#"{{{RANGE},"maximumPoints":2.5}}"#),
            format!(r#"{{{RANGE},"maximumPoints":"30"}}"#),
            format!(r#"{{{RANGE},"maximumPoints":-30}}"#),
            format!(r#"{{{RANGE},"machineId":null}}"#),
            format!(r#"{{{RANGE},"machineId":" "}}"#),
            format!(r#"{{{RANGE},"providerKey":""}}"#),
            format!(r#"{{{RANGE},"providerKey":3}}"#),
            format!(r#"{{{RANGE},"accountScope":"a"}}"#),
            r#"{"from":"2026-07-15T09:00:00.000Z"}"#.to_owned(),
            r#"{"from":"2026-07-15T09:00:00Z","to":"2026-07-15T11:00:00.000Z"}"#.to_owned(),
            r#"{"from":"2026-07-15T11:00:00.001Z","to":"2026-07-15T11:00:00.000Z"}"#.to_owned(),
        ] {
            let issues = decode(&body).unwrap_err();
            assert_eq!(
                issues,
                [Issue::of_whole("Invalid provider quota history request.")],
                "{body}"
            );
        }
    }

    #[test]
    fn a_request_for_nothing_names_each_member_it_has() {
        assert_eq!(EmptyRequest::decode(serde_json::json!({})), Ok(EmptyRequest {}));
        assert_eq!(
            EmptyRequest::decode(Value::Null),
            Err(vec![Issue::of_whole("Expected object")])
        );
        let issues = EmptyRequest::decode(serde_json::json!({"a": 1, "b": 2})).unwrap_err();
        assert_eq!(
            serde_json::to_string(&issues).unwrap(),
            r#"[{"path":["a"],"message":"Expected never"},{"path":["b"],"message":"Expected never"}]"#
        );
        // JavaScript gives the names that are indexes first.
        let issues = EmptyRequest::decode(serde_json::json!({"b": 1, "12": 2, "2": 3})).unwrap_err();
        let named: Vec<_> = issues.into_iter().flat_map(|issue| issue.path).collect();
        assert_eq!(named, ["2", "12", "b"].map(|name| Step::Member(name.to_owned())));
    }
}
