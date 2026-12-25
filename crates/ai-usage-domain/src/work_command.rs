//! What the operator asks of a task of the Work view, and what comes of it. The counterpart of the commands of
//! `packages/report-core/src/work-thread.ts`.
//!
//! Whoever reads one from outside judges it: the types say nothing of the length of a text or the form of a key.

use serde::ser::SerializeMap as _;
use serde::{Serialize, Serializer};

use crate::vocabulary::vocabulary;
use crate::work_thread::{FollowState, LinkKind, TaskIntent, Wait};

/// Something outside that a task is about. The key has the form of its kind.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Link {
    pub key: String,
    pub kind: LinkKind,
}

/// A task as it was when its combination was previewed.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Participant {
    pub expected_revision: u64,
    pub thread_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowStateChange {
    /// What the operator saw undone and accepted.
    pub acknowledged_remainders: Vec<String>,
    pub command_id: String,
    pub expected_revision: u64,
    pub reason: Option<String>,
    pub thread_id: String,
    pub to: FollowState,
    /// Only a task that waits says what for, here and below: a command that says it of another one is none.
    pub waiting_for: Option<String>,
    pub waiting_on: Option<Wait>,
}

/// The identity of a command makes sure that it changes nothing more when it is asked again.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum WorkThreadCommand {
    Create {
        command_id: String,
        intent: Option<TaskIntent>,
        links: Vec<Link>,
        objective: Option<String>,
        project_label: Option<String>,
        title: String,
    },
    SetFollowState(FollowStateChange),
    Link {
        command_id: String,
        key: String,
        kind: LinkKind,
        thread_id: String,
    },
    DetachLink {
        command_id: String,
        link_id: String,
        thread_id: String,
    },
    DetachSession {
        command_id: String,
        key: String,
        thread_id: String,
    },
    SetNote {
        command_id: String,
        note: Option<String>,
        thread_id: String,
    },
    Rename {
        command_id: String,
        thread_id: String,
        title: String,
    },
    /// Joins the tasks that follow one ticket into `thread_id`, which is one of them.
    Combine {
        command_id: String,
        participants: Vec<Participant>,
        thread_id: String,
        ticket_key: String,
    },
    Separate {
        command_id: String,
        expected_revision: u64,
        thread_id: String,
    },
    /// Hides an assigned ticket from the intake, or shows it again. It is about no task.
    DismissIntake {
        command_id: String,
        dismissed: bool,
        key: String,
    },
}

impl WorkThreadCommand {
    pub fn id(&self) -> &str {
        match self {
            Self::Create { command_id, .. }
            | Self::SetFollowState(FollowStateChange { command_id, .. })
            | Self::Link { command_id, .. }
            | Self::DetachLink { command_id, .. }
            | Self::DetachSession { command_id, .. }
            | Self::SetNote { command_id, .. }
            | Self::Rename { command_id, .. }
            | Self::Combine { command_id, .. }
            | Self::Separate { command_id, .. }
            | Self::DismissIntake { command_id, .. } => command_id,
        }
    }
}

vocabulary!(
    /// Why nothing was done.
    WorkThreadFailure {
        NotFound = "not-found",
        RevisionConflict = "revision-conflict",
        InvalidTransition = "invalid-transition",
        InvalidLink = "invalid-link",
        /// The task was combined into another one, which takes the commands.
        TaskCombined = "task-combined",
        /// The tasks that follow the ticket changed since the combination was previewed.
        StalePreview = "stale-preview",
    }
);

/// What a command did. The store and the protocol write it alike.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WorkThreadResult {
    Done {
        /// Whether this command did it. `false` when there was nothing to do, or when it had been done before.
        applied: bool,
        follow_revision: u64,
        /// `None` for a command about the intake.
        thread_id: Option<String>,
    },
    Refused {
        current_revision: Option<u64>,
        failure: WorkThreadFailure,
        message: String,
    },
}

impl Serialize for WorkThreadResult {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(4))?;
        match self {
            Self::Done {
                applied,
                follow_revision,
                thread_id,
            } => {
                map.serialize_entry("applied", applied)?;
                map.serialize_entry("followRevision", follow_revision)?;
                map.serialize_entry("ok", &true)?;
                map.serialize_entry("threadId", thread_id)?;
            }
            Self::Refused {
                current_revision,
                failure,
                message,
            } => {
                map.serialize_entry("currentRevision", current_revision)?;
                map.serialize_entry("failure", failure)?;
                map.serialize_entry("message", message)?;
                map.serialize_entry("ok", &false)?;
            }
        }
        map.end()
    }
}
