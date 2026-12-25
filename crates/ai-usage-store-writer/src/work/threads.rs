//! What is written of a task of Work, which the schema calls a thread, by the engine and by the operator.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::work_link::{self, BranchKey};
use ai_usage_domain::work_thread::{
    EventKind, FollowState, LARGEST_REVISION, LinkKind, LinkProvenance, MAX_LINKS, MAX_OBJECTIVE, MAX_TITLE,
    TaskIntent, WorkThread,
};
use ai_usage_store::work::threads::{OPERATION, invalid};
use ai_usage_store::{StoreErrorReason, StoreFailure};
use rusqlite::{Connection, params};
use serde::Serialize;
use uuid::Uuid;

/// Whether a text says something, and is not too long.
fn is_named(text: &str, most: usize) -> bool {
    !trimmed(text).is_empty() && !is_longer(text, most)
}

/// A task that no reader takes hides all the others, so it is refused before it is stored.
fn stored_only_if(is_readable: bool) -> Result<(), StoreFailure> {
    if is_readable {
        return Ok(());
    }
    Err(StoreFailure::Stated {
        reason: StoreErrorReason::InvalidInput,
        message: "Invalid new work thread".to_owned(),
        operation: Some(OPERATION),
    })
}

/// Whether a task was made from the branch, or holds it, or held it until somebody detached it.
pub(super) fn is_known(store: &Connection, branch: &str) -> Result<bool, StoreFailure> {
    let mut known = store.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM work_threads WHERE origin_key = ?1) OR EXISTS (
           SELECT 1 FROM work_thread_links WHERE kind = 'branch'
             AND lower(substr(link_key, 1, instr(link_key, '@') - 1)) || substr(link_key, instr(link_key, '@')) = ?1
         )",
    )?;
    Ok(known.query_row([branch], |row| row.get(0))?)
}

/// Whether the task can have another link.
pub(super) fn has_room(store: &Connection, id: &str) -> Result<bool, StoreFailure> {
    let mut links =
        store.prepare_cached("SELECT COUNT(*) FROM work_thread_links WHERE thread_id = ? AND detached_at IS NULL")?;
    let count: usize = links.query_row([id], |row| row.get(0))?;
    Ok(count < MAX_LINKS)
}

