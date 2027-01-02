//! What waits for somebody: each piece of work with what its sources tell of it, and what they mean together.
//!
//! A piece of work is a session of a client, with the ones that it started. Every fact names its source and when it was
//! seen, and every interpretation names the facts it rests on. Lengths are counted in UTF-16 units.

mod facts;

use ai_usage_domain::json_input::is_out_of_range;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;
use utoipa::openapi::schema::{Array, ArrayBuilder, ObjectBuilder, Type};

pub use self::facts::*;
use crate::choice::choice;
use crate::number::Count;
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::text::Instant;
use crate::work_routing::forms::{MAX_PATH, Positive, described_limit, optional_limit, texts};

const MAX_CHECKOUTS: usize = 10;
const MAX_DAYS: u32 = 3650;
const MAX_IDENTITY_UNITS: usize = 512;
const MAX_ROOTS: u32 = 200;

/// The pieces of work, those that wait for somebody first.
#[derive(Clone, Copy, Debug)]
pub struct Attention;

impl Operation for Attention {
    const ID: &'static str = "work.attention";
    const SUMMARY: &'static str =
        "The pieces of work that are open or were lately, those that wait for somebody first, each with what says so.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::ForbiddenDemo, 500),
        (Family::IncompatibleStore, 500),
        (Family::Unavailable, 500),
    ];

    type Request = AttentionQuery;
    type Answer = WorkAttention;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttentionQuery {
    /// The work of some checkouts, or of one project. All of it when this is left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub scope: Option<AttentionScope>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = since_days)]
    pub since_days: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = limit)]
    pub limit: Option<u32>,
    /// The work of one machine. That of all when it is null or left out.
    #[schema(min_length = 1, max_length = 512)]
    pub machine_id: Option<String>,
}

fn since_days() -> ObjectBuilder {
    let description = "How many days what waits for nobody is shown. 30 when it is left out.";
    described_limit(MAX_DAYS, description)
}

fn limit() -> ObjectBuilder {
    described_limit(MAX_ROOTS, "How many pieces of work to give. 100 when it is left out.")
}

choice!(
    /// Which work is asked for.
    AttentionScope by "kind" {
        "checkouts" => Checkouts(CheckoutScope),
        "project-label" => ProjectLabel(ProjectScope),
    }
);

/// The work in these directories.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckoutScope {
    #[schema(schema_with = checkout_paths)]
    pub checkout_paths: Vec<String>,
    #[schema(inline)]
    pub kind: CheckoutScopeKind,
}

fn checkout_paths() -> Array {
    let path = ObjectBuilder::new()
        .schema_type(Type::String)
        .min_length(Some(1))
        .max_length(Some(MAX_PATH))
        .pattern(Some("^/"));
    ArrayBuilder::new()
        .items(path)
        .min_items(Some(1))
        .max_items(Some(MAX_CHECKOUTS))
        .build()
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum CheckoutScopeKind {
    Checkouts,
}

/// The work of the projects that have exactly this name.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectScope {
    #[schema(inline)]
    pub kind: ProjectScopeKind,
    #[schema(min_length = 1, max_length = 4096, pattern = r"^(?!\.\.?$)[^/]+$")]
    pub project_label: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectScopeKind {
    ProjectLabel,
}

impl Request for AttentionQuery {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["limit", "machineId", "scope", "sinceDays"]);
        let scope = reader.optional_member(&mut members, "scope", AttentionScope::read);
        let since_days = reader.optional_member(&mut members, "sinceDays", |reader, value| {
            optional_limit(reader, &value, MAX_DAYS)
        });
        let limit = reader.optional_member(&mut members, "limit", |reader, value| {
            optional_limit(reader, &value, MAX_ROOTS)
        });
        let machine_id = reader.optional_member(&mut members, "machineId", |reader, value| match value {
            Value::Null => Some(None),
            Value::String(_) => reader.bounded_text(value, 1, MAX_IDENTITY_UNITS).map(Some),
            Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_) => {
                reader.refuse("string | null | undefined")
            }
        });
        let query = || {
            Some(Self {
                scope: scope?,
                since_days: since_days?,
                limit: limit?,
                machine_id: machine_id?.flatten(),
            })
        };
        reader.finish(query())
    }
}

