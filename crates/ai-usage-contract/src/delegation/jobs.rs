//! The delegations, each with what was asked, what was frozen, what ran and what somebody said of it.

use ai_usage_domain::{delegation, review};
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::{ExecutorHarness, READ_FAMILIES, RouteContext};
use crate::choice::choice;
use crate::number::Count;
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request, not_null};
use crate::text::Instant;
use crate::word::Word;
use crate::work_routing::forms::{
    AbsolutePath, GitObjectId, GitRevision, Positive, Sha256Digest, Uuid, described_limit, optional_limit, texts,
};

type AbstentionReason = Word<delegation::AbstentionReason>;
type EvaluationAuthor = Word<review::EvaluationAuthor>;
type EvaluationKind = Word<review::EvaluationKind>;
type FileCoverage = Word<delegation::FileCoverage>;
type FrozenBase = Word<delegation::FrozenBase>;
type JobRefusal = Word<review::JobRefusal>;
type JobResultKind = Word<review::JobResultKind>;
type JobState = Word<review::JobState>;
type ReleaseEvidence = Word<review::ReleaseEvidence>;
type RouteBlocker = Word<delegation::RouteBlocker>;
type Severity = Word<delegation::Severity>;

const MAX_LIMIT: u32 = 50;

/// The last delegations.
#[derive(Clone, Copy, Debug)]
pub struct Jobs;

impl Operation for Jobs {
    const ID: &'static str = "delegation.jobs";
    const SUMMARY: &'static str = "The last delegations, or those that still run, each with what became of it.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = READ_FAMILIES;

    type Request = JobQuery;
    type Answer = DelegationJobs;
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobQuery {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = limit)]
    pub limit: Option<u32>,
    /// Whether only those that still run are asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub live_only: Option<bool>,
}

fn limit() -> ObjectBuilder {
    described_limit(MAX_LIMIT, "How many delegations to give. 20 when it is left out.")
}

impl Request for JobQuery {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["limit", "liveOnly"]);
        let limit = reader.optional_member(&mut members, "limit", |reader, value| {
            optional_limit(reader, &value, MAX_LIMIT)
        });
        let live_only = reader.optional_member(&mut members, "liveOnly", |reader, value| {
            value.as_bool().or_else(|| reader.refuse("boolean | undefined"))
        });
        let query = || {
            Some(Self {
                limit: limit?,
                live_only: live_only?,
            })
        };
        reader.finish(query())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DelegationJobs {
    /// The last one first. All of them have at most 512 KiB of JSON.
    #[schema(max_items = 50)]
    pub jobs: Vec<DelegationJob>,
    /// The older ones that were left out for their length.
    pub omitted: Count,
    /// Rows that cannot be read, of delegations and of what was said of them.
    pub skipped: Count,
}

