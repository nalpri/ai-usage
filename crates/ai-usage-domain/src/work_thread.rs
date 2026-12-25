//! The tasks of the Work view, which the schema calls threads. The counterpart of the stored shapes of
//! `packages/report-core/src/work-thread.ts`.
//!
//! The operator writes a task, by commands and nothing else. What it is linked to, a source may name too. A link is
//! detached and never deleted, so that its history stays.

use serde::Serialize;

use crate::instant::Instant;
use crate::vocabulary::vocabulary;

/// The lengths are in UTF-16 units.
pub const MAX_TITLE: usize = 200;
pub const MAX_OBJECTIVE: usize = 512;
pub const MAX_NOTE: usize = 2000;
pub const MAX_REASON: usize = 512;
pub const MAX_WAITING_FOR: usize = 256;
pub const MAX_LINKS: usize = 64;
/// The entries of the history that are read, the last ones.
pub const MAX_EVENTS: usize = 500;
/// What the operator can accept to leave undone when a task ends.
pub const MAX_ACKNOWLEDGED: usize = 16;
/// The tasks that one combination joins, with the one that is kept.
pub const MAX_COMBINED: usize = 8;
/// The largest whole number that JavaScript tells from the next one.
pub const LARGEST_REVISION: u64 = 9_007_199_254_740_991;

vocabulary!(
    /// Which tasks a list shows: those that are followed or wait, or those that the operator ended.
    ThreadTab {
        Open = "open",
        Done = "done",
    }
);

vocabulary!(FollowState {
    Following = "following",
    Waiting = "waiting",
    Done = "done",
});

vocabulary!(
    /// What the operator means to do.
    TaskIntent {
        Analysis = "analysis",
        Change = "change",
        Review = "review",
    }
);

vocabulary!(
    /// What a task was made from.
    TaskOrigin {
        User = "user",
        PullRequest = "pull-request",
        JiraIssue = "jira-issue",
        Session = "session",
    }
);

vocabulary!(LinkKind {
    PullRequest = "pull-request",
    JiraIssue = "jira-issue",
    Session = "session",
    Branch = "branch",
});

vocabulary!(
    /// Why a task has a link.
    LinkProvenance {
        /// The operator made it.
        User = "user",
        /// The task was made from it.
        TaskOrigin = "origin",
        /// A source names it.
        Declared = "declared",
        /// Something that was started from the task made it.
        Launched = "launched",
    }
);

vocabulary!(WaitKind {
    PullRequestReview = "pull-request-review",
    JiraUpdate = "jira-update",
});

vocabulary!(EventKind {
    Created = "created",
    FollowState = "follow-state",
    LinkAdded = "link-added",
    LinkDetached = "link-detached",
    Note = "note",
    Renamed = "renamed",
    WaitSatisfied = "wait-satisfied",
    Combined = "combined",
    Separated = "separated",
});

/// The update that a waiting task expects of something it is linked to. The store and the protocol write it alike.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wait {
    pub kind: WaitKind,
    pub link_key: String,
    pub since: Instant,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkThread {
    pub id: String,
    pub machine_id: String,
    pub title: String,
    pub objective: Option<String>,
    pub project: Option<String>,
    pub intent: Option<TaskIntent>,
    pub origin: TaskOrigin,
    /// Only a task that the operator wrote has none.
    pub origin_key: Option<String>,
    pub follow_state: FollowState,
    /// Grows with each change of the state.
    pub revision: u64,
    /// Only while it waits, as is the next one.
    pub waiting_for: Option<String>,
    pub waiting_on: Option<Wait>,
    /// Only once it is done, as is the next one.
    pub done_at: Option<Instant>,
    pub done_reason: Option<String>,
    pub note: Option<String>,
    pub created_at: Instant,
    pub updated_at: Instant,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadLink {
    pub id: String,
    pub thread_id: String,
    pub kind: LinkKind,
    pub key: String,
    pub provenance: LinkProvenance,
    pub created_at: Instant,
    pub detached_at: Option<Instant>,
}

impl ThreadLink {
    pub const fn is_active(&self) -> bool {
        self.detached_at.is_none()
    }
}

/// One entry of the history of a task.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadEvent {
    pub id: String,
    pub thread_id: String,
    pub at: Instant,
    pub kind: EventKind,
    pub from: Option<FollowState>,
    pub to: Option<FollowState>,
    pub link_key: Option<String>,
    pub reason: Option<String>,
    /// What the operator saw undone and accepted when the task ended.
    pub acknowledged: Vec<String>,
}

/// Whether the text is the identity of a task, of a link or of an entry: a UUID in lower case.
pub fn is_id(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}
