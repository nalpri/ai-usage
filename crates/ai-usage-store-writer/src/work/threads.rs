//! What the engine adds to the stored tasks of Work, which the schema calls threads.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::work_link;
use ai_usage_domain::work_thread::{
    EventKind, FollowState, LinkKind, LinkProvenance, MAX_LINKS, MAX_TITLE, TaskIntent, TaskOrigin,
};
use ai_usage_store::work::threads::OPERATION;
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
    // GitHub tells no capitals of a repository apart, and those of a branch it does.
    let (origin, link) = match linked {
        Linked::PullRequest(_) => ("lower(origin_key)", "lower(link_key)"),
        Linked::Branch(_) => (
            "origin_key",
            "lower(substr(link_key, 1, instr(link_key, '@') - 1)) || substr(link_key, instr(link_key, '@'))",
        ),
        Linked::JiraIssue(_) | Linked::Session(_) => ("origin_key", "link_key"),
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
    pub(super) const fn kind_and_key(self) -> (LinkKind, &'key str) {
        match self {
            Self::Branch(key) => (LinkKind::Branch, key),
            Self::JiraIssue(key) => (LinkKind::JiraIssue, key),
            Self::PullRequest(key) => (LinkKind::PullRequest, key),
            Self::Session(key) => (LinkKind::Session, key),
        }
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
            kind.as_str(),
            key,
            provenance.as_str(),
            at.to_string()
        ])?;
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
    /// What it waited for is there, so that it is followed again.
    WaitedLongEnough {
        key: &'text str,
        reason: &'text str,
    },
}

pub(super) fn note(store: &Connection, thread: &str, happened: Happened<'_>, at: Instant) -> Result<(), StoreFailure> {
    /// As every version reads it. The members are in the order of their names.
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Event<'text> {
        acknowledged_remainders: [&'text str; 0],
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
    let (kind, link_key, reason) = match happened {
        Happened::Created { reason } => (EventKind::Created, None, reason),
        Happened::Linked { key, reason } => (EventKind::LinkAdded, Some(key), reason),
        Happened::WaitedLongEnough { key, reason } => (EventKind::WaitSatisfied, Some(key), Some(reason)),
    };
    let (from_state, to_state) = match happened {
        Happened::Created { .. } => (None, Some(FollowState::Following)),
        Happened::Linked { .. } => (None, None),
        Happened::WaitedLongEnough { .. } => (Some(FollowState::Waiting), Some(FollowState::Following)),
    };
    let event = serde_json::to_string(&Event {
        acknowledged_remainders: [],
        at,
        event_id: &id,
        from_state,
        kind,
        link_key,
        reason,
        thread_id: thread,
        to_state,
    })
    .map_err(|error| StoreFailure::corrupt(format!("An event of a work thread cannot be written: {error}")))?;
    store
        .prepare_cached("INSERT INTO work_thread_events (event_id, thread_id, at, event_json) VALUES (?, ?, ?, ?)")?
        .execute(params![id, thread, at.to_string(), event])?;
    Ok(())
}

/// Notes that something happened to the task, as the last thing that did.
pub(super) fn touch(store: &Connection, thread: &str, now: Instant) -> Result<(), StoreFailure> {
    store
        .prepare_cached(
            "UPDATE work_threads SET updated_at = ?2, last_activity_at = MAX(last_activity_at, ?2) WHERE thread_id = ?1",
        )?
        .execute([thread, &now.to_string()])?;
    Ok(())
}

/// A task that is made from something.
pub(super) struct NewThread<'text> {
    pub(super) machine_id: &'text str,
    pub(super) title: &'text str,
    pub(super) project: &'text str,
    pub(super) intent: TaskIntent,
    /// A branch that a Session worked on, or a pull request.
    pub(super) origin: Linked<'text>,
    /// When the work began.
    pub(super) began_at: Instant,
}

impl NewThread<'_> {
    /// Stores the task, and gives its id. One that no reader would take is refused.
    pub(super) fn store(&self, store: &Connection, now: Instant) -> Result<String, StoreFailure> {
        let (id, (kind, key)) = (new_id(), self.origin.kind_and_key());
        let origin = match kind {
            LinkKind::Branch | LinkKind::Session => TaskOrigin::Session,
            LinkKind::JiraIssue => TaskOrigin::JiraIssue,
            LinkKind::PullRequest => TaskOrigin::PullRequest,
        };
        let is_sound = is_named(self.machine_id, work_link::MAX_KEY)
            && is_named(self.title, MAX_TITLE)
            && is_named(self.project, MAX_TITLE)
            && is_named(key, work_link::MAX_KEY);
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
                   thread_id, machine_id, title, project_label, intent, origin, origin_key, follow_state,
                   follow_revision, created_at, updated_at, last_activity_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'following', 1, ?8, ?9, ?9)",
            )?
            .execute(params![
                id,
                self.machine_id,
                self.title,
                self.project,
                self.intent.as_str(),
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