/// A delegation. It has at most 64 KiB of JSON, and `truncation` counts what was cut for that.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DelegationJob {
    #[schema(inline)]
    pub attempt_number: Positive,
    #[schema(required)]
    pub cancel_requested_at: Option<Instant>,
    #[schema(required)]
    pub ended_at: Option<Instant>,
    pub evaluations: JobEvaluations,
    /// How much of the change the client was given.
    #[schema(required)]
    pub executed_scope: Option<ExecutedScope>,
    /// Why it failed. A refusal is under `refusal`.
    #[schema(required, max_length = 2000)]
    pub failure: Option<String>,
    /// The commits that were fixed when it was admitted. Null when it ended before.
    #[schema(required)]
    pub frozen_scope: Option<FrozenScope>,
    #[schema(required)]
    pub guarantee: Option<JobGuarantee>,
    /// How long nothing was heard of one that runs.
    #[schema(required)]
    pub heartbeat_age_seconds: Option<Count>,
    pub job_id: Uuid,
    /// Whether it still runs.
    pub live: bool,
    #[schema(min_length = 1, max_length = 256)]
    pub machine_id: String,
    /// The session that the client opened for it.
    #[schema(required, min_length = 1, max_length = 512)]
    pub native_session_id: Option<String>,
    /// The row that the report has for that session. Null until it was collected.
    #[schema(required, min_length = 1, max_length = 512)]
    pub native_session_row_id: Option<String>,
    /// What to know before the rest is believed.
    #[schema(schema_with = texts::<8, 512>)]
    pub notes: Vec<String>,
    /// What the choice of the account rests on.
    #[schema(required)]
    pub qualification: Option<JobQualification>,
    #[schema(required)]
    pub refusal: Option<RefusedJob>,
    pub request: JobRequest,
    pub requested_at: Instant,
    pub reservation: JobReservation,
    #[schema(required)]
    pub result: Option<JobResult>,
    /// The delegation that it repeats.
    #[schema(required, min_length = 1, max_length = 512)]
    pub retry_of: Option<String>,
    #[schema(required)]
    pub route: Option<JobRoute>,
    #[schema(required)]
    pub selection: Option<JobSelection>,
    #[schema(required)]
    pub started_at: Option<Instant>,
    pub state: JobState,
    pub status: JobStatus,
    pub truncation: JobTruncation,
    pub updated_at: Instant,
    /// Null when the client told no tokens.
    #[schema(required)]
    pub usage: Option<JobUsage>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobEvaluations {
    /// The last acceptance of a person. That of a model is only in the list.
    #[schema(required)]
    pub acceptance: Option<JobEvaluation>,
    #[schema(max_items = 20)]
    pub acceptances: Vec<JobEvaluation>,
    #[schema(max_items = 20)]
    pub automated_checks: Vec<JobEvaluation>,
    #[schema(max_items = 20)]
    pub verifications: Vec<JobEvaluation>,
}

/// What somebody said of the result.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobEvaluation {
    pub author: EvaluationAuthor,
    #[schema(required, min_length = 1, max_length = 256)]
    pub author_label: Option<String>,
    #[schema(schema_with = texts::<12, 300>)]
    pub checks: Vec<String>,
    #[schema(min_length = 1, max_length = 512)]
    pub evaluation_id: String,
    pub kind: EvaluationKind,
    #[schema(required, max_length = 2000)]
    pub note: Option<String>,
    pub recorded_at: Instant,
    pub verdict: EvaluationVerdict,
}

