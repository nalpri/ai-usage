//! The stored tasks of Work, which the schema calls threads: what is read of one, and what is added to it.
//!
//! A task is judged whole, as every reader judges it. One that breaks a rule stops the write it is needed for: the
//! operator wrote it, so it is neither guessed nor passed over.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::work_link::{self, jira_issues_in};
use ai_usage_platform::time_zone;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension as _, Row, params};
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

/// The links a task can have.
pub(super) const MAX_LINKS: u64 = 64;
/// What the application calls the operation that breaks a rule of a task, whatever it was part of.
const OPERATION: &str = "work-thread";
/// The UTF-16 units of the title of a task, and of its project.
pub(super) const MAX_TITLE: usize = 200;

const MAX_NOTE: usize = 2000;
const MAX_OBJECTIVE: usize = 512;
const MAX_REASON: usize = 512;
const MAX_WAITING_FOR: usize = 256;
/// The largest whole number that JavaScript tells from the next one.
const LARGEST_INTEGER: i64 = 9_007_199_254_740_991;

/// A task that is stored.
#[derive(Clone, Debug)]
pub(super) struct Thread {
    pub(super) id: String,
    pub(super) machine_id: String,
    pub(super) is_done: bool,
    /// It counts what the operator and the engine did about its state.
    pub(super) revision: i64,
    /// What it waits for, while it waits for something that the engine sees.
    pub(super) wait: Option<Wait>,
}

/// What a task waits for.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Wait {
    pub(super) kind: WaitKind,
    /// What it is linked to, as the operator chose it.
    pub(super) key: String,
    pub(super) since: Instant,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum WaitKind {
    JiraUpdate,
    PullRequestReview,
}

impl WaitKind {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::JiraUpdate => "jira-update",
            Self::PullRequestReview => "pull-request-review",
        }
    }
}

impl Thread {
    pub(super) fn read(store: &Connection, id: &str) -> Result<Option<Self>, StoreFailure> {
        store
            .prepare_cached("SELECT * FROM work_threads WHERE thread_id = ?")?
            .query_row([id], |row| Ok(Self::of_row(row)))
            .optional()?
            .transpose()
    }

    /// The task that answers for the one with this id: itself, or the one it is combined into.
    pub(super) fn answering_for(store: &Connection, id: &str) -> Result<Self, StoreFailure> {
        let thread = Self::read(store, id)?.ok_or_else(|| refused("PR task"))?;
        thread.or_kept(store)
    }

    pub(super) fn or_kept(self, store: &Connection) -> Result<Self, StoreFailure> {
        let Some(kept) = kept_id(store, &self.id)? else {
            return Ok(self);
        };
        Ok(Self::read(store, &kept)?.unwrap_or(self))
    }

    pub(super) fn of_row(row: &Row<'_>) -> Result<Self, StoreFailure> {
        let columns = Columns {
            row,
            zone: time_zone::of_host(),
        };
        let (id, state) = (columns.text("thread_id", 36)?, columns.text("follow_state", 9)?);
        let machine_id = columns.text("machine_id", work_link::MAX_KEY)?;
        let ValueRef::Integer(revision @ 1..=LARGEST_INTEGER) = columns.get("follow_revision")? else {
            return Err(refused("row"));
        };
        let is_judged = is_id(&id)
            && columns.is_instant("created_at")?
            && columns.is_instant("updated_at")?
            && !machine_id.is_empty()
            && columns.is_named("title", MAX_TITLE)?
            && ["following", "waiting", "done"].contains(&state.as_str())
            && (columns.is_null("done_at")? || columns.is_instant("done_at")?)
            && columns.is_named_or_null("done_reason", MAX_REASON)?
            && columns.is_named_or_null("note", MAX_NOTE)?
            && columns.is_named_or_null("objective", MAX_OBJECTIVE)?
            && columns.is_named_or_null("origin_key", work_link::MAX_KEY)?
            && columns.is_named_or_null("project_label", MAX_TITLE)?
            && columns.is_named_or_null("waiting_for", MAX_WAITING_FOR)?;
        let wait = if columns.is_null("waiting_on_json")? {
            None
        } else {
            Some(columns.wait("waiting_on_json")?)
        };
        // The schema checks the rest: the words of the intent and of the origin, and which column needs which.
        if !is_judged {
            return Err(refused("row"));
        }
        Ok(Self {
            id,
            machine_id,
            is_done: state == "done",
            revision,
            wait: wait.filter(|_| state == "waiting"),
        })
    }
}