/// What is linked to a task, by its key.
#[derive(Clone, Copy)]
pub(super) enum Linked<'key> {
    Branch(&'key str),
    JiraIssue(&'key str),
    /// In lower case.
    PullRequest(&'key str),
    Session(&'key str),
}

impl<'key> Linked<'key> {
    pub(super) const fn of(kind: LinkKind, key: &'key str) -> Self {
        match kind {
            LinkKind::Branch => Self::Branch(key),
            LinkKind::JiraIssue => Self::JiraIssue(key),
            LinkKind::PullRequest => Self::PullRequest(key),
            LinkKind::Session => Self::Session(key),
        }
    }

    const fn kind_and_key(self) -> (&'static str, &'key str) {
        match self {
            Self::Branch(key) => ("branch", key),
            Self::JiraIssue(key) => ("jira-issue", key),
            Self::PullRequest(key) => ("pull-request", key),
            Self::Session(key) => ("session", key),
        }
    }
}

/// How SQL spells a stored key by which two of them compare: that of [`ai_usage_domain::work_link::canonical`].
pub(super) const fn comparable(kind: LinkKind) -> &'static str {
    match kind {
        LinkKind::Branch => {
            "lower(substr(link_key, 1, instr(link_key, '@') - 1)) || substr(link_key, instr(link_key, '@'))"
        }
        LinkKind::PullRequest => "lower(link_key)",
        LinkKind::JiraIssue | LinkKind::Session => "link_key",
    }
}

pub(super) fn link(
    store: &Connection,
    thread: &str,
    linked: Linked<'_>,
    provenance: LinkProvenance,
    at: Instant,
) -> Result<(), StoreFailure> {
    let (kind, key) = linked.kind_and_key();
    store
        .prepare_cached(
            "INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )?
        .execute(params![
            new_id(),
            thread,
            kind,
            key,
            provenance.as_str(),
            at.to_string()
        ])?;
    Ok(())
}

/// Writes a link that is detached from its start: what it leads to does not come back to the task by itself.
pub(super) fn detached(store: &Connection, thread: &str, linked: Linked<'_>, at: Instant) -> Result<(), StoreFailure> {
    let ((kind, key), at) = (linked.kind_and_key(), at.to_string());
    store.execute(
        "INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at, detached_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![new_id(), thread, kind, key, LinkProvenance::User.as_str(), at],
    )?;
    Ok(())
}

/// What happened to a task, for its history.
#[derive(Clone, Copy)]
pub(super) enum Happened<'text> {
    Created {
        reason: Option<&'text str>,
    },
    Linked {
        key: &'text str,
        reason: Option<&'text str>,
    },
    Detached {
        key: &'text str,
    },
    StateChanged {
        from: FollowState,
        to: FollowState,
        reason: Option<&'text str>,
        /// What the operator saw undone and accepted.
        acknowledged: &'text [String],
    },
    /// Nothing, when the note was taken away.
    Noted {
        note: Option<&'text str>,
    },
    Renamed {
        title: &'text str,
    },
    Combined {
        ticket: &'text str,
        reason: &'text str,
    },
    Separated {
        reason: &'text str,
    },
}

pub(super) fn note<'text>(
    store: &Connection,
    thread: &'text str,
    happened: Happened<'text>,
    at: Instant,
) -> Result<(), StoreFailure> {
    /// As every version reads it. The members are in the order of their names.
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Event<'text> {
        acknowledged_remainders: &'text [String],
        at: Instant,
        event_id: &'text str,
        from_state: Option<FollowState>,
        kind: EventKind,
        link_key: Option<&'text str>,
        reason: Option<&'text str>,
        thread_id: &'text str,
        to_state: Option<FollowState>,
    }
    let id = new_id();
    let of = |kind: EventKind, link_key: Option<&'text str>, reason: Option<&'text str>| Event {
        acknowledged_remainders: &[],
        at,
        event_id: &id,
        from_state: None,
        kind,
        link_key,
        reason,
        thread_id: thread,
        to_state: None,
    };
    let event = match happened {
        Happened::Created { reason } => Event {
            to_state: Some(FollowState::Following),
            ..of(EventKind::Created, None, reason)
        },
        Happened::Linked { key, reason } => of(EventKind::LinkAdded, Some(key), reason),
        Happened::Detached { key } => of(EventKind::LinkDetached, Some(key), None),
        Happened::StateChanged {
            from,
            to,
            reason,
            acknowledged,
        } => Event {
            acknowledged_remainders: acknowledged,
            from_state: Some(from),
            to_state: Some(to),
            ..of(EventKind::FollowState, None, reason)
        },
        Happened::Noted { note } => of(EventKind::Note, None, note),
        Happened::Renamed { title } => of(EventKind::Renamed, None, Some(title)),
        Happened::Combined { ticket, reason } => of(EventKind::Combined, Some(ticket), Some(reason)),
        Happened::Separated { reason } => of(EventKind::Separated, None, Some(reason)),
    };
    let event = serde_json::to_string(&event)
        .map_err(|error| StoreFailure::corrupt(format!("An event of a work thread cannot be written: {error}")))?;
    store
        .prepare_cached("INSERT INTO work_thread_events (event_id, thread_id, at, event_json) VALUES (?, ?, ?, ?)")?
        .execute(params![id, thread, at.to_string(), event])?;
    Ok(())
}

