//! What the sources tell of a piece of work. Each fact is of one kind, and names its source.

use ai_usage_domain::{work_fact, work_link};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa::openapi::schema::{ObjectBuilder, Type};

use crate::choice::choice;
use crate::number::Count;
use crate::text::{Instant, Name, trimmed};
use crate::word::Word;
use crate::work_routing::forms::{Positive, forms};

// `ToSchema` reads the types of members as they are written, and takes an alias for a type with a name.
type CheckoutOutcome = Word<work_fact::CheckoutOutcome>;
type PullRequestChecks = Word<work_fact::PullRequestChecks>;
type PullRequestState = Word<work_fact::PullRequestState>;
type RemoteOutcome = Word<work_fact::RemoteOutcome>;
type StatusCategory = Word<work_fact::StatusCategory>;

forms! {
    /// What names something. It is not blank.
    WorkName is r"\S" up to 512, by |text| !trimmed(text).is_empty();
    /// A shorter one.
    ShortWorkName is r"\S" up to 256, by |text| !trimmed(text).is_empty();
    JiraKey is r"^[A-Z][A-Z0-9]+-\d+$" up to 256, by work_link::is_jira_issue;
}

/// Where a fact comes from.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkFactProvenance {
    pub coverage: WorkFactCoverage,
    pub machine_id: WorkName,
    pub observed_at: Instant,
    pub source: WorkFactSource,
}

/// Whether the source could be read whole.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum WorkFactCoverage {
    Complete,
    Partial,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum WorkFactSource {
    ClaudeDesktop,
    ClaudeTranscript,
    CodexRollout,
    Github,
    Jira,
    /// Git, in the directory of the work.
    LocalCheckout,
}