/// The stored columns of one task.
struct Columns<'row, 'statement> {
    row: &'row Row<'statement>,
    zone: TimeZone,
}

impl<'row> Columns<'row, '_> {
    fn get(&self, column: &str) -> Result<ValueRef<'row>, StoreFailure> {
        Ok(self.row.get_ref(column)?)
    }

    fn is_null(&self, column: &str) -> Result<bool, StoreFailure> {
        Ok(self.get(column)? == ValueRef::Null)
    }

    /// The text of a column, or none that a rule takes.
    fn text(&self, column: &str, most: usize) -> Result<String, StoreFailure> {
        let ValueRef::Text(text) = self.get(column)? else {
            return Ok(String::new());
        };
        let text = String::from_utf8_lossy(text);
        Ok(if is_named(&text, most) {
            text.into_owned()
        } else {
            String::new()
        })
    }

    fn is_named(&self, column: &str, most: usize) -> Result<bool, StoreFailure> {
        Ok(!self.text(column, most)?.is_empty())
    }

    fn is_named_or_null(&self, column: &str, most: usize) -> Result<bool, StoreFailure> {
        Ok(self.is_null(column)? || self.is_named(column, most)?)
    }

    fn is_instant(&self, column: &str) -> Result<bool, StoreFailure> {
        let ValueRef::Text(text) = self.get(column)? else {
            return Ok(false);
        };
        Ok(instant_ms_in(&String::from_utf8_lossy(text), &self.zone).is_some())
    }

    /// What a task waits for: an update of something it is linked to.
    fn wait(&self, column: &str) -> Result<Wait, StoreFailure> {
        let ValueRef::Text(text) = self.get(column)? else {
            return Err(refused(column));
        };
        let value = json_input::from_str::<Value>(&String::from_utf8_lossy(text)).ok();
        let value = value.filter(|value| !value.is_null()).ok_or_else(|| refused(column))?;
        let wait = || {
            let members = value.as_object().filter(|members| members.len() == 3)?;
            let of = |name: &str| members.get(name).and_then(Value::as_str);
            let kind = match of("kind")? {
                "jira-update" => WaitKind::JiraUpdate,
                "pull-request-review" => WaitKind::PullRequestReview,
                _ => return None,
            };
            Some(Wait {
                kind,
                key: of("linkKey")
                    .filter(|key| is_named(key, work_link::MAX_KEY))?
                    .to_owned(),
                since: instant_ms_in(of("since")?, &self.zone).and_then(Instant::from_ms)?,
            })
        };
        wait().ok_or_else(|| refused("row"))
    }
}

pub(super) fn refused(what: &str) -> StoreFailure {
    broken(StoreErrorReason::Corrupt, format!("Invalid stored work thread {what}"))
}

pub(super) fn broken(reason: StoreErrorReason, message: String) -> StoreFailure {
    StoreFailure::Stated {
        reason,
        message,
        operation: Some(OPERATION),
    }
}

/// Whether a text says something, and is not too long.
fn is_named(text: &str, most: usize) -> bool {
    !trimmed(text).is_empty() && !is_longer(text, most)
}

