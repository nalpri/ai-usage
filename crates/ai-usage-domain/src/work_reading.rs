//! The words in which a task is read: what is left of it, whose turn it is and since when. The counterpart of the lists of
//! `packages/report-core/src/work-thread-situation.ts` and `work-thread-view.ts`.
//!
//! None of them is stored.

use crate::vocabulary::vocabulary;
use crate::work_fact::MilestoneKind;

vocabulary!(
    /// Whose turn it is.
    TaskBand {
        /// The one of the operator.
        Yours = "yours",
        /// Nothing that is known waits for the operator.
        InFlight = "in-flight",
        /// The work is over, and something of it is still there.
        ToTidy = "to-tidy",
        /// Nothing happened for a week.
        Dormant = "dormant",
        Done = "done",
    }
);

vocabulary!(
    /// What a task is up to.
    TaskHint {
        ToResume = "to-resume",
        ReadyToClose = "ready-to-close",
        Waiting = "waiting",
        Undecided = "undecided",
        Done = "done",
    }
);

vocabulary!(
    /// What the page offers to do first.
    TaskAction {
        Reopen = "reopen",
        EndFollowUp = "end-follow-up",
        ResumeSession = "resume-session",
        OpenPullRequest = "open-pr",
        OpenJira = "open-jira",
        CopyContext = "copy-context",
    }
);

vocabulary!(
    /// Something that is left to do, or that is not known. The order is the one in which they tell what comes first.
    #[derive(Ord, PartialOrd)]
    RemainderKind {
        MergeConflict = "merge-conflict",
        /// As GitHub counts them. They are the work behind the changes that a reviewer asks for.
        UnresolvedThreads = "unresolved-review-threads",
        ChangesRequested = "changes-requested",
        FailingChecks = "failing-checks",
        ReviewRequested = "review-requested",
        /// A Session asks something.
        NativeRequest = "native-request",
        LocalFiles = "local-files",
        UnpushedCommits = "unpushed-commits",
        JiraOpen = "jira-open",
        DraftPullRequest = "draft-pr",
        PendingChecks = "pending-checks",
        ReadyToMerge = "ready-to-merge",
        AwaitingReview = "awaiting-review",
        /// The work is merged, and the issue is with somebody else.
        JiraAfterMerge = "jira-after-merge",
        /// From a team of the operator, who may leave it to others.
        TeamReviewRequested = "team-review-requested",
        /// To follow the base before the review is over would be undone by the next merge there.
        BehindBase = "behind-base",
        /// It is open, and nothing more is known of what comes next.
        OpenPullRequest = "open-pr",
        Unavailable = "source-unavailable",
        Stale = "source-stale",
        Unknown = "source-unknown",
    }
);

impl RemainderKind {
    /// Whether it says that something is not known, and not that something is left to do.
    pub const fn is_unread(self) -> bool {
        matches!(self, Self::Unavailable | Self::Stale | Self::Unknown)
    }
}

vocabulary!(
    /// Why a task is what it is, where no remainder tells.
    Verdict {
        /// The operator ended it.
        FollowUpEnded = "follow-up-ended",
        /// The operator said that it waits.
        ExplicitWait = "explicit-wait",
        NoRemainder = "no-remainder",
        /// Its pull requests are over, and at least one was merged.
        MergedComplete = "merged-complete",
        /// All of its pull requests were closed without a merge.
        ClosedUnmerged = "closed-unmerged",
        /// Its pull requests are over, and nobody knows what a directory of it holds.
        UnreadCheckout = "unread-checkout",
        /// Nothing says what comes next.
        NextStep = "next-step",
    }
);

vocabulary!(
    /// Where a remainder is.
    RemainderSource {
        Local = "local",
        Github = "github",
        Jira = "jira",
        Sessions = "sessions",
    }
);

vocabulary!(
    /// Which date a wait is counted from.
    WaitBasis {
        /// The one of the oldest question.
        Asked = "asked",
        /// The one of the last thing that happened to the pull request.
        PullRequest = "pull-request",
        Merged = "merged",
        Closed = "closed",
        LastCommit = "last-commit",
        /// No source dates it, so it is the last activity of the task.
        Activity = "activity",
    }
);

vocabulary!(
    /// What the tasks are read from.
    TaskSource {
        Checkouts = "checkouts",
        Github = "github",
        Jira = "jira",
        Sessions = "sessions",
    }
);

vocabulary!(
    TaskSourceState {
        Ok = "ok",
        NeverRun = "never-run",
        Disabled = "disabled",
        /// Whether it ran cannot be told.
        Unavailable = "unavailable",
        Unauthenticated = "unauthenticated",
        Failed = "failed",
        /// Something it said is left out.
        Truncated = "truncated",
    }
);

vocabulary!(
    /// What became of something that a Session asked.
    RequestState {
        Open = "open",
        Answered = "answered",
        /// Another request came in its place, and nothing says whether it was answered.
        Uncertain = "uncertain",
        /// Nobody was asked after all.
        Withdrawn = "withdrawn",
    }
);

vocabulary!(
    /// What says that something was asked.
    RequestEvidence {
        CodexUserInput = "codex-request-user-input",
        CodexUserInputAsync = "codex-request-user-input-async",
        DesktopDeclaration = "claude-desktop-declaration",
    }
);

vocabulary!(
    /// Who started a Session of a task.
    SessionOrigin {
        Human = "human",
        /// Another Session.
        Delegated = "delegated",
        /// The harness itself, to look at the work.
        AutomatedReview = "automated-review",
    }
);

vocabulary!(
    /// What led to a directory.
    CheckoutVia {
        Branch = "branch-link",
        Session = "session-checkout",
    }
);

vocabulary!(
    /// What happened to a pull request. The order is the one of their names.
    #[derive(Ord, PartialOrd)]
    PullRequestStep {
        Approved = "pull-request-approved",
        ChangesRequested = "pull-request-changes-requested",
        Closed = "pull-request-closed",
        Draft = "pull-request-draft",
        Merged = "pull-request-merged",
        Opened = "pull-request-opened",
        Ready = "pull-request-ready",
        Reopened = "pull-request-reopened",
    }
);

impl From<MilestoneKind> for PullRequestStep {
    fn from(kind: MilestoneKind) -> Self {
        match kind {
            MilestoneKind::ReadyForReview => Self::Ready,
            MilestoneKind::ConvertedToDraft => Self::Draft,
            MilestoneKind::Approved => Self::Approved,
            MilestoneKind::ChangesRequested => Self::ChangesRequested,
            MilestoneKind::Closed => Self::Closed,
            MilestoneKind::Reopened => Self::Reopened,
        }
    }
}
