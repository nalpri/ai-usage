//! What a person asks of a Work thread, and the keys of what a thread is linked to.

use std::collections::HashSet;

use serde::ser::SerializeMap as _;
use serde::{Serialize, Serializer};

use crate::bounds::{self, LARGEST_INTEGER};
use crate::identity::{Instant, WorkThreadId};
use crate::javascript::is_space;
use crate::reading::{Field, Members, Read, count, each, flag, hold, shaped, text, word, written};
use crate::vocabulary::vocabulary;

const KEY: usize = 640;
const TITLE: usize = 200;
const OBJECTIVE: usize = 512;
const REASON: usize = 512;
const NOTE: usize = 2000;
const WAITING_FOR: usize = 256;
const LINKS: usize = 64;
const REMAINDERS: usize = 16;
const COMBINED: usize = 8;

vocabulary! {
    pub enum FollowState {
        Following = "following",
        Waiting = "waiting",
        Done = "done",
    }
}

vocabulary! {
    pub enum Intent {
        Analysis = "analysis",
        Change = "change",
        Review = "review",
    }
}

vocabulary! {
    pub enum LinkKind {
        PullRequest = "pull-request",
        JiraIssue = "jira-issue",
        Session = "session",
        Branch = "branch",
    }
}

vocabulary! {
    pub enum WaitKind {
        PullRequestReview = "pull-request-review",
        JiraUpdate = "jira-update",
    }
}

vocabulary! {
    pub enum WorkThreadFailure {
        NotFound = "not-found",
        RevisionConflict = "revision-conflict",
        InvalidTransition = "invalid-transition",
        InvalidLink = "invalid-link",
        /// The task was combined into another one, which takes the commands.
        TaskCombined = "task-combined",
        /// The tasks that follow the ticket changed since the combination was previewed.
        StalePreview = "stale-preview",
    }
}

/// Something outside that a thread is about. The key has the shape of its kind:
/// `github.com/owner/repository#12`, `jira:site/KEY-1`, `session:machine/harness/session` or
/// `branch:github.com/owner/repository@name`.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Link {
    pub key: String,
    pub kind: LinkKind,
}

/// What a waiting thread expects.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wait {
    pub kind: WaitKind,
    pub link_key: String,
    pub since: Instant,
}

/// A thread as it was when its combination was previewed.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Participant {
    pub expected_revision: u64,
    pub thread_id: WorkThreadId,
}

/// `command_id` makes a repeated command change nothing more.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum WorkThreadCommand {
    Create {
        command_id: WorkThreadId,
        intent: Option<Intent>,
        links: Vec<Link>,
        objective: Option<String>,
        project_label: Option<String>,
        title: String,
    },
    SetFollowState {
        acknowledged_remainders: Vec<String>,
        command_id: WorkThreadId,
        expected_revision: u64,
        reason: Option<String>,
        thread_id: WorkThreadId,
        to: FollowState,
        waiting_for: Option<String>,
        waiting_on: Option<Wait>,
    },
    Link {
        command_id: WorkThreadId,
        key: String,
        kind: LinkKind,
        thread_id: WorkThreadId,
    },
    DetachLink {
        command_id: WorkThreadId,
        link_id: WorkThreadId,
        thread_id: WorkThreadId,
    },
    DetachSession {
        command_id: WorkThreadId,
        key: String,
        thread_id: WorkThreadId,
    },
    SetNote {
        command_id: WorkThreadId,
        note: Option<String>,
        thread_id: WorkThreadId,
    },
    Rename {
        command_id: WorkThreadId,
        thread_id: WorkThreadId,
        title: String,
    },
    /// Joins the threads that follow one ticket into `thread_id`, which is one of them.
    Combine {
        command_id: WorkThreadId,
        participants: Vec<Participant>,
        thread_id: WorkThreadId,
        ticket_key: String,
    },
    Separate {
        command_id: WorkThreadId,
        expected_revision: u64,
        thread_id: WorkThreadId,
    },
    /// Hides an assigned ticket from the intake, or shows it again. It is about no thread.
    DismissIntake {
        command_id: WorkThreadId,
        dismissed: bool,
        key: String,
    },
}

impl WorkThreadCommand {
    pub(crate) fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.any_members()?;
        let read = match members.required("op", Field::text)? {
            "create" => create,
            "set-follow-state" => set_follow_state,
            "link" => link_command,
            "detach-link" => detach_link,
            "detach-session" => detach_session,
            "set-note" => set_note,
            "rename" => rename,
            "combine" => combine,
            "separate" => separate,
            "dismiss-intake" => dismiss_intake,
            _ => return members.refused("op", "Expected a known operation"),
        };
        read(field)
    }
}