fn is_id(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

/// The task that another one is combined into, while it is.
pub(super) fn kept_id(store: &Connection, id: &str) -> Result<Option<String>, StoreFailure> {
    let mut kept = store.prepare_cached(
        "SELECT kept_thread_id FROM work_thread_combinations WHERE member_thread_id = ? AND separated_at IS NULL",
    )?;
    Ok(kept.query_row([id], |row| row.get(0)).optional()?)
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
    Ok(known.query_row([key, kind], |row| row.get(0))?)
}

/// Whether the task can have another link.
pub(super) fn has_room(store: &Connection, id: &str) -> Result<bool, StoreFailure> {
    Ok(link_count(store, id)? < MAX_LINKS)
}

/// The links that a task has now.
pub(super) fn link_count(store: &Connection, id: &str) -> Result<u64, StoreFailure> {
    let mut links =
        store.prepare_cached("SELECT COUNT(*) FROM work_thread_links WHERE thread_id = ? AND detached_at IS NULL")?;
    Ok(links.query_row([id], |row| row.get(0))?)
}

/// Why a task has a link.
#[derive(Clone, Copy)]
pub(super) enum Provenance {
    /// The task was made from it.
    Origin,
    /// A source names it.
    Declared,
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
    pub(super) const fn kind_and_key(self) -> (&'static str, &'key str) {
        match self {
            Self::Branch(key) => ("branch", key),
            Self::JiraIssue(key) => ("jira-issue", key),
            Self::PullRequest(key) => ("pull-request", key),
            Self::Session(key) => ("session", key),
        }
    }
}

pub(super) fn link(
    store: &Connection,
    thread: &str,
    linked: Linked<'_>,
    provenance: Provenance,
    at: Instant,
) -> Result<(), StoreFailure> {
    let (kind, key) = linked.kind_and_key();
    let provenance = match provenance {
        Provenance::Origin => "origin",
        Provenance::Declared => "declared",
    };
    store
        .prepare_cached(
            "INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )?
        .execute(params![new_id(), thread, kind, key, provenance, at.to_string()])?;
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
        from_state: Option<&'text str>,
        kind: &'text str,
        link_key: Option<&'text str>,
        reason: Option<&'text str>,
        thread_id: &'text str,
        to_state: Option<&'text str>,
    }
    let id = new_id();
    let (kind, link_key, reason) = match happened {
        Happened::Created { reason } => ("created", None, reason),
        Happened::Linked { key, reason } => ("link-added", Some(key), reason),
        Happened::WaitedLongEnough { key, reason } => ("wait-satisfied", Some(key), Some(reason)),
    };
    let (from_state, to_state) = match happened {
        Happened::Created { .. } => (None, Some("following")),
        Happened::Linked { .. } => (None, None),
        Happened::WaitedLongEnough { .. } => (Some("waiting"), Some("following")),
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

/// What the operator has to do with a task.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Intent {
    /// It is the operator's own work.
    Change,
    /// Others work on it, and the operator is asked what to think of it.
    Review,
}

/// A task that is made from something.
pub(super) struct NewThread<'text> {
    pub(super) machine_id: &'text str,
    pub(super) title: &'text str,
    pub(super) project: &'text str,
    pub(super) intent: Intent,
    /// A branch that a Session worked on, or a pull request.
    pub(super) origin: Linked<'text>,
    /// When the work began.
    pub(super) began_at: Instant,
}

impl NewThread<'_> {
    /// Stores the task, and gives its id. One that no reader would take is refused.
    pub(super) fn store(&self, store: &Connection, now: Instant) -> Result<String, StoreFailure> {
        let (id, (kind, key)) = (new_id(), self.origin.kind_and_key());
        let origin = if kind == "branch" { "session" } else { kind };
        let intent = match self.intent {
            Intent::Change => "change",
            Intent::Review => "review",
        };
        let is_sound = is_named(self.machine_id, work_link::MAX_KEY)
            && is_named(self.title, MAX_TITLE)
            && is_named(self.project, MAX_TITLE)
            && is_named(key, work_link::MAX_KEY);
        if !is_sound {
            let message = "Invalid new work thread".to_owned();
            return Err(broken(StoreErrorReason::InvalidInput, message));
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
                intent,
                origin,
                key,
                self.began_at.to_string(),
                now.to_string()
            ])?;
        Ok(id)
    }
}