/// The first three are of an acceptance, the others of a verification.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum EvaluationVerdict {
    Accepted,
    Rejected,
    /// Somebody does the work another way.
    TakenOver,
    Confirmed,
    Inconclusive,
    PartiallyConfirmed,
    Refuted,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutedScope {
    pub file_count: Count,
    /// The first ones.
    #[schema(max_items = 256)]
    pub files: Vec<ExecutedFile>,
    pub included_bytes: Count,
    pub patch_bytes: Count,
    pub patch_sha256: Sha256Digest,
    pub truncated: bool,
    pub working_tree_dirty: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ExecutedFile {
    /// How much of its change was given.
    pub coverage: FileCoverage,
    #[schema(min_length = 1, max_length = 1024)]
    pub path: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenScope {
    pub base: FrozenBase,
    /// Null for the base of one commit.
    #[schema(required)]
    pub base_ref: Option<GitRevision>,
    pub base_sha: GitObjectId,
    pub commit_count: Count,
    pub head_ref: GitRevision,
    pub head_sha: GitObjectId,
    pub kind: FrozenScopeKind,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum FrozenScopeKind {
    Commit,
    Range,
}

/// What the client was started with, which "it only reads" rests on.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobGuarantee {
    #[schema(min_length = 1, max_length = 256)]
    pub cli_version: String,
    #[schema(schema_with = texts::<32, 300>)]
    pub controls: Vec<String>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    pub harness: ExecutorHarness,
    /// What the controls do not prevent.
    #[schema(schema_with = texts::<32, 300>)]
    pub limits: Vec<String>,
    /// Null for the one that the client takes by itself.
    #[schema(required, min_length = 1, max_length = 256)]
    pub model: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobQualification {
    pub admissible_routes: Count,
    #[schema(required, min_length = 1, max_length = 64)]
    pub catalog_revision: Option<String>,
    #[schema(max_items = 12)]
    pub excluded_routes: Vec<ExcludedRoute>,
    /// The other ones.
    pub omitted_excluded_routes: Count,
    #[schema(required, min_length = 1, max_length = 64)]
    pub policy_revision: Option<String>,
    #[schema(min_length = 1, max_length = 512)]
    pub qualification_id: String,
    #[schema(required)]
    pub qualified_at: Option<Instant>,
}

/// An account that could not take the work, and why.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExcludedRoute {
    #[schema(max_items = 18)]
    pub blockers: Vec<RouteBlocker>,
    #[schema(min_length = 1, max_length = 512)]
    pub route_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RefusedJob {
    #[schema(min_length = 1, max_length = 2000)]
    pub message: String,
    pub reason: JobRefusal,
}

/// What was asked for, in the words of who asked.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobRequest {
    #[schema(min_length = 1, max_length = 256)]
    pub action: String,
    pub checkout_path: AbsolutePath,
    #[schema(schema_with = texts::<12, 500>)]
    pub constraints: Vec<String>,
    #[schema(schema_with = texts::<12, 500>)]
    pub criteria: Vec<String>,
    #[schema(min_length = 1, max_length = 2000)]
    pub objective: String,
    pub scope: RequestedScope,
    /// A word that this version does not know is kept.
    #[schema(min_length = 1, max_length = 256)]
    pub task_category: String,
}

choice!(
    /// The change that was asked about, before its commits were fixed.
    #[derive(Deserialize)]
    RequestedScope by "kind" {
        "commit" => Commit(RequestedCommit),
        "range" => Range(RequestedRange),
    }
);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RequestedCommit {
    pub commit: GitRevision,
    #[schema(inline)]
    pub kind: RequestedCommitKind,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RequestedCommitKind {
    Commit,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RequestedRange {
    pub base: GitRevision,
    pub head: GitRevision,
    #[schema(inline)]
    pub kind: RequestedRangeKind,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RequestedRangeKind {
    Range,
}

/// Whether others have to wait for its checkout and its account.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobReservation {
    /// What showed that a lost one is over. Its age never does.
    #[schema(required)]
    pub evidence: Option<ReleaseEvidence>,
    pub held: bool,
    #[schema(required)]
    pub released_at: Option<Instant>,
}

/// What the client answered, in its own words.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct JobResult {
    #[schema(schema_with = texts::<20, 300>)]
    pub checks: Vec<String>,
    #[schema(required)]
    pub coverage: Option<JobCoverage>,
    /// The start of an answer that is not in the form that was asked for.
    #[schema(required, min_length = 1, max_length = 4000)]
    pub excerpt: Option<String>,
    #[schema(max_items = 50)]
    pub findings: Vec<JobFinding>,
    pub kind: JobResultKind,
    #[schema(schema_with = texts::<20, 300>)]
    pub limits: Vec<String>,
    #[schema(required, min_length = 1, max_length = 4000)]
    pub summary: Option<String>,
}

/// What it says it read.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobCoverage {
    #[schema(schema_with = texts::<50, 512>)]
    pub not_reviewed: Vec<String>,
    #[schema(min_length = 1, max_length = 2000)]
    pub reviewed: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct JobFinding {
    #[schema(min_length = 1, max_length = 2000)]
    pub detail: String,
    #[schema(max_items = 8)]
    pub evidence: Vec<FindingEvidence>,
    pub severity: Severity,
    #[schema(min_length = 1, max_length = 200)]
    pub title: String,
}

/// A place that a finding names.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FindingEvidence {
    #[schema(required, inline)]
    pub line: Option<Positive>,
    #[schema(min_length = 1, max_length = 512)]
    pub path: String,
}

/// The account and the model that took the work.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobRoute {
    #[schema(required, min_length = 1, max_length = 256)]
    pub account_scope: Option<String>,
    #[schema(required)]
    pub context: Option<RouteContext>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    #[schema(required)]
    pub harness: Option<ExecutorHarness>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub harness_version: Option<String>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub model_requested: Option<String>,
    /// `unknown` when the client did not say which model ran.
    #[schema(min_length = 1, max_length = 256)]
    pub model_resolved: String,
    #[schema(required, min_length = 1, max_length = 512)]
    pub pool_id: Option<String>,
    #[schema(min_length = 1, max_length = 512)]
    pub route_id: String,
}

choice!(
    /// What the one who chose the account said: a choice, or none.
    #[derive(Deserialize)]
    JobSelection by "kind" {
        "choice" => Choice(RouteChoice),
        "abstain" => Abstain(RouteAbstention),
    }
);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteChoice {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub confidence: Option<Confidence>,
    #[schema(inline)]
    pub kind: RouteChoiceKind,
    pub qualification_id: Uuid,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = texts::<4, 300>)]
    pub rationale: Option<Vec<String>>,
    #[schema(min_length = 1, max_length = 512)]
    pub route_id: String,
    #[schema(min_length = 1, max_length = 128)]
    pub selector_version: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RouteChoiceKind {
    Choice,
}

