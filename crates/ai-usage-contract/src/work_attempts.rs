//! The reviews that somebody asked a client for, as the engine recorded them.
//!
//! A review is told by what it was given, what it was allowed to do and how it ended. What identifies a request to start
//! one, the declaration behind it as a whole, and the process that ran it have no member here. The only way to what the
//! client wrote is the identity of its own session. Lengths are counted in UTF-16 units.

mod commands;

use ai_usage_domain::json_input::is_out_of_range;
use ai_usage_domain::{delegation, executor, review};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;
use utoipa::openapi::schema::ObjectBuilder;

pub use self::commands::*;
use crate::choice::Is;
use crate::number::Count;
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request, not_null};
use crate::text::Instant;
use crate::word::Word;
use crate::work_routing::forms::{
    AccountFingerprint, GitObjectId, Sha256Digest, Signed, described_limit, optional_limit, texts,
};

// `ToSchema` reads the types of members as they are written, and takes an alias for a type with a name.
type AttemptResultKind = Word<review::AttemptResultKind>;
type AttemptState = Word<review::AttemptState>;
type ExecutorHarness = Word<executor::ExecutorHarness>;
type FileCoverage = Word<delegation::FileCoverage>;
type FrozenBase = Word<delegation::FrozenBase>;

const MAX_LIMIT: u32 = 50;
const MAX_HARNESS_UNITS: usize = 256;
const MAX_IDENTITY_UNITS: usize = 512;

/// The last reviews, of every Session or of one.
#[derive(Clone, Copy, Debug)]
pub struct List;

impl Operation for List {
    const ID: &'static str = "workAttempts.list";
    const SUMMARY: &'static str =
        "The last reviews that somebody asked for, of every Session or of one, and where the next one would run.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::ForbiddenDemo, 500),
        (Family::IncompatibleStore, 500),
        (Family::Unavailable, 500),
    ];

    type Request = AttemptQuery;
    type Answer = AttemptList;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AttemptQuery {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = limit)]
    pub limit: Option<u32>,
    /// The Session that was reviewed. All of them when it is left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub target: Option<ReviewedSession>,
}

fn limit() -> ObjectBuilder {
    described_limit(MAX_LIMIT, "How many reviews to give. 20 when it is left out.")
}

/// A Session, as its client names it.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewedSession {
    #[schema(min_length = 1, max_length = 256)]
    pub harness: String,
    #[schema(min_length = 1, max_length = 512)]
    pub source_session_id: String,
}

impl Request for AttemptQuery {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["limit", "target"]);
        let limit = reader.optional_member(&mut members, "limit", |reader, value| {
            optional_limit(reader, &value, MAX_LIMIT)
        });
        let target = reader.optional_member(&mut members, "target", ReviewedSession::read);
        let query = || {
            Some(Self {
                limit: limit?,
                target: target?,
            })
        };
        reader.finish(query())
    }
}

impl ReviewedSession {
    fn read(reader: &mut Reader, value: Value) -> Option<Self> {
        if !value.is_object() || is_out_of_range(&value) {
            return reader.refuse("object | undefined");
        }
        let mut members = reader.object(value, &["harness", "sourceSessionId"])?;
        let harness = reader.member(&mut members, "harness", |reader, value| {
            reader.bounded_text(value, 1, MAX_HARNESS_UNITS)
        });
        let source_session_id = reader.member(&mut members, "sourceSessionId", |reader, value| {
            reader.bounded_text(value, 1, MAX_IDENTITY_UNITS)
        });
        Some(Self {
            harness: harness?,
            source_session_id: source_session_id?,
        })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttemptList {
    /// The last one first.
    #[schema(max_items = 50)]
    pub attempts: Vec<ReviewAttempt>,
    pub generated_at: Instant,
    /// Those that cannot be read.
    pub skipped: Count,
    /// Where the Session that was asked for worked. Null when none was, and before the engine of this machine ran.
    #[schema(required)]
    pub target: Option<ReviewCheckout>,
    /// Whether there are more.
    pub truncated: bool,
    /// Those of the ones that cannot be read whose reservation the operator can end. They are among `skipped`.
    #[schema(max_items = 50)]
    pub unreadable: Vec<UnreadableAttempt>,
}

/// Where a review of a Session would run, as far as this machine knows. The engine decides it again.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewCheckout {
    /// Whether the settings let this checkout be reviewed.
    pub admitted: bool,
    #[schema(required)]
    pub checkout_origin: Option<CheckoutOrigin>,
    /// Null when nothing says where the Session worked.
    #[schema(required, min_length = 1, max_length = 4096)]
    pub checkout_path: Option<String>,
    #[schema(min_length = 1, max_length = 256)]
    pub harness: String,
    #[schema(min_length = 1, max_length = 512)]
    pub source_session_id: String,
}

/// What says where a Session worked.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum CheckoutOrigin {
    /// The worktree that Claude Desktop made for it.
    DesktopWorktree,
    /// The directory that Claude Desktop started it in.
    DesktopCwd,
    /// The directory that the report has for it.
    ServedSession,
}