/// The tasks that follow an issue of Jira.
#[derive(Default)]
pub(super) struct Followers {
    /// Those that are followed or wait.
    pub(super) open: Vec<Thread>,
    /// Whether one was ended. What comes later neither opens it again nor joins it.
    pub(super) has_done: bool,
}

impl Followers {
    /// Those made from the issue, those with a link to it, and those of a change whose pull request comes from a branch
    /// with its key. A review counts by its link only: what others work on is its context. A combination answers with the
    /// task it is kept in, and a link that was detached from one of its tasks holds for all of them.
    pub(super) fn of_issue(store: &Connection, machine_id: &str, issue: &str, key: &str) -> Result<Self, StoreFailure> {
        let mut found: Vec<Thread> = Vec::new();
        let mut add = |thread: Thread| {
            if !found.iter().any(|known| known.id == thread.id) {
                found.push(thread);
            }
        };
        let mut linked = store.prepare_cached(
            "SELECT * FROM work_threads thread WHERE machine_id = ?1 AND (origin_key = ?2 OR EXISTS (
               SELECT 1 FROM work_thread_links link WHERE link.thread_id = thread.thread_id
                 AND link.kind = 'jira-issue' AND link.link_key = ?2 AND link.detached_at IS NULL
             ))",
        )?;
        let mut rows = linked.query([machine_id, key])?;
        while let Some(row) = rows.next()? {
            add(Thread::of_row(row)?);
        }
        let mut proposed = store.prepare_cached(
            "WITH latest AS (
               SELECT lower(host) || '/' || lower(repository) || '#' || number AS link_key, head_ref,
                 ROW_NUMBER() OVER (
                   PARTITION BY lower(host), lower(repository), number ORDER BY observed_at DESC, id DESC
                 ) AS rank
               FROM pull_request_observations WHERE machine_id = ?1 AND outcome = 'observed'
             )
             SELECT thread.*, latest.head_ref AS routed_head_ref FROM work_threads thread
             JOIN work_thread_links link
               ON link.thread_id = thread.thread_id AND link.kind = 'pull-request' AND link.detached_at IS NULL
             JOIN latest ON latest.link_key = lower(link.link_key) AND latest.rank = 1
             WHERE thread.machine_id = ?1 AND (thread.intent IS NULL OR thread.intent != 'review')
               AND latest.head_ref LIKE '%' || ?2 || '%'",
        )?;
        let mut rows = proposed.query([machine_id, issue])?;
        while let Some(row) = rows.next()? {
            let head: Option<String> = row.get("routed_head_ref")?;
            if head.is_some_and(|head| jira_issues_in(&head).contains(&issue)) {
                add(Thread::of_row(row)?);
            }
        }
        let mut refusals = store.prepare_cached(
            "SELECT DISTINCT thread_id FROM work_thread_links
             WHERE kind = 'jira-issue' AND link_key = ? AND detached_at IS NOT NULL",
        )?;
        let mut refused = Vec::new();
        for id in refusals.query_map([key], |row| row.get::<_, String>(0))? {
            let id = id?;
            refused.push(kept_id(store, &id)?.unwrap_or(id));
        }
        let mut followers = Self::default();
        for thread in found {
            let thread = thread.or_kept(store)?;
            if refused.contains(&thread.id) {
                continue;
            }
            if thread.is_done {
                followers.has_done = true;
            } else if !followers.open.iter().any(|known| known.id == thread.id) {
                followers.open.push(thread);
            }
        }
        Ok(followers)
    }
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