/// Declares the facts: a type for each kind, with the members that not all of them have.
macro_rules! facts {
    ($(
        $(#[$documentation:meta])*
        $value:literal => $variant:ident($name:ident of $kind:ident) { $($(#[$attribute:meta])* $member:ident: $type:ty),* $(,)? }
    )+) => {
        choice!(
            /// What one source tells.
            #[derive(Deserialize)]
            WorkFact by "kind" { $($value => $variant($name)),+ }
        );

        $(
            $(#[$documentation])*
            #[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            pub struct $name {
                /// What the interpretations name it by.
                pub id: WorkName,
                #[schema(inline)]
                pub kind: $kind,
                pub provenance: WorkFactProvenance,
                $($(#[$attribute])* pub $member: $type,)*
            }

            #[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "kebab-case")]
            pub enum $kind {
                $variant,
            }
        )+
    };
}

facts! {
    /// Codex asked the person something.
    "codex-user-request" => CodexUserRequest(CodexRequestFact of CodexRequestFactKind) {
        request: CodexRequest,
        source_session_id: ShortWorkName,
    }
    /// Where a session of Codex comes from.
    "codex-session-context" => CodexSessionContext(CodexSessionFact of CodexSessionFactKind) {
        #[schema(required, min_length = 1, max_length = 256)]
        execution_source: Option<String>,
        /// The session that it was forked from.
        #[schema(required, min_length = 1, max_length = 256)]
        forked_from_id: Option<String>,
        #[schema(required, min_length = 1, max_length = 256)]
        originator: Option<String>,
        source_session_id: ShortWorkName,
        #[schema(required, min_length = 1, max_length = 256)]
        thread_source: Option<String>,
    }
    /// What Claude Desktop says of the end of a turn.
    "declared-turn" => DeclaredTurn(DeclaredTurnFact of DeclaredTurnFactKind) {
        declared_at: Instant,
        desktop_session_id: WorkName,
        #[schema(max_length = 512)]
        detail: String,
        /// What it asks for.
        #[schema(required, max_length = 512)]
        needs_action: Option<String>,
        status: TurnStatus,
    }
    /// A pull request that Claude Desktop lists for a session.
    "declared-pull-request" => DeclaredPullRequest(DeclaredPullRequestFact of DeclaredPullRequestFactKind) {
        #[schema(required, max_length = 256)]
        branch: Option<String>,
        declared_by: WorkFamilyMember,
        host: ShortWorkName,
        /// Of the session that lists it.
        last_activity_at: Instant,
        #[schema(inline)]
        number: Positive,
        repository: ShortWorkName,
        state: ShortWorkName,
        #[schema(required, max_length = 4096)]
        url: Option<String>,
    }
    /// A pull request, as GitHub tells it. Without an answer, only `outcome` says something.
    "pull-request" => PullRequest(PullRequestFact of PullRequestFactKind) {
        /// The account that looked.
        #[schema(required, max_length = 256)]
        account_label: Option<String>,
        #[schema(required)]
        checks_rollup: Option<PullRequestChecks>,
        #[schema(required)]
        draft: Option<bool>,
        host: ShortWorkName,
        #[schema(required)]
        merged_at: Option<Instant>,
        #[schema(inline)]
        number: Positive,
        outcome: RemoteOutcome,
        repository: ShortWorkName,
        #[schema(required, max_length = 256)]
        review_decision: Option<String>,
        #[schema(required)]
        state: Option<PullRequestState>,
        #[schema(required)]
        updated_at: Option<Instant>,
        #[schema(required, max_length = 4096)]
        url: Option<String>,
    }
    /// A directory in which somebody worked, as Git tells it. A null is a number that nobody knows.
    "checkout-status" => CheckoutStatus(CheckoutFact of CheckoutFactKind) {
        /// The commits that only this branch has.
        #[schema(required)]
        ahead: Option<Count>,
        /// Those that only its upstream has.
        #[schema(required)]
        behind: Option<Count>,
        #[schema(required, max_length = 256)]
        branch: Option<String>,
        #[schema(value_type = String, max_length = 4096, pattern = r"\S")]
        checkout_path: Name,
        #[schema(required)]
        dirty: Option<bool>,
        #[schema(required)]
        last_commit_at: Option<Instant>,
        #[schema(required)]
        modified_count: Option<Count>,
        outcome: CheckoutOutcome,
        #[schema(required)]
        staged_count: Option<Count>,
        #[schema(required)]
        untracked_count: Option<Count>,
    }
    /// An issue that a branch names, as Jira tells it.
    "jira-issue" => JiraIssue(JiraIssueFact of JiraIssueFactKind) {
        #[schema(required)]
        comment_count: Option<Count>,
        key: JiraKey,
        /// Those that came after the last activity of everything that names this issue.
        #[schema(required)]
        new_comments_since: Option<Count>,
        #[schema(required)]
        newest_comment_at: Option<Instant>,
        outcome: RemoteOutcome,
        #[schema(required, max_length = 256)]
        status: Option<String>,
        #[schema(required)]
        status_category: Option<StatusCategory>,
        #[schema(required)]
        updated_at: Option<Instant>,
        #[schema(schema_with = no_address)]
        url: (),
    }
    /// Something that a session proposed to do in another one.
    "proposal" => Proposal(ProposalFact of ProposalFactKind) {
        #[schema(required)]
        created_at: Option<Instant>,
        resolution: ProposalResolution,
        #[schema(min_length = 1, max_length = 512)]
        suggestion_id: String,
        #[schema(min_length = 1, max_length = 256)]
        title: String,
        #[schema(required, max_length = 512)]
        tldr: Option<String>,
    }
    /// What a session said when it ended its work.
    "wrap-up" => WrapUp(WrapUpFact of WrapUpFactKind) {
        at: Instant,
        #[schema(max_length = 1000)]
        text: String,
    }
    /// What a session said when it ended a turn.
    "turn-report" => TurnReport(TurnReportFact of TurnReportFactKind) {
        at: Instant,
        #[schema(max_length = 1000)]
        text: String,
    }
    /// A branch that a session wrote.
    "written-branch" => WrittenBranch(WrittenBranchFact of WrittenBranchFactKind) { branch: ShortWorkName }
    /// The session that started this one.
    "spawned-from" => SpawnedFrom(SpawnedFromFact of SpawnedFromFactKind) {
        desktop_session_id: WorkName,
        #[schema(required, min_length = 1, max_length = 512)]
        task_id: Option<String>,
        #[schema(required, max_length = 256)]
        title: Option<String>,
    }
    /// What a session on the side reported.
    "side-session-note" => SideSessionNote(SideSessionFact of SideSessionFactKind) {
        at: Instant,
        #[schema(max_length = 1000)]
        report: String,
        session_id: WorkName,
        #[schema(max_length = 256)]
        title: String,
    }
}

fn no_address() -> ObjectBuilder {
    ObjectBuilder::new()
        .schema_type(Type::Null)
        .description(Some("Nothing tells where the site is."))
}

/// How a turn ended, as its client says it.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    Blocked,
    Completed,
    ReviewReady,
}

/// Whether the session of the piece of work said it, or one that it started.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum WorkFamilyMember {
    Child,
    Root,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProposalResolution {
    Dismissed,
    Open,
    StartedNotified,
}

/// Nothing of it is before `askedAt`. It was not both acknowledged and rejected.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodexRequest {
    /// When the client took the answer.
    #[schema(required)]
    pub acknowledged_at: Option<Instant>,
    pub asked_at: Instant,
    pub call_id: ShortWorkName,
    #[schema(min_items = 1, max_items = 3)]
    pub questions: Vec<CodexQuestion>,
    #[schema(required)]
    pub rejected_at: Option<Instant>,
    pub tool: CodexRequestTool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CodexRequestTool {
    RequestUserInput,
    /// It goes on while it waits.
    RequestUserInputAsync,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodexQuestion {
    /// The answer itself is not kept. Null for a question without an id too.
    #[schema(required)]
    pub answered_at: Option<Instant>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub id: Option<String>,
    #[schema(value_type = String, max_length = 512, pattern = r"\S")]
    pub text: Name,
    pub text_truncated: bool,
}