/// A review whose row cannot be read, with the little that is needed to end its reservation.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnreadableAttempt {
    #[schema(min_length = 1, max_length = 512)]
    pub attempt_id: String,
    #[schema(required)]
    pub ended_at: Option<Instant>,
    pub reservation_held: bool,
    pub state: AttemptState,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewAttempt {
    pub acceptance: AttemptAcceptance,
    #[schema(min_length = 1, max_length = 512)]
    pub attempt_id: String,
    /// The route that was taken.
    #[schema(min_length = 1, max_length = 512)]
    pub candidate_id: String,
    /// Null for one that was refused.
    #[schema(required)]
    pub declared: Option<AttemptAccount>,
    #[schema(required)]
    pub duration_ms: Option<Count>,
    #[schema(required)]
    pub ended_at: Option<Instant>,
    pub executor_harness: ExecutorHarness,
    #[schema(required, inline)]
    pub exit_code: Option<Signed>,
    #[schema(required, min_length = 1, max_length = 512)]
    pub failure_reason: Option<String>,
    /// Null before the client was started, and for one that was refused.
    #[schema(required)]
    pub guarantee: Option<AttemptGuarantee>,
    #[schema(min_length = 1, max_length = 256)]
    pub machine_id: String,
    /// The session that the client opened for it.
    #[schema(required, min_length = 1, max_length = 512)]
    pub native_session_id: Option<String>,
    /// The row that the report has for that session. Null until it was collected.
    #[schema(required, min_length = 1, max_length = 512)]
    pub native_session_row_id: Option<String>,
    /// The turn in that session, for a client that has several in one.
    #[schema(required, min_length = 1, max_length = 512)]
    pub native_turn_id: Option<String>,
    #[schema(required)]
    pub num_turns: Option<Count>,
    pub requested_at: Instant,
    pub reservation: AttemptReservation,
    /// The start of what the client answered.
    #[schema(required, min_length = 1, max_length = 4000)]
    pub result_excerpt: Option<String>,
    #[schema(required)]
    pub result_kind: Option<AttemptResultKind>,
    /// The commit that was given. Null when it ended before.
    #[schema(required)]
    pub scope: Option<AttemptScope>,
    #[schema(required)]
    pub started_at: Option<Instant>,
    pub state: AttemptState,
    #[schema(required)]
    pub stop_confirmed_at: Option<Instant>,
    #[schema(required)]
    pub stop_requested_at: Option<Instant>,
    pub target: AttemptTarget,
    pub updated_at: Instant,
    /// The commands that the review ran to verify something. A review that only reads runs none.
    #[schema(schema_with = texts::<32, 512>)]
    pub validations: Vec<String>,
}

/// What a person said of the review. Nobody can say it yet.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AttemptAcceptance {
    Accepted,
    Pending,
    Rejected,
}

/// What was declared of the account that reviewed.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttemptAccount {
    #[schema(min_length = 1, max_length = 256)]
    pub account_scope: String,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    /// The model of the route that was taken. Null for the one that the client takes by itself.
    #[schema(required, min_length = 1, max_length = 256)]
    pub model: Option<String>,
}