impl AttentionScope {
    fn read(reader: &mut Reader, value: Value) -> Option<Self> {
        let is_number = is_out_of_range(&value);
        let Value::Object(mut members) = value else {
            return reader.refuse("object");
        };
        if is_number {
            return reader.refuse("object");
        }
        match members.get("kind").and_then(Value::as_str) {
            Some("checkouts") => {
                reader.known(&members, &["checkoutPaths", "kind"]);
                let paths = reader.member(&mut members, "checkoutPaths", checkouts);
                Some(Self::Checkouts(CheckoutScope {
                    checkout_paths: paths?,
                    kind: CheckoutScopeKind::Checkouts,
                }))
            }
            Some("project-label") => {
                reader.known(&members, &["kind", "projectLabel"]);
                let label = reader.member(&mut members, "projectLabel", project_label);
                Some(Self::ProjectLabel(ProjectScope {
                    kind: ProjectScopeKind::ProjectLabel,
                    project_label: label?,
                }))
            }
            Some(_) | None => {
                let kinds = r#""checkouts" | "project-label""#;
                reader.member(&mut members, "kind", |reader, _| reader.refuse(kinds))
            }
        }
    }
}

fn checkouts(reader: &mut Reader, value: Value) -> Option<Vec<String>> {
    let paths = reader.entries(value, |reader, value| {
        let is_absolute = |path: &str| path.starts_with('/');
        text_that(reader, value, is_absolute, "An absolute checkout path is required.")
    })?;
    if paths.is_empty() {
        return reader.refuse("a value with a length of at least 1");
    }
    reader.is_at_most(MAX_CHECKOUTS, paths.len()).then_some(paths)
}

fn project_label(reader: &mut Reader, value: Value) -> Option<String> {
    let is_name = |label: &str| !label.contains('/') && !matches!(label, "." | "..");
    text_that(reader, value, is_name, "Use an exact project label.")
}

/// A text as long as a path that is also what `is_right` wants. All that is wrong with another one is told.
fn text_that(reader: &mut Reader, value: Value, is_right: impl Fn(&str) -> bool, otherwise: &str) -> Option<String> {
    let has_rule = value.as_str().is_none_or(is_right);
    let text = reader.bounded_text(value, 1, MAX_PATH);
    if !has_rule {
        return reader.reject(otherwise);
    }
    text
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkAttention {
    pub coverage: AttentionCoverage,
    pub generated_at: Instant,
    /// Null when no machine has told anything yet.
    #[schema(required, min_length = 1, max_length = 512)]
    pub machine_id: Option<String>,
    #[schema(max_items = 200)]
    pub roots: Vec<WorkRoot>,
    /// Every piece of work that was read, with those that are left out here.
    pub total_roots: Count,
    /// Whether some that belong here are left out.
    pub truncated: bool,
}

/// What was looked at, and what of it is missing. A source that never ran has no `lastRunAt`.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttentionCoverage {
    pub checkouts: CheckoutCoverage,
    pub codex_sessions: CodexCoverage,
    pub desktop_sessions: DesktopCoverage,
    pub jira: JiraCoverage,
    pub pull_requests: PullRequestCoverage,
    pub sessions: ServedSessionCoverage,
    pub window: AttentionWindow,
}

/// The directories, as Git tells them.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckoutCoverage {
    pub failed: Count,
    #[schema(required)]
    pub last_run_at: Option<Instant>,
    pub observed: Count,
}

/// The campaigns of Codex that were active in the days that are shown, and how many of them were read: the last ones.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodexCoverage {
    pub campaigns_in_window: Count,
    pub campaigns_read: Count,
}

/// What Claude Desktop keeps of its sessions.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopCoverage {
    #[schema(required)]
    pub collected_at: Option<Instant>,
    pub files_parsed: Count,
    pub files_seen: Count,
    /// Rows of the store that cannot be read.
    pub refused_rows: Count,
    pub sessions_read: Count,
    pub sessions_stored: Count,
    pub truncated: bool,
    /// Files of a form that is not known.
    pub unsupported: Count,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraCoverage {
    pub disabled: bool,
    pub failed: Count,
    #[schema(required)]
    pub last_run_at: Option<Instant>,
    pub observed: Count,
    /// Why it was not looked at, when it is disabled.
    #[schema(required, max_length = 512)]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PullRequestCoverage {
    pub disabled: bool,
    pub failed: Count,
    #[schema(required)]
    pub last_run_at: Option<Instant>,
    pub observed: Count,
}

/// How many pieces of work the report has a Session of.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ServedSessionCoverage {
    pub joined: Count,
    /// Null when no report was published. None of them is known then.
    #[schema(required, min_length = 1, max_length = 256)]
    pub revision: Option<String>,
    pub unmatched: Count,
}

/// The days that are shown. What waits for somebody is shown however old it is.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttentionWindow {
    /// How many are left out because they are older.
    pub excluded_roots: Count,
    #[schema(inline)]
    pub since_days: Positive,
}