/// From 0 to 1, as the one who chose says it. Nothing measured it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Confidence(f64);

impl<'de> Deserialize<'de> for Confidence {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let share = f64::deserialize(deserializer)?;
        if (0.0..=1.0).contains(&share) {
            return Ok(Self(share));
        }
        Err(D::Error::custom("out of its bounds"))
    }
}

impl PartialSchema for Confidence {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Number)
            .minimum(Some(0))
            .maximum(Some(1))
            .into()
    }
}

impl ToSchema for Confidence {}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteAbstention {
    #[schema(inline)]
    pub kind: RouteAbstentionKind,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 2000)]
    pub note: Option<String>,
    pub qualification_id: Uuid,
    pub reason: AbstentionReason,
    #[schema(min_length = 1, max_length = 128)]
    pub selector_version: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RouteAbstentionKind {
    Abstain,
}

/// Three things that do not follow from each other: what ran, what a verification found, and what a person said.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct JobStatus {
    pub accepted: JobAcceptance,
    pub executed: JobExecution,
    pub verified: JobVerification,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum JobAcceptance {
    Accepted,
    Pending,
    Rejected,
    TakenOver,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum JobExecution {
    Cancelled,
    Failed,
    NotRun,
    Running,
    Succeeded,
    /// It was lost.
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum JobVerification {
    Confirmed,
    Inconclusive,
    NotVerified,
    PartiallyConfirmed,
    Refuted,
}

/// How much of each part was cut: entries of the lists, and characters of the texts. The store keeps everything.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobTruncation {
    pub automated_checks: Count,
    pub characters: Count,
    pub constraints: Count,
    pub criteria: Count,
    pub evaluation_checks: Count,
    pub evaluations: Count,
    pub evidence: Count,
    pub findings: Count,
    pub guarantee_controls: Count,
    pub guarantee_limits: Count,
    pub not_reviewed: Count,
    pub rationale: Count,
    pub result_checks: Count,
    pub result_limits: Count,
    pub scope_files: Count,
}

/// Tokens, as the client told them. A null is a number that it did not tell.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobUsage {
    #[schema(required)]
    pub cached_input_tokens: Option<Count>,
    #[schema(required)]
    pub input_tokens: Option<Count>,
    #[schema(required)]
    pub output_tokens: Option<Count>,
    pub source: JobUsageSource,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum JobUsageSource {
    HarnessReported,
}