/// Writes what the operator can change of a task, as the last thing that happened to it. Its state is always written: the
/// store may hold it in the spelling of another version.
pub(super) fn save(store: &Connection, task: &WorkThread, now: Instant) -> Result<(), StoreFailure> {
    if task.revision > LARGEST_REVISION {
        return Err(invalid("write"));
    }
    let waiting_on = task.waiting_on.as_ref().map(serde_json::to_string).transpose();
    let waiting_on = waiting_on
        .map_err(|error| StoreFailure::corrupt(format!("A wait of a work thread cannot be written: {error}")))?;
    store
        .prepare_cached(
            "UPDATE work_threads SET title = ?2, follow_state = ?3, follow_revision = ?4, waiting_for = ?5,
               waiting_on_json = ?6, done_at = ?7, done_reason = ?8, note = ?9, updated_at = ?10,
               last_activity_at = MAX(last_activity_at, ?10)
             WHERE thread_id = ?1",
        )?
        .execute(params![
            task.id,
            task.title,
            task.follow_state.as_str(),
            task.revision,
            task.waiting_for,
            waiting_on,
            task.done_at.map(|at| at.to_string()),
            task.done_reason,
            task.note,
            now.to_string(),
        ])?;
    Ok(())
}

/// What the operator says of a new task.
#[derive(Clone, Copy)]
pub(super) struct TaskText<'text> {
    pub(super) title: &'text str,
    pub(super) objective: Option<&'text str>,
    pub(super) project: Option<&'text str>,
}

impl TaskText<'_> {
    fn is_readable(self) -> bool {
        is_named(self.title, MAX_TITLE)
            && self.objective.is_none_or(|text| is_named(text, MAX_OBJECTIVE))
            && self.project.is_none_or(|text| is_named(text, MAX_TITLE))
    }
}

/// Stores a task that the operator writes, and gives its id. The operator may also have given the machine an id that no
/// task can have.
pub(super) fn new_task(
    store: &Connection,
    machine_id: &str,
    text: TaskText<'_>,
    intent: Option<TaskIntent>,
    now: Instant,
) -> Result<String, StoreFailure> {
    stored_only_if(is_named(machine_id, work_link::MAX_KEY) && text.is_readable())?;
    let id = new_id();
    store.execute(
        "INSERT INTO work_threads (
           thread_id, machine_id, title, objective, project_label, intent, origin, follow_state, follow_revision,
           created_at, updated_at, last_activity_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'user', 'following', 1, ?7, ?7, ?7)",
        params![
            id,
            machine_id,
            text.title,
            text.objective,
            text.project,
            intent.map(TaskIntent::as_str),
            now.to_string()
        ],
    )?;
    Ok(id)
}

/// A task that is made from a branch.
pub(super) struct NewThread<'text> {
    pub(super) machine_id: &'text str,
    pub(super) title: &'text str,
    pub(super) project: &'text str,
    pub(super) branch: BranchKey<'text>,
    /// When the work began.
    pub(super) began_at: Instant,
}

impl NewThread<'_> {
    /// Stores the task, and gives its id. One that no reader would take is refused.
    pub(super) fn store(&self, store: &Connection, now: Instant) -> Result<String, StoreFailure> {
        let (id, key) = (new_id(), self.branch.to_string());
        stored_only_if(
            is_named(self.machine_id, work_link::MAX_KEY)
                && is_named(self.title, MAX_TITLE)
                && is_named(self.project, MAX_TITLE)
                && is_named(&key, work_link::MAX_KEY),
        )?;
        store
            .prepare_cached(
                "INSERT INTO work_threads (
                   thread_id, machine_id, title, project_label, intent, origin, origin_key, follow_state,
                   follow_revision, created_at, updated_at, last_activity_at
                 ) VALUES (?1, ?2, ?3, ?4, 'change', 'session', ?5, 'following', 1, ?6, ?7, ?7)",
            )?
            .execute(params![
                id,
                self.machine_id,
                self.title,
                self.project,
                key,
                self.began_at.to_string(),
                now.to_string()
            ])?;
        Ok(id)
    }
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}
