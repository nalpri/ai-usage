//! The tasks of the Work view: what each one is linked to, what is left of it, and whose turn it is.
//!
//! Lengths are counted in UTF-16 units.

mod command;
mod detail;

use ai_usage_domain::vocabulary::Vocabulary as _;
use ai_usage_domain::work_fact as fact;
use ai_usage_domain::work_reading as reading;
use ai_usage_domain::work_thread as thread;
use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::openapi::schema::{Array, ArrayBuilder, ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

pub use self::command::*;
pub use self::detail::*;
use crate::choice::{Is, choice};
use crate::number::{Count, described_whole};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::session::PriceMeasurement;
use crate::text::Instant;
use crate::word::Word;

// `ToSchema` reads the types of members as they are written, and takes an alias for a type with a name.
type TaskAction = Word<reading::TaskAction>;
type TaskBand = Word<reading::TaskBand>;
type CheckoutOutcome = Word<fact::CheckoutOutcome>;
type PullRequestChecks = Word<fact::PullRequestChecks>;
type FollowState = Word<thread::FollowState>;
type TaskHint = Word<reading::TaskHint>;
type TaskIntent = Word<thread::TaskIntent>;
type LinkKind = Word<thread::LinkKind>;
type Mergeable = Word<fact::Mergeable>;
type MilestoneKind = Word<fact::MilestoneKind>;
type TaskOrigin = Word<thread::TaskOrigin>;
type LinkProvenance = Word<thread::LinkProvenance>;
type PullRequestRole = Word<fact::PullRequestRole>;
type PullRequestState = Word<fact::PullRequestState>;
type RemainderSource = Word<reading::RemainderSource>;
type RemoteOutcome = Word<fact::RemoteOutcome>;
type RequestEvidence = Word<reading::RequestEvidence>;
type RequestState = Word<reading::RequestState>;
type TaskSource = Word<reading::TaskSource>;
type TaskSourceState = Word<reading::TaskSourceState>;
type StatusCategory = Word<fact::StatusCategory>;
type PullRequestStep = Word<reading::PullRequestStep>;
type ThreadTab = Word<thread::ThreadTab>;
type CheckoutVia = Word<reading::CheckoutVia>;
type WaitBasis = Word<reading::WaitBasis>;
type WaitKind = Word<thread::WaitKind>;

const MAX_PAGE_SIZE: u32 = 100;
const MAX_CURSOR_UNITS: usize = 4096;
/// How long the name of a project may be, and the text that is looked for.
const MAX_VALUE_UNITS: usize = 200;

/// A list of at most `ITEMS` texts, none of them empty or longer than `UNITS`.
fn texts<const ITEMS: usize, const UNITS: usize>() -> Array {
    let text = ObjectBuilder::new()
        .schema_type(Type::String)
        .min_length(Some(1))
        .max_length(Some(UNITS));
    ArrayBuilder::new().items(text).max_items(Some(ITEMS)).build()
}

/// A page of the tasks.
#[derive(Clone, Copy, Debug)]
pub struct List;

impl Operation for List {
    const ID: &'static str = "workThreads.list";
    const SUMMARY: &'static str = "A page of the tasks, each with what it is linked to and what is left of it.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[(Family::Unavailable, 500)];

    type Request = TaskQuery;
    type Answer = TaskList;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TaskQuery {
    /// The `nextCursor` of the page before, with the same members but for this one. Null for the first page.
    #[schema(required, min_length = 1, max_length = 4096)]
    pub cursor: Option<String>,
    #[schema(schema_with = described_whole::<1, MAX_PAGE_SIZE>)]
    pub limit: u32,
    /// The tasks of this project. Null for those of all.
    #[schema(required, min_length = 1, max_length = 200)]
    pub project: Option<String>,
    /// The tasks whose texts contain this, in any case. Null for all.
    #[schema(required, max_length = 200)]
    pub search: Option<String>,
    pub tab: ThreadTab,
}

impl Request for TaskQuery {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["cursor", "limit", "project", "search", "tab"]);
        let cursor = reader.member(&mut members, "cursor", |reader, value| {
            reader.text_or_null(value, 1, MAX_CURSOR_UNITS)
        });
        let limit = reader.member(&mut members, "limit", |reader, value| {
            reader.whole_within(&value, 1..=MAX_PAGE_SIZE)
        });
        let project = reader.member(&mut members, "project", |reader, value| {
            reader.text_or_null(value, 1, MAX_VALUE_UNITS)
        });
        let search = reader.member(&mut members, "search", |reader, value| {
            reader.text_or_null(value, 0, MAX_VALUE_UNITS)
        });
        let tab = reader.member(&mut members, "tab", |reader, value| {
            let tab = value.as_str().and_then(thread::ThreadTab::parse);
            tab.map(Word).or_else(|| reader.refuse(r#""open" | "done""#))
        });
        let query = || {
            Some(Self {
                cursor: cursor?,
                limit: limit?,
                project: project?,
                search: search?,
                tab: tab?,
            })
        };
        reader.finish(query())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskList {
    /// Open tasks that follow the same issue of Jira, and could be one.
    pub combine_suggestions: CombineSuggestions,
    pub counts: TaskCounts,
    /// The moment for which the tasks are read. What waits, waits until then.
    pub generated_at: Instant,
    pub jira_intake: JiraIntake,
    /// The machine that this store is of.
    #[schema(min_length = 1, max_length = 640)]
    pub machine_id: String,
    /// Null on the last page.
    #[schema(required, min_length = 1, max_length = 4096)]
    pub next_cursor: Option<String>,
    /// The projects of all tasks.
    #[schema(schema_with = texts::<200, 640>)]
    pub projects: Vec<String>,
    #[schema(max_items = 100)]
    pub rows: Vec<Task>,
    /// The entries of the history of these tasks that cannot be read. They are not among the marks.
    pub skipped_events: Count,
    #[schema(max_items = 4)]
    pub sources: Vec<WorkSource>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CombineSuggestions {
    #[schema(max_items = 50)]
    pub items: Vec<CombineSuggestion>,
    /// Whether there are more.
    pub truncated: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CombineSuggestion {
    /// What the operator has to settle before, as sentences. While there is one, the tasks cannot be combined.
    #[schema(schema_with = texts::<12, 512>)]
    pub blockers: Vec<String>,
    /// Null when nobody has read it.
    #[schema(required)]
    pub issue: Option<JiraIssue>,
    /// The task that would stay.
    pub kept_thread_id: String,
    #[schema(min_items = 2, max_items = 16)]
    pub participants: Vec<CombineParticipant>,
    /// `jira:<site>/<KEY>`
    #[schema(min_length = 1, max_length = 640)]
    pub ticket_key: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CombineParticipant {
    pub follow_revision: Count,
    pub origin: TaskOrigin,
    /// The keys of its own pull requests.
    #[schema(schema_with = texts::<64, 640>)]
    pub pull_request_keys: Vec<String>,
    pub session_count: Count,
    pub thread_id: String,
    #[schema(min_length = 1, max_length = 200)]
    pub title: String,
}

/// How many tasks each tab has.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TaskCounts {
    pub done: Count,
    pub open: Count,
}

/// The issues that are assigned to the operator and that no open task follows.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct JiraIntake {
    #[schema(max_items = 100)]
    pub items: Vec<JiraIntakeItem>,
    /// Whether there are more.
    pub truncated: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraIntakeItem {
    /// When it was first seen as assigned to the operator.
    pub first_seen_at: Instant,
    /// Null when nobody has read it.
    #[schema(required)]
    pub issue: Option<JiraIssue>,
    /// `jira:<site>/<KEY>`
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
}

/// How one of the sources of the tasks did when it last ran.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkSource {
    #[schema(required)]
    pub last_run_at: Option<Instant>,
    #[schema(required, min_length = 1, max_length = 512)]
    pub message: Option<String>,
    pub source: TaskSource,
    pub state: TaskSourceState,
}

/// A task with everything that was found of it.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Task {
    /// What happened since the operator ended it. That opens nothing again.
    #[schema(required)]
    pub after_done: Option<AfterDone>,
    /// The tasks that are combined into this one. Their links and their history are among its own.
    #[schema(max_items = 8)]
    pub combined_threads: Vec<TaskReference>,
    /// The Sessions that the linked ones started.
    pub delegated_session_count: Count,
    /// When the work began, as far as anything dates it. The task itself can be younger.
    pub first_activity_at: Instant,
    pub last_activity_at: Instant,
    /// Those that hold.
    #[schema(max_items = 64)]
    pub links: Vec<TaskLink>,
    pub markers: TaskMarkers,
    /// The points of its timeline, the oldest one first.
    #[schema(max_items = 240)]
    pub marks: Vec<TaskMark>,
    /// Whether everything that its Sessions asked could be read.
    pub native_request_coverage: Coverage,
    /// What its Sessions asked: first what is open, then the last one that was asked.
    #[schema(max_items = 64)]
    pub native_requests: Vec<NativeRequest>,
    pub reading: TaskReading,
    /// The linked Sessions that are known to run. No source tells it today, so this is zero.
    pub running_sessions: Count,
    /// The linked Sessions, without those that they started.
    pub session_count: Count,
    pub thread: TaskThread,
    pub volume: TaskVolume,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum Coverage {
    Complete,
    Partial,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AfterDone {
    pub count: Count,
    pub latest_at: Instant,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskReference {
    pub thread_id: String,
    #[schema(min_length = 1, max_length = 200)]
    pub title: String,
}

/// What the operator wrote of a task.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskThread {
    pub created_at: Instant,
    #[schema(required)]
    pub done_at: Option<Instant>,
    #[schema(required, min_length = 1, max_length = 512)]
    pub done_reason: Option<String>,
    /// Grows with each change of the state. A command names the one it was decided on.
    pub follow_revision: Count,
    pub follow_state: FollowState,
    #[schema(required)]
    pub intent: Option<TaskIntent>,
    #[schema(min_length = 1, max_length = 640)]
    pub machine_id: String,
    #[schema(required, min_length = 1, max_length = 2000)]
    pub note: Option<String>,
    #[schema(required, min_length = 1, max_length = 512)]
    pub objective: Option<String>,
    pub origin: TaskOrigin,
    /// The key of what it was made from. Null for a task that the operator wrote.
    #[schema(required, min_length = 1, max_length = 640)]
    pub origin_key: Option<String>,
    #[schema(required, min_length = 1, max_length = 200)]
    pub project_label: Option<String>,
    pub thread_id: String,
    #[schema(min_length = 1, max_length = 200)]
    pub title: String,
    pub updated_at: Instant,
    /// Only while it waits.
    #[schema(required, min_length = 1, max_length = 256)]
    pub waiting_for: Option<String>,
    #[schema(required)]
    pub waiting_on: Option<TaskWait>,
}

/// The update that a waiting task expects of something it is linked to.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskWait {
    pub kind: WaitKind,
    #[schema(min_length = 1, max_length = 640)]
    pub link_key: String,
    pub since: Instant,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskLink {
    pub created_at: Instant,
    #[schema(required)]
    pub detached_at: Option<Instant>,
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
    pub kind: LinkKind,
    pub link_id: String,
    pub provenance: LinkProvenance,
    pub thread_id: String,
}

/// What a task is linked to outside of its Sessions.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskMarkers {
    #[schema(max_items = 64)]
    pub jira_issues: Vec<JiraIssueMarker>,
    /// The directories in which somebody worked on it.
    #[schema(max_items = 64)]
    pub local: Vec<CheckoutMarker>,
    #[schema(max_items = 64)]
    pub pull_requests: Vec<PullRequestMarker>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraIssueMarker {
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
    /// The last look, whether it succeeded or not. Null when nobody looked yet.
    #[schema(required)]
    pub latest: Option<JiraIssue>,
    #[schema(required)]
    pub latest_successful: Option<JiraIssue>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckoutMarker {
    /// Null when a Session names an empty one.
    #[schema(required, min_length = 1, max_length = 4096)]
    pub checkout_path: Option<String>,
    /// The key of the branch or of the Session that led there.
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
    /// The last activity there of a Session of the task.
    #[schema(required)]
    pub last_session_activity_at: Option<Instant>,
    /// The last look, whether it succeeded or not. Null when nobody looked yet.
    #[schema(required)]
    pub latest: Option<CheckoutStatus>,
    #[schema(required)]
    pub latest_successful: Option<CheckoutStatus>,
    pub via: CheckoutVia,
}

/// The members after the looks are of the last one that succeeded.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PullRequestMarker {
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
    /// The last look, whether it succeeded or not. Null when nobody looked yet.
    #[schema(required)]
    pub latest: Option<PullRequest>,
    #[schema(required)]
    pub latest_successful: Option<PullRequest>,
    /// To be behind the base is no conflict.
    #[schema(required)]
    pub mergeable: Option<Mergeability>,
    #[schema(required, min_length = 1, max_length = 640)]
    pub merge_state_status: Option<String>,
    /// Why it concerns the operator. Null when only the link says so.
    #[schema(required)]
    pub role: Option<PullRequestRole>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum Mergeability {
    Mergeable,
    Conflicting,
    Unknown,
}

/// What one look at a directory found.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckoutStatus {
    /// The commits that only this branch has.
    #[schema(required)]
    pub ahead: Option<Count>,
    /// The commits that only its upstream has.
    #[schema(required)]
    pub behind: Option<Count>,
    #[schema(required)]
    pub branch: Option<String>,
    pub checkout_path: String,
    #[schema(required)]
    pub dirty: Option<bool>,
    #[schema(required)]
    pub head_sha: Option<String>,
    #[schema(required)]
    pub last_commit_at: Option<Instant>,
    pub machine_id: String,
    #[schema(required)]
    pub modified_count: Option<Count>,
    pub observed_at: Instant,
    pub outcome: CheckoutOutcome,
    #[schema(required)]
    pub staged_count: Option<Count>,
    #[schema(required)]
    pub untracked_count: Option<Count>,
    #[schema(required)]
    pub upstream: Option<String>,
}

/// What one look at a pull request found.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PullRequest {
    #[schema(required)]
    pub account_label: Option<String>,
    #[schema(required)]
    pub base_ref: Option<String>,
    #[schema(required)]
    pub checks_rollup: Option<PullRequestChecks>,
    /// When it was closed without a merge.
    #[schema(required)]
    pub closed_at: Option<Instant>,
    #[schema(required)]
    pub created_at: Option<Instant>,
    /// Whether its branch is of a fork, whose names say nothing of this repository. Left out when nobody knows.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub cross_repository: Option<bool>,
    #[schema(required)]
    pub discovery_role: Option<PullRequestRole>,
    #[schema(required)]
    pub draft: Option<bool>,
    #[schema(required)]
    pub head_ref: Option<String>,
    /// Left out when this look did not find it out.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub history: Option<PullRequestHistory>,
    pub host: String,
    pub machine_id: String,
    #[schema(required)]
    pub mergeable: Option<Mergeable>,
    #[schema(required)]
    pub merged_at: Option<Instant>,
    #[schema(required)]
    pub merge_state_status: Option<String>,
    pub number: Count,
    pub observed_at: Instant,
    pub outcome: RemoteOutcome,
    #[schema(required)]
    pub outcome_message: Option<String>,
    pub repository: String,
    #[schema(required)]
    pub review_decision: Option<String>,
    #[schema(required)]
    pub state: Option<PullRequestState>,
    #[schema(required)]
    pub title: Option<String>,
    /// Null when they were not read, or could not all be counted. An ordinary comment is none.
    #[schema(required)]
    pub unresolved_review_threads: Option<Count>,
    #[schema(required)]
    pub updated_at: Option<Instant>,
    #[schema(required)]
    pub url: Option<String>,
}

/// The reviews and the changes of state of a pull request, the oldest one first.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PullRequestHistory {
    /// Whether these are all.
    pub complete: bool,
    #[schema(max_items = 80)]
    pub items: Vec<PullRequestMilestone>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PullRequestMilestone {
    #[schema(required)]
    pub actor: Option<String>,
    pub at: Instant,
    pub kind: MilestoneKind,
}

/// What one look at an issue found.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraIssue {
    #[schema(required)]
    pub assignee_label: Option<String>,
    #[schema(required)]
    pub comment_count: Option<Count>,
    /// The newest one first.
    #[schema(max_items = 10)]
    pub comments: Vec<JiraComment>,
    // There when the configuration says that somebody else has the turn in this status.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(inline, nullable = false)]
    pub handed_off: Option<Is<true>>,
    /// `KEY-1`
    pub key: String,
    pub machine_id: String,
    pub observed_at: Instant,
    pub outcome: RemoteOutcome,
    #[schema(required)]
    pub outcome_message: Option<String>,
    #[schema(required)]
    pub parent_key: Option<String>,
    #[schema(required)]
    pub sprint: Option<String>,
    #[schema(required)]
    pub status: Option<String>,
    #[schema(required)]
    pub status_category: Option<StatusCategory>,
    #[schema(required)]
    pub summary: Option<String>,
    #[schema(required)]
    pub updated_at: Option<Instant>,
    /// Its page. Left out when Jira did not name the site.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraComment {
    pub author_label: String,
    pub created_at: Instant,
    /// The start of it.
    pub excerpt: String,
    pub id: String,
}

/// One point of a timeline.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TaskMark {
    pub at: Instant,
    /// What happened to the pull request. Null for another mark.
    #[schema(required)]
    pub fact: Option<PullRequestStep>,
    /// Null for a mark that is no Session.
    #[schema(required, min_length = 1, max_length = 640)]
    pub harness: Option<String>,
    pub kind: MarkKind,
    #[schema(required, min_length = 1, max_length = 1000)]
    pub label: Option<String>,
    /// The pull request.
    #[schema(required)]
    pub source: Option<MarkSource>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum MarkKind {
    /// A Session began.
    Session,
    Event,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MarkSource {
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
    /// `PR #12`
    #[schema(min_length = 1, max_length = 640)]
    pub label: String,
}

/// Something that a Session asked, by the records of its harness.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeRequest {
    #[schema(required)]
    pub answered_at: Option<Instant>,
    pub asked_at: Instant,
    #[schema(required, min_length = 1, max_length = 640)]
    pub call_id: Option<String>,
    /// Why it is in this state, as a sentence.
    #[schema(min_length = 1, max_length = 512)]
    pub detail: String,
    pub evidence: RequestEvidence,
    #[schema(min_length = 1, max_length = 640)]
    pub harness: String,
    #[schema(min_length = 1, max_length = 4096)]
    pub key: String,
    #[schema(min_length = 1, max_length = 640)]
    pub machine_id: String,
    pub observed_at: Instant,
    #[schema(required, min_length = 1, max_length = 640)]
    pub question_id: Option<String>,
    #[schema(min_length = 1, max_length = 640)]
    pub session_key: String,
    #[schema(min_length = 1, max_length = 640)]
    pub source_session_id: String,
    pub state: RequestState,
    #[schema(max_length = 1000)]
    pub text: String,
}

/// What is left of a task, whose turn it is and since when.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskReading {
    pub band: TaskBand,
    pub situation: TaskSituation,
    pub wait_since: WaitSince,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TaskSituation {
    pub action: TaskAction,
    pub hint: TaskHint,
    pub reason: SituationReason,
    #[schema(max_items = 1220)]
    pub remainders: Vec<Remainder>,
}

/// The kind of the remainder that comes first, or something else that decides.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum SituationReason {
    Left(Word<reading::RemainderKind>),
    Other(Word<reading::Verdict>),
}

impl PartialSchema for SituationReason {
    fn schema() -> RefOr<Schema> {
        let kinds = reading::RemainderKind::ALL.iter().map(|kind| kind.text());
        let verdicts = reading::Verdict::ALL.iter().map(|verdict| verdict.text());
        ObjectBuilder::new()
            .schema_type(Type::String)
            .enum_values(Some(kinds.chain(verdicts)))
            .into()
    }
}

impl ToSchema for SituationReason {}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WaitSince {
    pub at: Instant,
    pub basis: WaitBasis,
}

/// What each remainder tells: the key of what it is about, and when the source said so, if it said anything.
#[derive(Clone, Debug)]
pub struct About {
    pub key: String,
    pub observed_at: Option<Instant>,
    pub source: RemainderSource,
}

/// Declares what can be left of a task: a type for each kind, with the members that not all of them have.
macro_rules! remainders {
    ($(
        $(#[$documentation:meta])*
        $value:literal => $variant:ident($name:ident of $kind:ident) { $($(#[$attribute:meta])* $member:ident: $type:ty),* $(,)? }
    )+) => {
        choice!(
            /// Something that is left to do, or that is not known.
            Remainder by "kind" { $($value => $variant($name)),+ }
        );

        $(
            $(#[$documentation])*
            #[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            pub struct $name {
                /// What it is about.
                #[schema(min_length = 1, max_length = 4096)]
                pub key: String,
                #[schema(inline)]
                pub kind: $kind,
                /// When the source said so. Null when it said nothing.
                #[schema(required)]
                pub observed_at: Option<Instant>,
                pub source: RemainderSource,
                $($(#[$attribute])* pub $member: $type,)*
            }

            impl $name {
                pub fn new(about: About, $($member: $type),*) -> Self {
                    Self {
                        key: about.key,
                        kind: $kind::$variant,
                        observed_at: about.observed_at,
                        source: about.source,
                        $($member,)*
                    }
                }
            }

            #[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "kebab-case")]
            pub enum $kind {
                $variant,
            }
        )+
    };
}

remainders! {
    /// A Session asks something.
    "native-request" => NativeRequest(NativeRequestLeft of NativeRequestKind) { request: Box<NativeRequest> }
    /// Files that are not committed. A null is a number that nobody knows.
    "local-files" => LocalFiles(LocalFilesLeft of LocalFilesKind) {
        #[schema(required)]
        modified: Option<Count>,
        #[schema(required)]
        staged: Option<Count>,
        #[schema(required)]
        untracked: Option<Count>,
    }
    "unpushed-commits" => UnpushedCommits(UnpushedCommitsLeft of UnpushedCommitsKind) { count: Count }
    "unresolved-review-threads" => UnresolvedReviewThreads(UnresolvedReviewThreadsLeft of UnresolvedReviewThreadsKind) { count: Count }
    "merge-conflict" => MergeConflict(MergeConflictLeft of MergeConflictKind) {
        #[schema(required, max_length = 640)]
        base_ref: Option<String>,
    }
    "behind-base" => BehindBase(BehindBaseLeft of BehindBaseKind) {
        #[schema(required, max_length = 640)]
        base_ref: Option<String>,
    }
    "failing-checks" => FailingChecks(FailingChecksLeft of FailingChecksKind) {}
    "pending-checks" => PendingChecks(PendingChecksLeft of PendingChecksKind) {}
    "changes-requested" => ChangesRequested(ChangesRequestedLeft of ChangesRequestedKind) {}
    "review-requested" => ReviewRequested(ReviewRequestedLeft of ReviewRequestedKind) {}
    /// From a team of the operator, who may leave it to others.
    "team-review-requested" => TeamReviewRequested(TeamReviewRequestedLeft of TeamReviewRequestedKind) {}
    "awaiting-review" => AwaitingReview(AwaitingReviewLeft of AwaitingReviewKind) {}
    "draft-pr" => DraftPr(DraftPrLeft of DraftPrKind) {}
    "ready-to-merge" => ReadyToMerge(ReadyToMergeLeft of ReadyToMergeKind) {}
    /// It is open, and nothing more is known of what comes next.
    "open-pr" => OpenPr(OpenPrLeft of OpenPrKind) {}
    "jira-open" => JiraOpen(JiraOpenLeft of JiraOpenKind) {}
    /// The work is merged, and the issue is with somebody else.
    "jira-after-merge" => JiraAfterMerge(JiraAfterMergeLeft of JiraAfterMergeKind) {}
    /// The last look at the source failed, and how.
    "source-unavailable" => SourceUnavailable(SourceUnavailableLeft of SourceUnavailableKind) { outcome: String }
    "source-stale" => SourceStale(SourceStaleLeft of SourceStaleKind) {}
    "source-unknown" => SourceUnknown(SourceUnknownLeft of SourceUnknownKind) {}
}

/// The usage of the Sessions of a task, and what is missing of it. A Session can be of several tasks, so that of two tasks
/// does not add up.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskVolume {
    /// Of the Sessions that were measured.
    pub api_value: PriceMeasurement,
    /// Whether every Session was measured whole.
    pub coverage: Coverage,
    /// Whether some Sessions were not read.
    pub incomplete: bool,
    pub measured_sessions: Count,
    /// Those of the measured ones that were measured in part.
    pub partial_sessions: Count,
    /// The forks of Codex whose usage is in the one of their root, which the task has too.
    pub root_owned_sessions: Count,
    pub unmeasured_sessions: Count,
}