/// What the client was started with, which "it only reads" rests on.
///
/// Each client has members of its own, and leaves out those of the other. Claude Code has `managedSettings`, `safeMode`,
/// `settingSources` and `tools`. Codex has the others, the first of which is `kind`.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttemptGuarantee {
    #[schema(min_length = 1, max_length = 256)]
    pub cli_version: String,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    /// The model that was asked for. Null for the one that the client takes by itself.
    #[schema(required, min_length = 1, max_length = 256)]
    pub model: Option<String>,

    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub managed_settings: Option<ManagedSettings>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub safe_mode: Option<bool>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 3)]
    pub setting_sources: Option<Vec<SettingSource>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_items = 1, max_items = 3)]
    pub tools: Option<Vec<ReviewTool>>,

    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub kind: Option<AttemptGuaranteeKind>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub account_fingerprint: Option<AccountFingerprint>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub approval_policy: Option<ApprovalPolicy>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub external_tools: Option<ExternalTools>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub managed_policy: Option<ManagedPolicy>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(inline, nullable = false)]
    pub network_access: Option<Is<false>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub sandbox: Option<Sandbox>,
}

/// Whether an administrator set something for Claude Code on this machine.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ManagedSettings {
    Absent,
    Present,
}

/// Settings that Claude Code loaded.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SettingSource {
    Local,
    Project,
    User,
}

/// A tool that Claude Code had.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub enum ReviewTool {
    Glob,
    Grep,
    Read,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AttemptGuaranteeKind {
    CodexAppServer,
}

/// When Codex asks before it acts.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ApprovalPolicy {
    Never,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ExternalTools {
    Disabled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ManagedPolicy {
    Inherited,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum Sandbox {
    ReadOnly,
}

/// Whether another review of the same Session has to wait for this one.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttemptReservation {
    pub held: bool,
    /// What showed that a lost review is over. Its age never does.
    #[schema(required)]
    pub release_evidence: Option<AttemptRelease>,
    #[schema(required)]
    pub released_at: Option<Instant>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AttemptRelease {
    OperatorDeclaredEnded,
    OutcomeRecordedLate,
    ProcessAbsent,
    /// It ended before reservations were kept.
    RecordedBeforeReservations,
}

/// The change that was given, and how much of it.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttemptScope {
    pub base: FrozenBase,
    pub base_sha: GitObjectId,
    pub file_count: Count,
    /// The first ones.
    #[schema(max_items = 64)]
    pub files: Vec<AttemptFile>,
    pub head_sha: GitObjectId,
    pub included_bytes: Count,
    pub included_lines: Count,
    pub kind: ScopeKind,
    pub parent_count: Count,
    pub patch_bytes: Count,
    pub patch_lines: Count,
    pub patch_sha256: Sha256Digest,
    /// The directory of the checkout in the repository. Empty for the root.
    #[schema(max_length = 4096)]
    pub repository_prefix: String,
    #[schema(required, min_length = 1, max_length = 256)]
    pub subject: Option<String>,
    pub truncated: bool,
    pub working_tree_dirty: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ScopeKind {
    Commit,
    Range,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttemptFile {
    pub additions: Count,
    /// How much of its change was given.
    pub coverage: FileCoverage,
    pub deletions: Count,
    #[schema(min_length = 1, max_length = 1024)]
    pub path: String,
    #[schema(required, min_length = 1, max_length = 1024)]
    pub previous_path: Option<String>,
    pub status: FileStatus,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum FileStatus {
    Added,
    Copied,
    Deleted,
    Modified,
    Renamed,
}

/// The Session that was reviewed, as it was known when the review was asked for.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttemptTarget {
    #[schema(required)]
    pub checkout_origin: Option<CheckoutOrigin>,
    #[schema(required, min_length = 1, max_length = 4096)]
    pub checkout_path: Option<String>,
    #[schema(required, min_length = 1, max_length = 512)]
    pub desktop_session_id: Option<String>,
    #[schema(min_length = 1, max_length = 256)]
    pub harness: String,
    #[schema(required, min_length = 1, max_length = 256)]
    pub project_label: Option<String>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub session_title: Option<String>,
    #[schema(min_length = 1, max_length = 512)]
    pub source_session_id: String,
}