/// A piece of work.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkRoot {
    pub age: WorkAge,
    pub archived: bool,
    pub attention: AttentionKind,
    pub children: WorkChildren,
    /// What its client last said of it.
    #[schema(required)]
    pub declared: Option<WorkDeclaration>,
    /// Its id in Claude Desktop.
    #[schema(required, min_length = 1, max_length = 512)]
    pub desktop_session_id: Option<String>,
    #[schema(max_items = 64)]
    pub facts: Vec<WorkFact>,
    #[schema(max_items = 16)]
    pub interpretations: Vec<WorkInterpretation>,
    pub key: WorkRootKey,
    pub project: WorkProject,
    /// Whether something that came later may have settled what it asks, and nothing proves it.
    pub reconsidered: bool,
    /// Its Session in the report. Null until it was collected.
    #[schema(required)]
    pub session: Option<WorkSession>,
    #[schema(max_length = 256)]
    pub title: String,
    pub title_source: WorkTitleSource,
}

/// When something of it was last known.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkAge {
    #[schema(required)]
    pub created_at: Option<Instant>,
    #[schema(required)]
    pub declared_at: Option<Instant>,
    #[schema(required)]
    pub last_activity_at: Option<Instant>,
    #[schema(required)]
    pub last_observed_at: Option<Instant>,
}

/// Whose turn it is.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AttentionKind {
    ExternalWait,
    HumanRequest,
    None,
    /// The client tells nothing of it, so it is not known.
    NotObservable,
    OptionalLead,
}

/// The sessions that it started. They are not pieces of work of their own.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkChildren {
    pub blocked: Count,
    pub completed: Count,
    pub count: Count,
    pub review_ready: Count,
    /// Of some of them.
    #[schema(schema_with = child_titles)]
    pub titles: Vec<String>,
}

/// A title may be empty.
fn child_titles() -> Array {
    let title = ObjectBuilder::new().schema_type(Type::String).max_length(Some(256));
    ArrayBuilder::new().items(title).max_items(Some(5)).build()
}

/// What a client said when a turn ended.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkDeclaration {
    pub at: Instant,
    #[schema(max_length = 512)]
    pub detail: String,
    /// What it asks for.
    #[schema(required, max_length = 512)]
    pub needs_action: Option<String>,
    pub status: TurnStatus,
}

/// What some facts mean together.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkInterpretation {
    /// The ids of the facts that it rests on.
    #[schema(schema_with = texts::<64, 512>)]
    pub evidence: Vec<String>,
    pub kind: WorkInterpretationKind,
    #[schema(min_length = 1, max_length = 1024)]
    pub text: String,
    /// What it does not prove.
    #[schema(min_length = 1, max_length = 512)]
    pub uncertainty: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum WorkInterpretationKind {
    CoverageGap,
    DeclaredStatusStale,
    EarlierRequestAnswered,
    EarlierRequestSuperseded,
    ExternalReviewPending,
    JiraReplyArrived,
    JiraReplyElsewhere,
    JiraStatusDiffers,
    LocalChangesUnvalidated,
    ProposalExpired,
    ProposalOpen,
    ProposalResolved,
    ProposalSuperseded,
    PullRequestMerged,
    RequestAnswered,
    RequestArchived,
    RequestContinuedElsewhere,
    RequestDormant,
    RequestHandledElsewhere,
    RequestMessageObserved,
    RequestOpen,
    RequestSatisfiedElsewhere,
    ReviewReady,
}

/// What tells it from the others.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkRootKey {
    pub harness: ShortWorkName,
    pub machine_id: WorkName,
    pub source_session_id: WorkName,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkProject {
    #[schema(required, max_length = 256)]
    pub branch: Option<String>,
    #[schema(required, max_length = 4096)]
    pub checkout_path: Option<String>,
    /// The name of its directory, or of the one that its worktree was made from.
    #[schema(max_length = 4096)]
    pub label: String,
    /// How the report calls the project of its Session. The two differ for a worktree.
    #[schema(required, max_length = 4096)]
    pub served_label: Option<String>,
    #[schema(required, max_length = 256)]
    pub worktree_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkSession {
    #[schema(required, min_length = 1, max_length = 512)]
    pub campaign_key: Option<String>,
    #[schema(min_length = 1, max_length = 512)]
    pub row_id: String,
}

/// Who gave the title.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum WorkTitleSource {
    /// The client, by itself.
    Auto,
    /// The model, by a tool.
    Tool,
    Unknown,
}