/// What the tasks in progress are linked to.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum OpenLinks {
    /// The issues of the site that `acli` is signed in to.
    JiraIssues,
    PullRequests,
    /// Without those that the last look found merged, once everything that happened to them is known: nothing changes there
    /// any more. One stays while a task still waits for its review from before the merge.
    PullRequestsToRead,
}

/// The keys of what the tasks in progress of this machine are linked to, each once, the latest link first and at most this
/// many, and whether there are more. Those of pull requests are in lower case. A task that is combined into another one
/// counts as that one.
pub(crate) fn open_link_keys(
    store: &Connection,
    machine_id: &str,
    links: OpenLinks,
    most: usize,
) -> Result<(Vec<String>, bool), StoreFailure> {
    let is_pull_request = links != OpenLinks::JiraIssues;
    let key = if is_pull_request {
        "lower(link.link_key)"
    } else {
        "link.link_key"
    };
    let which = match links {
        OpenLinks::JiraIssues => "link.kind = 'jira-issue' AND instr(link.link_key, 'jira:default/') = 1",
        OpenLinks::PullRequests => "link.kind = 'pull-request'",
        OpenLinks::PullRequestsToRead => {
            "link.kind = 'pull-request' AND NOT EXISTS (
               SELECT 1 FROM latest WHERE latest.link_key = lower(link.link_key)
                 AND latest.rank = 1 AND latest.outcome = 'observed' AND latest.state = 'MERGED'
                 AND latest.history IS NOT NULL
                 AND NOT coalesce(thread.follow_state = 'waiting'
                   AND json_extract(thread.waiting_on_json, '$.kind') = 'pull-request-review'
                   AND lower(json_extract(thread.waiting_on_json, '$.linkKey')) = lower(link.link_key)
                   AND latest.merged_at > json_extract(thread.waiting_on_json, '$.since'), 0)
             )"
        }
    };
    let mut statement = store.prepare(&format!(
        "WITH latest AS MATERIALIZED (
           SELECT lower(host) || '/' || lower(repository) || '#' || number AS link_key, outcome, state, merged_at,
             history, ROW_NUMBER() OVER (
               PARTITION BY lower(host), lower(repository), number ORDER BY observed_at DESC, id DESC) AS rank
           FROM pull_request_observations WHERE machine_id = ?1
         )
         SELECT * FROM (
           SELECT link.*, ROW_NUMBER() OVER (
             PARTITION BY {key} ORDER BY link.created_at DESC, link.link_id) AS rank
           FROM work_thread_links link
           LEFT JOIN work_thread_combinations combination
             ON combination.member_thread_id = link.thread_id AND combination.separated_at IS NULL
           JOIN work_threads thread ON thread.thread_id = COALESCE(combination.kept_thread_id, link.thread_id)
           WHERE thread.machine_id = ?1 AND thread.follow_state != 'done'
             AND link.detached_at IS NULL AND {which}
         ) WHERE rank = 1 ORDER BY created_at DESC, link_id LIMIT ?2"
    ))?;
    let mut rows = statement.query(params![machine_id, most + 1])?;
    let mut keys = Vec::new();
    while let Some(row) = rows.next()? {
        if keys.len() == most {
            return Ok((keys, true));
        }
        let columns = Columns {
            row,
            zone: time_zone::of_host(),
        };
        let mut key = columns.text("link_key", work_link::MAX_KEY)?;
        if is_pull_request {
            key.make_ascii_lowercase();
        }
        let is_key = if is_pull_request {
            work_link::is_pull_request_key
        } else {
            work_link::is_jira_issue_key
        };
        let is_judged = is_key(&key)
            && is_id(&columns.text("link_id", 36)?)
            && is_id(&columns.text("thread_id", 36)?)
            && columns.is_instant("created_at")?;
        // The schema checks why there is a link.
        if !is_judged {
            return Err(refused("link"));
        }
        keys.push(key);
    }
    Ok((keys, false))
}
