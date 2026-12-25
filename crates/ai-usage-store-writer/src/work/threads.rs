//! What the engine adds to the stored tasks of Work, which the schema calls threads.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::work_link;
use ai_usage_domain::work_thread::{
    EventKind, FollowState, LARGEST_REVISION, LinkKind, LinkProvenance, MAX_LINKS, MAX_OBJECTIVE, MAX_TITLE,
    TaskIntent, TaskOrigin, WorkThread,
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

/// Whether a task was made from it, or is linked to it, or was until somebody detached it.
pub(super) fn is_known(store: &Connection, linked: Linked<'_>) -> Result<bool, StoreFailure> {
    let (kind, key) = linked.kind_and_key();
    let link = comparable(kind);
    // The one of a branch is always stored in the spelling that compares.
    let origin = match kind {
        LinkKind::PullRequest => "lower(origin_key)",
        LinkKind::Branch | LinkKind::JiraIssue | LinkKind::Session => "origin_key",
    };
    let mut known = store.prepare_cached(&format!(
        "SELECT EXISTS (SELECT 1 FROM work_threads WHERE {origin} = ?1)
           OR EXISTS (SELECT 1 FROM work_thread_links WHERE kind = ?2 AND {link} = ?1)",
    ))?;
    Ok(known.query_row([key, kind.as_str()], |row| row.get(0))?)
}

/// Whether the task can have another link.
pub(super) fn has_room(store: &Connection, id: &str) -> Result<bool, StoreFailure> {
    Ok(link_count(store, id)? < MAX_LINKS)
}

/// The links that a task has now.
pub(super) fn link_count(store: &Connection, id: &str) -> Result<usize, StoreFailure> {
    let mut links =
        store.prepare_cached("SELECT COUNT(*) FROM work_thread_links WHERE thread_id = ? AND detached_at IS NULL")?;
    Ok(links.query_row([id], |row| row.get(0))?)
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

    pub(super) const fn kind_and_key(self) -> (LinkKind, &'key str) {
        match self {
            Self::Branch(key) => (LinkKind::Branch, key),
            Self::JiraIssue(key) => (LinkKind::JiraIssue, key),
            Self::PullRequest(key) => (LinkKind::PullRequest, key),
            Self::Session(key) => (LinkKind::Session, key),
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

/// Links something to a task. The key is stored as links compare it, however it was found.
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
            kind.as_str(),
            work_link::canonical(kind, key),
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
        params![new_id(), thread, kind.as_str(), key, LinkProvenance::User.as_str(), at],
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
    /// What it waited for is there, so that it is followed again.
    WaitedLongEnough {
        key: &'text str,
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
        Happened::WaitedLongEnough { key, reason } => Event {
            from_state: Some(FollowState::Waiting),
            to_state: Some(FollowState::Following),
            ..of(EventKind::WaitSatisfied, Some(key), Some(reason))
        },
    };
    let event = serde_json::to_string(&event)
        .map_err(|error| StoreFailure::corrupt(format!("An event of a work thread cannot be written: {error}")))?;
    store
        .prepare_cached("INSERT INTO work_thread_events (event_id, thread_id, at, event_json) VALUES (?, ?, ?, ?)")?
        .execute(params![id, thread, at.to_string(), event])?;
    Ok(())
}

/// Writes what can change of a task, as the last thing that happened to it. Its state is always written: the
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

/// A task that somebody writes, or that is made from something.
pub(super) struct NewThread<'text> {
    pub(super) machine_id: &'text str,
    pub(super) title: &'text str,
    pub(super) objective: Option<&'text str>,
    pub(super) project: Option<&'text str>,
    pub(super) intent: Option<TaskIntent>,
    /// A branch that a Session worked on, or a pull request. Nothing, when somebody writes the task.
    pub(super) origin: Option<Linked<'text>>,
    /// When the work began.
    pub(super) began_at: Instant,
}

impl NewThread<'_> {
    /// Stores the task, and gives its id. One that no reader takes is refused, because it would hide all the others: a
    /// person can have given the machine an id that no task can have.
    pub(super) fn store(&self, store: &Connection, now: Instant) -> Result<String, StoreFailure> {
        let (id, made_from) = (new_id(), self.origin.map(Linked::kind_and_key));
        let origin = match made_from {
            None => TaskOrigin::User,
            Some((LinkKind::Branch | LinkKind::Session, _)) => TaskOrigin::Session,
            Some((LinkKind::JiraIssue, _)) => TaskOrigin::JiraIssue,
            Some((LinkKind::PullRequest, _)) => TaskOrigin::PullRequest,
        };
        let key = made_from.map(|(_, key)| key);
        let is_sound = is_named(self.machine_id, work_link::MAX_KEY)
            && is_named(self.title, MAX_TITLE)
            && self.objective.is_none_or(|text| is_named(text, MAX_OBJECTIVE))
            && self.project.is_none_or(|text| is_named(text, MAX_TITLE))
            && key.is_none_or(|key| is_named(key, work_link::MAX_KEY));
        if !is_sound {
            return Err(StoreFailure::Stated {
                reason: StoreErrorReason::InvalidInput,
                message: "Invalid new work thread".to_owned(),
                operation: Some(OPERATION),
            });
        }
        store
            .prepare_cached(
                "INSERT INTO work_threads (
                   thread_id, machine_id, title, objective, project_label, intent, origin, origin_key, follow_state,
                   follow_revision, created_at, updated_at, last_activity_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'following', 1, ?9, ?10, ?10)",
            )?
            .execute(params![
                id,
                self.machine_id,
                self.title,
                self.objective,
                self.project,
                self.intent.map(TaskIntent::as_str),
                origin.as_str(),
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