fn create(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&[
        "commandId",
        "intent",
        "links",
        "objective",
        "op",
        "projectLabel",
        "title",
    ])?;
    Ok(WorkThreadCommand::Create {
        command_id: members.required("commandId", shaped)?,
        intent: members.loose("intent", word)?,
        links: members.loose("links", each(LINKS, link))?.unwrap_or_default(),
        objective: members.loose("objective", written(OBJECTIVE))?,
        project_label: members.loose("projectLabel", written(TITLE))?,
        title: members.required("title", written(TITLE))?,
    })
}

fn set_follow_state(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&[
        "acknowledgedRemainders",
        "commandId",
        "expectedRevision",
        "op",
        "reason",
        "threadId",
        "to",
        "waitingFor",
        "waitingOn",
    ])?;
    let to = members.required("to", word)?;
    let waiting_for = members.loose("waitingFor", written(WAITING_FOR))?;
    let waiting_on = members.loose("waitingOn", wait)?;
    hold(
        &members,
        "to",
        to == FollowState::Waiting || (waiting_for.is_none() && waiting_on.is_none()),
        "Expected a waiting thread, since it says what it waits for",
    )?;
    Ok(WorkThreadCommand::SetFollowState {
        acknowledged_remainders: members
            .loose("acknowledgedRemainders", each(REMAINDERS, written(REASON)))?
            .unwrap_or_default(),
        command_id: members.required("commandId", shaped)?,
        expected_revision: revision(&members)?,
        reason: members.loose("reason", written(REASON))?,
        thread_id: members.required("threadId", shaped)?,
        to,
        waiting_for,
        waiting_on,
    })
}

fn link_command(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "key", "kind", "op", "threadId"])?;
    let kind = members.required("kind", word)?;
    Ok(WorkThreadCommand::Link {
        command_id: members.required("commandId", shaped)?,
        key: members.required("key", key_of(kind))?,
        kind,
        thread_id: members.required("threadId", shaped)?,
    })
}

fn detach_link(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "linkId", "op", "threadId"])?;
    Ok(WorkThreadCommand::DetachLink {
        command_id: members.required("commandId", shaped)?,
        link_id: members.required("linkId", shaped)?,
        thread_id: members.required("threadId", shaped)?,
    })
}

fn detach_session(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "key", "op", "threadId"])?;
    Ok(WorkThreadCommand::DetachSession {
        command_id: members.required("commandId", shaped)?,
        key: members.required("key", key_of(LinkKind::Session))?,
        thread_id: members.required("threadId", shaped)?,
    })
}

fn set_note(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "note", "op", "threadId"])?;
    Ok(WorkThreadCommand::SetNote {
        command_id: members.required("commandId", shaped)?,
        note: members.loose("note", written(NOTE))?,
        thread_id: members.required("threadId", shaped)?,
    })
}

fn rename(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "op", "threadId", "title"])?;
    Ok(WorkThreadCommand::Rename {
        command_id: members.required("commandId", shaped)?,
        thread_id: members.required("threadId", shaped)?,
        title: members.required("title", written(TITLE))?,
    })
}

fn combine(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "op", "participants", "threadId", "ticketKey"])?;
    let participants = members.required("participants", each(COMBINED, participant))?;
    let thread_id: WorkThreadId = members.required("threadId", shaped)?;
    let threads: HashSet<&WorkThreadId> = participants.iter().map(|participant| &participant.thread_id).collect();
    hold(
        &members,
        "participants",
        participants.len() >= 2 && threads.len() == participants.len() && threads.contains(&thread_id),
        "Expected several distinct threads, the kept one among them",
    )?;
    Ok(WorkThreadCommand::Combine {
        command_id: members.required("commandId", shaped)?,
        participants,
        thread_id,
        ticket_key: members.required("ticketKey", key_of(LinkKind::JiraIssue))?,
    })
}

fn separate(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "expectedRevision", "op", "threadId"])?;
    Ok(WorkThreadCommand::Separate {
        command_id: members.required("commandId", shaped)?,
        expected_revision: revision(&members)?,
        thread_id: members.required("threadId", shaped)?,
    })
}

fn dismiss_intake(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "dismissed", "key", "op"])?;
    Ok(WorkThreadCommand::DismissIntake {
        command_id: members.required("commandId", shaped)?,
        dismissed: members.required("dismissed", flag)?,
        key: members.required("key", key_of(LinkKind::JiraIssue))?,
    })
}

fn revision(members: &Members<'_>) -> Read<u64> {
    members.required("expectedRevision", count(1, LARGEST_INTEGER))
}

fn link(field: &Field<'_>) -> Read<Link> {
    let members = field.members(&["key", "kind"])?;
    let kind = members.required("kind", word)?;
    Ok(Link {
        key: members.required("key", key_of(kind))?,
        kind,
    })
}

fn participant(field: &Field<'_>) -> Read<Participant> {
    let members = field.members(&["expectedRevision", "threadId"])?;
    Ok(Participant {
        expected_revision: revision(&members)?,
        thread_id: members.required("threadId", shaped)?,
    })
}

