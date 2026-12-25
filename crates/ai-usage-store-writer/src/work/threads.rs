//! What the engine adds to the stored tasks of Work, which the schema calls threads.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::work_link::{self, BranchKey};
use ai_usage_domain::work_thread::{LinkProvenance, MAX_LINKS, MAX_TITLE};
use ai_usage_store::work::threads::OPERATION;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use rusqlite::{Connection, params};
use serde::Serialize;
use uuid::Uuid;

/// Whether a text says something, and is not too long.
fn is_named(text: &str, most: usize) -> bool {
    !trimmed(text).is_empty() && !is_longer(text, most)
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
}

pub(super) fn link(
    store: &Connection,
    thread: &str,
    linked: Linked<'_>,
    provenance: LinkProvenance,
    at: Instant,
) -> Result<(), StoreFailure> {
    let (kind, key) = match linked {
        Linked::Branch(key) => ("branch", key),
        Linked::JiraIssue(key) => ("jira-issue", key),
    };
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

/// What happened to a task, for its history.
#[derive(Clone, Copy)]
pub(super) enum Happened<'text> {
    Created { reason: &'text str },
    Linked { key: &'text str, reason: &'text str },
}

pub(super) fn note(store: &Connection, thread: &str, happened: Happened<'_>, at: Instant) -> Result<(), StoreFailure> {
    /// As every version reads it. The members are in the order of their names.
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Event<'text> {
        acknowledged_remainders: [&'text str; 0],
        at: Instant,
        event_id: &'text str,
        from_state: Option<&'text str>,
        kind: &'text str,
        link_key: Option<&'text str>,
        reason: &'text str,
        thread_id: &'text str,
        to_state: Option<&'text str>,
    }
    let id = new_id();
    let (kind, link_key, to_state, reason) = match happened {
        Happened::Created { reason } => ("created", None, Some("following"), reason),
        Happened::Linked { key, reason } => ("link-added", Some(key), None, reason),
    };
    let event = serde_json::to_string(&Event {
        acknowledged_remainders: [],
        at,
        event_id: &id,
        from_state: None,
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
        let is_sound = is_named(self.machine_id, work_link::MAX_KEY)
            && is_named(self.title, MAX_TITLE)
            && is_named(self.project, MAX_TITLE)
            && is_named(&key, work_link::MAX_KEY);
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
