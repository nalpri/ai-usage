//! What the database of Codex knows of a Session and its history file does not say.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_domain::instant::Instant;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags, Row};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::Reading;
use super::fields::{instant_of_seconds, is_name, some_text};
use super::origin::{Subagent, reviewed_session};
use super::session::{CodexSession, SubagentKind, UNNAMED_MODEL};
use crate::foreign_database::beside;
use crate::input::{HistoryError, HistoryFault, database_path, go_on};
use crate::session_label::{derived_label, is_usable};

/// Codex writes while others read. It never holds the database for long.
const BUSY_TIMEOUT: Duration = Duration::from_secs(1);
const EDGES: &str = "SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges";
const THREADS: &str =
    "SELECT id, cwd, first_user_message, source, thread_source, model, created_at, updated_at FROM threads";

#[derive(Default)]
struct Thread {
    parent: Option<String>,
    subagent: Option<SubagentKind>,
    agent_name: Option<String>,
    thread_source: Option<String>,
    directory: Option<String>,
    model: Option<String>,
    reviewed: Option<String>,
    title: Option<String>,
    start: Option<Instant>,
    end: Option<Instant>,
}

/// Completes the Sessions with their threads, all of them or none, and tells why none.
pub(super) fn complete(
    readings: &mut [Reading],
    databases: &[PathBuf],
    cancellation: &CancellationToken,
) -> Option<HistoryError> {
    let threads = match databases.iter().find(|path| path.exists()) {
        Some(path) => threads_of(readings, path, cancellation).map_err(|fault| fault.at(path)),
        None => Ok(HashMap::new()),
    };
    let failure = match threads {
        Ok(threads) => {
            for (index, thread) in threads {
                if let Some(reading) = readings.get_mut(index) {
                    thread.complete(&mut reading.session);
                }
            }
            None
        }
        Err(failure) => Some(failure),
    };
    for Reading { session, .. } in readings {
        if session.id.is_some() && session.parent == session.id {
            session.parent = None;
        }
    }
    failure
}

/// The threads by the place of the Session that each belongs to. Of two with one id, the last one.
fn threads_of(
    readings: &[Reading],
    path: &Path,
    cancellation: &CancellationToken,
) -> Result<HashMap<usize, Thread>, HistoryFault> {
    let mut places: HashMap<&str, Vec<usize>> = HashMap::new();
    for (index, reading) in readings.iter().enumerate() {
        if let Some(id) = &reading.session.id {
            places.entry(id).or_default().push(index);
        }
    }
    let mut connection = open(path)?;
    let transaction = connection.transaction()?;
    let parents = parents_of(&transaction, cancellation)?;
    let mut statement = transaction.prepare(THREADS)?;
    let mut rows = statement.query(())?;
    let mut threads = HashMap::new();
    while let Some(row) = rows.next()? {
        go_on(cancellation)?;
        let Some(id) = text_of(row, 0)? else {
            continue;
        };
        for index in places.get(id.as_str()).into_iter().flatten() {
            if let Some(reading) = readings.get(*index) {
                let thread = Thread::read(row, parents.get(&id), &reading.session)?;
                threads.insert(*index, thread);
            }
        }
    }
    Ok(threads)
}

fn open(path: &Path) -> Result<Connection, HistoryFault> {
    if !path.symlink_metadata()?.is_file() {
        return Err(HistoryFault::NotAFile);
    }
    let path = database_path(path)?;
    for ending in ["-wal", "-journal"] {
        beside(&path, ending)?;
    }
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    connection.pragma_update(None, "temp_store", "MEMORY")?;
    Ok(connection)
}

/// The parent of each thread that has exactly one.
fn parents_of(
    connection: &Connection,
    cancellation: &CancellationToken,
) -> Result<HashMap<String, String>, HistoryFault> {
    let mut parents = HashMap::new();
    let mut doubtful = HashSet::new();
    let mut statement = connection.prepare(EDGES)?;
    let mut rows = statement.query(())?;
    while let Some(row) = rows.next()? {
        go_on(cancellation)?;
        let (Some(parent), Some(child)) = (text_of(row, 0)?, text_of(row, 1)?) else {
            continue;
        };
        if parents.get(&child).is_some_and(|other| *other != parent) {
            doubtful.insert(child);
        } else {
            parents.insert(child, parent);
        }
    }
    parents.retain(|child, _| !doubtful.contains(child));
    Ok(parents)
}

/// A text with something in it. A column of another type holds none.
fn text_of(row: &Row<'_>, column: usize) -> Result<Option<String>, rusqlite::Error> {
    let ValueRef::Text(text) = row.get_ref(column)? else {
        return Ok(None);
    };
    Ok(some_text(&String::from_utf8_lossy(text)).map(str::to_owned))
}

fn date_of(row: &Row<'_>, column: usize) -> Result<Option<Instant>, rusqlite::Error> {
    let seconds = match row.get_ref(column)? {
        ValueRef::Integer(seconds) => Value::from(seconds),
        ValueRef::Real(seconds) => Value::from(seconds),
        ValueRef::Null | ValueRef::Text(_) | ValueRef::Blob(_) => Value::Null,
    };
    Ok(instant_of_seconds(Some(&seconds)))
}