fn wait(field: &Field<'_>) -> Read<Wait> {
    let members = field.members(&["kind", "linkKey", "since"])?;
    Ok(Wait {
        kind: members.required("kind", word)?,
        link_key: members.required("linkKey", written(KEY))?,
        since: members.required("since", |field| match Instant::from_any_spelling(field.text()?) {
            Some(since) => Ok(since),
            None => field.refused("Expected an instant"),
        })?,
    })
}

fn key_of(kind: LinkKind) -> impl Fn(&Field<'_>) -> Read<String> {
    move |field| {
        let key = written(KEY)(field)?;
        if is_key(kind, &key) {
            Ok(key)
        } else {
            field.refused(format!("Expected the key of a {kind}"))
        }
    }
}

fn is_key(kind: LinkKind, key: &str) -> bool {
    let has_shape = match kind {
        LinkKind::PullRequest => is_pull_request(key),
        LinkKind::JiraIssue => key.strip_prefix("jira:").and_then(is_jira_issue),
        LinkKind::Session => key.strip_prefix("session:").and_then(is_session),
        LinkKind::Branch => key.strip_prefix("branch:").and_then(is_branch),
    };
    has_shape.unwrap_or(false)
}

/// `host/owner/repository#number`
fn is_pull_request(key: &str) -> Option<bool> {
    let (host, rest) = key.split_once('/')?;
    let (repository, number) = rest.split_once('#')?;
    let is_positive = is_digits(number) && {
        let number = number.trim_start_matches('0').parse::<u64>().ok()?;
        (1..=LARGEST_INTEGER).contains(&number)
    };
    Some(is_host(host) && is_repository(repository) && is_positive)
}

/// `site/KEY-number`
fn is_jira_issue(key: &str) -> Option<bool> {
    let (site, issue) = key.split_once('/')?;
    let (project, number) = issue.split_once('-')?;
    let is_project = project.len() >= 2
        && project.starts_with(|character: char| character.is_ascii_uppercase())
        && project
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit());
    Some(is_segment(site) && is_project && is_digits(number))
}

/// `machine/harness/session`
fn is_session(key: &str) -> Option<bool> {
    let (machine, rest) = key.split_once('/')?;
    let (harness, session) = rest.split_once('/')?;
    Some(!machine.is_empty() && !harness.is_empty() && is_segment(session))
}

/// `host/owner/repository@branch`
fn is_branch(key: &str) -> Option<bool> {
    let (host, rest) = key.split_once('/')?;
    let (repository, branch) = rest.split_once('@')?;
    let is_one_line = !branch.is_empty() && !branch.contains(['\n', '\r', '\u{2028}', '\u{2029}']);
    Some(is_host(host) && is_repository(repository) && is_one_line)
}

fn is_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_host(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-'))
}

fn is_repository(text: &str) -> bool {
    let is_name = |name: &str| {
        !name.is_empty()
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
    };
    text.split_once('/')
        .is_some_and(|(owner, name)| is_name(owner) && is_name(name))
}

fn is_segment(text: &str) -> bool {
    !text.is_empty() && !text.starts_with('/') && !text.contains(is_space)
}

/// What a Work thread command did.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WorkThreadResult {
    Done {
        /// Whether this command did it. `false` when the same command had been applied before.
        applied: bool,
        follow_revision: u64,
        /// `None` for a command about the intake.
        thread_id: Option<WorkThreadId>,
    },
    Refused {
        current_revision: Option<u64>,
        failure: WorkThreadFailure,
        message: String,
    },
}

impl WorkThreadResult {
    pub(crate) fn read(field: &Field<'_>) -> Read<Self> {
        let revision = count(1, LARGEST_INTEGER);
        if field.any_members()?.required("ok", flag)? {
            let members = field.members(&["applied", "followRevision", "ok", "threadId"])?;
            return Ok(Self::Done {
                applied: members.required("applied", flag)?,
                follow_revision: members.required("followRevision", revision)?,
                thread_id: members.nullable("threadId", shaped)?,
            });
        }
        let members = field.members(&["currentRevision", "failure", "message", "ok"])?;
        Ok(Self::Refused {
            current_revision: members.nullable("currentRevision", revision)?,
            failure: members.required("failure", word)?,
            message: members.required("message", text(bounds::MESSAGE))?,
        })
    }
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
                map.serialize_entry("ok", &true)?;
                map.serialize_entry("applied", applied)?;
                map.serialize_entry("followRevision", follow_revision)?;
                map.serialize_entry("threadId", thread_id)?;
            }
            Self::Refused {
                current_revision,
                failure,
                message,
            } => {
                map.serialize_entry("ok", &false)?;
                map.serialize_entry("currentRevision", current_revision)?;
                map.serialize_entry("failure", failure)?;
                map.serialize_entry("message", message)?;
            }
        }
        map.end()
    }
}
