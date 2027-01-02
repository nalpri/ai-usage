//! The chronology of a Session that ran on this machine, from the history that its harness keeps.
//!
//! This says how a detail is written, and the bounds of each member. That its members agree with each other, for example
//! that the active and the idle time make the whole Session, is held by `ai-usage-session-detail`.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::request::row_request;
use crate::choice::choice;
use crate::number::{Amount, Count};
use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::text::{Instant, Revision};
use crate::work_routing::forms::texts;

#[derive(Clone, Copy, Debug)]
pub struct Detail;

impl Operation for Detail {
    const ID: &'static str = "session.detail";
    const SUMMARY: &'static str =
        "The prompts, the turns and the sub-agents of a local Session, from the history of its harness.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::Forbidden, 500),
        (Family::ForbiddenDemo, 500),
        (Family::InvalidInput, 500),
        (Family::Unavailable, 500),
    ];

    type Request = SessionDetailRequest;
    type Answer = SessionDetailResponse;
}

row_request!(SessionDetailRequest);

choice!(SessionDetailResponse by "status" {
    "available" => Available(SessionDetailAvailable),
    "unavailable" => Unavailable(SessionDetailUnavailable),
});

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SessionDetailAvailable {
    pub consistency: SessionDetailConsistency,
    pub detail: Box<SessionDetail>,
    pub revision: Revision,
    #[schema(inline)]
    pub status: SessionDetailAvailableStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailAvailableStatus {
    Available,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailUnavailable {
    /// When the history still had this Session, as far as the store knows. Only with `not-found`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub last_read_from_local_history_at: Option<Instant>,
    #[schema(min_length = 1, max_length = 1024)]
    pub message: String,
    pub reason: SessionDetailUnavailableReason,
    #[schema(inline)]
    pub status: SessionDetailUnavailableStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailUnavailableStatus {
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailUnavailableReason {
    HistoryUnavailable,
    NotFound,
    NotLocal,
    ReportProvenanceUnavailable,
    ReportRowNotFound,
    RevisionExpired,
    Unsupported,
}

choice!(
    /// Whether the history still says what the report says. A field that one of the two does not know is not checked.
    SessionDetailConsistency by "status" {
        "matches-report" => Matches(SessionDetailMatchesReport),
        "differs-from-report" => Differs(SessionDetailDiffersFromReport),
        "cannot-compare" => NotCompared(SessionDetailCannotCompare),
    }
);

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailMatchesReport {
    #[schema(max_items = 7)]
    pub checked_fields: Vec<SessionDetailComparableField>,
    #[schema(inline)]
    pub status: SessionDetailMatchesReportStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailMatchesReportStatus {
    MatchesReport,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailDiffersFromReport {
    #[schema(max_items = 7)]
    pub checked_fields: Vec<SessionDetailComparableField>,
    /// Some of the checked ones.
    #[schema(min_items = 1, max_items = 7)]
    pub differing_fields: Vec<SessionDetailComparableField>,
    #[schema(inline)]
    pub status: SessionDetailDiffersFromReportStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailDiffersFromReportStatus {
    DiffersFromReport,
}

/// Nothing differs, and one of the two does not know the tokens.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailCannotCompare {
    #[schema(max_items = 7)]
    pub checked_fields: Vec<SessionDetailComparableField>,
    #[schema(inline)]
    pub reason: SessionDetailCannotCompareReason,
    #[schema(inline)]
    pub status: SessionDetailCannotCompareStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailCannotCompareReason {
    InsufficientComparableFacts,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailCannotCompareStatus {
    CannotCompare,
}

/// What a report and a history both say of a Session, in the order in which they are compared.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailComparableField {
    Calls,
    Duration,
    ModelAttribution,
    /// Whether something is left out, and whether the tokens are known.
    Coverage,
    Tokens,
    Tools,
    Turns,
}

/// A Session as the history of its harness tells it. It is 2 MiB of JSON at most.
///
/// Every part of it is within `startedAt` and `endedAt`.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetail {
    /// For how long its turns ran, two at the same time counted once. Null when nothing was timed.
    #[schema(required)]
    pub active_duration_ms: Option<Amount>,
    #[schema(max_items = 512)]
    pub children: Vec<SessionDetailChildLink>,
    pub coverage: SessionDetailCoverage,
    pub duration_status: SessionDetailTimingStatus,
    #[schema(schema_with = texts::<256, 256>)]
    pub efforts: Vec<String>,
    pub elapsed_duration_ms: Amount,
    pub ended_at: Instant,
    /// The rest of the elapsed time.
    #[schema(required)]
    pub idle_duration_ms: Option<Amount>,
    #[schema(max_items = 2048)]
    pub interactions: Vec<SessionDetailInteraction>,
    #[schema(schema_with = texts::<256, 256>)]
    pub models: Vec<String>,
    /// When the history was read.
    pub observed_at: Instant,
    #[schema(max_items = 256)]
    pub phases: Vec<SessionDetailPhase>,
    #[schema(max_items = 1024)]
    pub prompts: Vec<SessionDetailPrompt>,
    /// There was more in the prompts than there is here.
    pub prompts_truncated: bool,
    /// As its harness names it.
    #[schema(min_length = 1, max_length = 512)]
    pub source_session_id: String,
    pub started_at: Instant,
    #[schema(max_items = 1024)]
    pub turns: Vec<SessionDetailTurn>,
    pub turns_status: SessionDetailCoverageStatus,
}

/// Another Session that this one started.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailChildLink {
    #[schema(required, min_length = 1, max_length = 256)]
    pub agent_type: Option<String>,
    pub evidence: SessionDetailChildEvidence,
    #[schema(required, min_length = 1, max_length = 256)]
    pub label: Option<String>,
    /// As its harness names it, which is also what a row of the report has.
    #[schema(min_length = 1, max_length = 512)]
    pub source_session_id: String,
    /// The `index` of the turn that started it. Null when that is not recorded.
    #[schema(required)]
    pub spawn_turn_index: Option<Count>,
}

/// What links the two Sessions. A thread edge does not tell the turn, a tool call does.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailChildEvidence {
    ClaudeAgentLink,
    ClaudeAgentMeta,
    CodexThreadEdge,
    OpencodeSessionParent,
}

/// How much of the history the detail holds, for each of its parts.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailCoverage {
    pub child_discovery: SessionDetailCoverageFact,
    pub grouping: SessionDetailCoverageFact,
    pub interaction_attribution: SessionDetailCoverageFact,
    pub prompt_bodies: SessionDetailCoverageFact,
    pub recorded_timing: SessionDetailCoverageFact,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailCoverageFact {
    /// How much is missing. Null when nobody knows.
    #[schema(required)]
    pub omitted_count: Option<Count>,
    /// Why. Empty when the part is complete.
    #[schema(max_items = 16)]
    pub reasons: Vec<SessionDetailCoverageReason>,
    pub status: SessionDetailCoverageState,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionDetailCoverageReason {
    AncestryBudget,
    AncestryConflict,
    AncestryCycle,
    ChildBudget,
    ChildMetadataUnreadable,
    ChildResultMissing,
    HarnessNoChildEvidence,
    HarnessNoSpawnEvidence,
    InteractionBudget,
    PromptBodyBudget,
    PromptBudget,
    RecordBudget,
    RecordMalformed,
    RecordOversized,
    ThreadMetadataUnreadable,
    TimingNotRecorded,
    TimingRejected,
    TurnBudget,
    UnattributedActivity,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailCoverageState {
    Complete,
    Partial,
    Unavailable,
}

/// How many of the turns were timed: all, some or none.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailTimingStatus {
    Recorded,
    Partial,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailCoverageStatus {
    Partial,
    Recorded,
}

/// A call that starts a sub-agent, or that writes to one.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailInteraction {
    pub at: Instant,
    /// One of the `children`. Null when the result of the call did not name it.
    #[schema(required, min_length = 1, max_length = 512)]
    pub child_source_session_id: Option<String>,
    pub kind: SessionDetailInteractionKind,
    #[schema(required, min_length = 1, max_length = 256)]
    pub label: Option<String>,
    #[schema(min_length = 1, max_length = 512)]
    pub tool_use_id: String,
    /// The `index` of its turn. Null when the call belongs to none that is known.
    #[schema(required)]
    pub turn_index: Option<Count>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailInteractionKind {
    Message,
    Spawn,
}

/// The work of one model with one effort, from its first call to its last.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailPhase {
    /// In US dollars. Null when a price is not known.
    #[schema(required)]
    pub cost: Option<Amount>,
    pub cost_kind: SessionDetailCostKind,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    pub effort_kind: SessionDetailEffortKind,
    pub end_at: Instant,
    #[schema(min_length = 1, max_length = 256)]
    pub model: String,
    pub start_at: Instant,
    pub tokens: SessionDetailTokenCounts,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailCostKind {
    /// At the prices of the API.
    Approximate,
    /// By the harness.
    Reported,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailEffortKind {
    /// Nobody chose one.
    Default,
    Recorded,
    /// The harness does not say.
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailTokenCounts {
    pub cache_read: Count,
    pub cache_write: Count,
    pub input: Count,
    pub output: Count,
    /// The sum of the others.
    pub total: Count,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailPrompt {
    #[schema(min_length = 1, max_length = 512)]
    pub id: String,
    /// Empty when the text is left out, and then `truncated` is true.
    #[schema(max_length = 32768)]
    pub text: String,
    pub timestamp: Instant,
    pub truncated: bool,
}

/// What followed one or more prompts, up to the next one.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailTurn {
    /// Null when the harness does not record them.
    #[schema(required)]
    pub calls: Option<Count>,
    /// In US dollars. Null when a price is not known.
    #[schema(required)]
    pub cost: Option<Amount>,
    pub cost_kind: SessionDetailCostKind,
    /// Of its `intervals`, two at the same time counted once. Null when it was not timed.
    #[schema(required)]
    pub duration_ms: Option<Amount>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    pub effort_kind: SessionDetailEffortKind,
    pub end_at: Instant,
    /// Names the turn in this detail.
    pub index: Count,
    /// When it ran, as the harness recorded it.
    #[schema(max_items = 2048)]
    pub intervals: Vec<SessionDetailInterval>,
    #[schema(min_length = 1, max_length = 256)]
    pub model: String,
    /// The prompts that opened it. Empty for work that follows no known prompt.
    #[schema(schema_with = texts::<1024, 256>)]
    pub prompt_ids: Vec<String>,
    pub start_at: Instant,
    #[schema(inline)]
    pub timing_status: SessionDetailTurnTimingStatus,
    pub tokens: SessionDetailTokenCounts,
    pub tools: Count,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionDetailTurnTimingStatus {
    Recorded,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDetailInterval {
    pub end_at: Instant,
    pub start_at: Instant,
}