impl Thread {
    fn read(row: &Row<'_>, parent: Option<&String>, session: &CodexSession) -> Result<Self, rusqlite::Error> {
        let source = text_of(row, 3)?.map(Value::from);
        let subagent = Subagent::read(source.as_ref());
        let kind = subagent.as_ref().map(|subagent| subagent.kind);
        // The first message can be long, and most Sessions have what is made of it.
        let is_review = session.subagent.or(kind) == Some(SubagentKind::Guardian) && session.reviewed.is_none();
        let request = if is_review || session.title.is_none() {
            text_of(row, 2)?
        } else {
            None
        };
        let request = request.as_deref();
        Ok(Self {
            parent: parent.cloned(),
            subagent: kind,
            agent_name: subagent.and_then(|subagent| subagent.name),
            thread_source: text_of(row, 4)?,
            directory: text_of(row, 1)?,
            model: text_of(row, 5)?.filter(|model| is_name(model)),
            reviewed: request
                .filter(|_| is_review)
                .and_then(reviewed_session)
                .map(str::to_owned),
            title: request.filter(|request| is_usable(request)).and_then(derived_label),
            start: date_of(row, 6)?,
            end: date_of(row, 7)?,
        })
    }

    /// What the file says stays.
    fn complete(self, session: &mut CodexSession) {
        fn fill<Fact>(known: &mut Option<Fact>, fact: Option<Fact>) {
            if known.is_none() {
                *known = fact;
            }
        }
        fill(&mut session.parent, self.parent);
        fill(&mut session.subagent, self.subagent);
        fill(&mut session.agent_name, self.agent_name);
        fill(&mut session.thread_source, self.thread_source);
        fill(&mut session.directory, self.directory);
        fill(&mut session.reviewed, self.reviewed);
        fill(&mut session.title, self.title);
        fill(&mut session.start, self.start);
        fill(&mut session.end, self.end);
        if session.model == UNNAMED_MODEL
            && let Some(model) = self.model
        {
            let phases = session.phases.iter_mut().map(|phase| &mut phase.model);
            for name in session.models.iter_mut().chain(phases) {
                if name == UNNAMED_MODEL {
                    name.clone_from(&model);
                }
            }
            session.model = model;
        }
    }
}

/// One snapshot for the target, its ancestors and its children. A failed query invalidates later lookups.
pub(super) enum Metadata {
    Missing,
    Failed,
    Open(Connection),
}

impl Metadata {
    pub(super) fn read(databases: &[PathBuf], cancel: &CancellationToken) -> Self {
        let Some(path) = databases.iter().find(|p| p.exists()) else {
            return Self::Missing;
        };
        let Ok(mut connection) = open(path) else {
            return Self::Failed;
        };
        let token = cancel.clone();
        if connection
            .progress_handler(1000, Some(move || token.is_cancelled()))
            .is_err()
        {
            return Self::Failed;
        }
        if connection.execute_batch("BEGIN").is_err() {
            return Self::Failed;
        }
        Self::Open(connection)
    }

    pub(super) fn merge(&mut self, session: &mut CodexSession) {
        if let Self::Open(db) = self
            && let Some(id) = &session.id
        {
            match lookup(db, id, session, true) {
                Ok(Some(thread)) => thread.complete(session),
                Ok(None) => {}
                Err(_) => *self = Self::Failed,
            }
        }
        if session.parent == session.id {
            session.parent = None;
        }
    }
}

fn lookup(db: &Connection, id: &str, session: &CodexSession, parent: bool) -> rusqlite::Result<Option<Thread>> {
    let mut statement = db.prepare_cached(&format!("{THREADS} WHERE id = ? LIMIT 2"))?;
    let mut rows = statement.query([id])?;
    let Some(row) = rows.next()? else { return Ok(None) };
    let mut thread = Thread::read(row, None, session)?;
    if rows.next()?.is_some() {
        return Ok(None);
    }
    if parent {
        let mut edges = db.prepare_cached(
            "SELECT DISTINCT parent_thread_id FROM thread_spawn_edges WHERE child_thread_id = ? LIMIT 2",
        )?;
        let mut parents = edges.query([id])?;
        while let Some(row) = parents.next()? {
            if let Some(id) = text_of(row, 0)?
                && thread.parent.replace(id.clone()).is_some_and(|prior| prior != id)
            {
                thread.parent = None;
                break;
            }
        }
    }
    Ok(Some(thread))
}

pub(super) fn children(db: &Connection, id: &str) -> Result<Vec<(String, Option<String>)>, HistoryFault> {
    let mut query =
        db.prepare("SELECT DISTINCT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id = ? LIMIT 513")?;
    let mut rows = query.query([id])?;
    let mut nicknames = HashMap::new();
    let mut children = Vec::new();
    while let Some(row) = rows.next()? {
        let ValueRef::Text(raw) = row.get_ref(0)? else { continue };
        let raw = String::from_utf8_lossy(raw);
        // Thread lookups use the recorded key. Links are deduplicated after trimming.
        if !raw.is_empty() && nicknames.len() < 512 && !nicknames.contains_key(raw.as_ref()) {
            let name = lookup(db, &raw, &CodexSession::default(), false)?.and_then(|thread| thread.agent_name);
            nicknames.insert(raw.to_string(), name);
        }
        if let Some(key) = some_text(&raw)
            && key != id
            && !children.iter().any(|seen| seen == key)
        {
            children.push(key.to_owned());
        }
    }
    let mut links: Vec<_> = children
        .into_iter()
        .map(|key| {
            let label = nicknames.remove(&key).flatten();
            (key, label)
        })
        .collect();
    let order = ai_usage_domain::text_order::TextOrder::new()?;
    links.sort_by(|a, b| order.compare(&a.0, &b.0));
    Ok(links)
}
