//! The tasks of the operator, with their links and their history.
//!
//! A task that is combined into another one is not shown by itself: the one that is kept answers for both. So what is
//! asked of a task here is asked of its members too.

pub mod candidates;

use std::sync::LazyLock;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::from_str;
use ai_usage_domain::work_link::{self, LinkKey, canonical};
use ai_usage_domain::work_thread::{
    LinkKind, MAX_ACKNOWLEDGED, MAX_EVENTS, MAX_NOTE, MAX_OBJECTIVE, MAX_REASON, MAX_TITLE, MAX_WAITING_FOR,
    TaskOrigin, ThreadEvent, ThreadLink, ThreadTab, Wait, WorkThread, is_id,
};
use ai_usage_platform::time_zone;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jiff::tz::TimeZone;
use rusqlite::{Connection, OptionalExtension as _, Params, params};
use serde::Serialize;
use serde_json::{Map, Value};

use super::record::{Record, columns, text_within};
use super::{MAX_PAGE, json_list, read};
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

/// What the application calls the operation that breaks a rule of a task, whatever it was part of.
pub const OPERATION: &str = "work-thread";
/// The projects that a list can be narrowed to.
const MAX_PROJECTS: usize = 200;
/// The bytes of a cursor.
const MAX_CURSOR: usize = 2000;
/// The roles of the Sessions that stand for themselves on a branch. The other ones were started by one of them.
pub(super) const ROOT_ROLES: &str = "('interactive', 'exec', 'unknown')";
/// The key of a Session of `work_session_branches`, there called `sb`.
pub(super) const BRANCH_SESSION: &str = "'session:' || sb.machine_id || '/' || sb.harness || '/' || sb.session_id";

/// Which tasks a list shows, and which page of it.
#[derive(Clone, Debug)]
pub struct PageQuery {
    pub tab: ThreadTab,
    pub project: Option<String>,
    /// Looked for in the title, in the keys of the links and in the titles of the linked Sessions, in any case.
    pub search: Option<String>,
    pub limit: usize,
    /// The end of the page before, of the same list.
    pub cursor: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Page {
    /// The one with the latest activity first.
    pub rows: Vec<PageRow>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug)]
pub struct PageRow {
    pub thread: WorkThread,
    pub last_activity_at: Instant,
}

/// A task that another one was combined into.
#[derive(Clone, Debug)]
pub struct Combination {
    pub kept_id: String,
    pub kept_title: String,
    pub member_id: String,
    pub member_title: String,
}

#[derive(Clone, Debug, Default)]
pub struct Events {
    /// Those of each task, the oldest one first.
    pub events: Vec<ThreadEvent>,
    /// Entries that no version can read any more.
    pub skipped: u64,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Counts {
    pub open: u64,
    pub done: u64,
}

/// The task of `alias` and those combined into it, as a list of identities.
pub(super) fn task_and_members(alias: &str) -> String {
    format!(
        "(SELECT {alias}.thread_id UNION ALL SELECT combination.member_thread_id
           FROM work_thread_combinations combination
           WHERE combination.kept_thread_id = {alias}.thread_id AND combination.separated_at IS NULL)"
    )
}

/// Whether the task of `alias` is combined into no other.
fn is_not_combined(alias: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM work_thread_combinations combination
           WHERE combination.member_thread_id = {alias}.thread_id AND combination.separated_at IS NULL)"
    )
}

/// Whether the operator did not detach the Session of `key` from the task or a member of it. One that was linked again
/// since is not detached.
pub(super) fn is_not_detached(alias: &str, key: &str) -> String {
    let threads = task_and_members(alias);
    format!(
        "NOT EXISTS (
           SELECT 1 FROM work_thread_links detached WHERE detached.kind = 'session' AND detached.detached_at IS NOT NULL
             AND detached.link_key = {key} AND detached.thread_id IN {threads}
             AND NOT EXISTS (SELECT 1 FROM work_thread_links again WHERE again.kind = 'session'
               AND again.link_key = detached.link_key AND again.detached_at IS NULL AND again.thread_id IN {threads}))"
    )
}

/// Every look at a pull request, with the key that a link to it has in lower case. They are made once: a page must not go
/// through all pull requests again for every task that has one.
const PULL_REQUESTS: &str = "pull_requests AS MATERIALIZED (
  SELECT *, lower(host || '/' || repository || '#' || number) AS link_key FROM pull_request_observations
)";

/// When each source last changed. Each one is summed up once, before the tasks are looked at: a page must not read every
/// Session again for every task.
const SOURCE_ACTIVITY: &str = "
  SELECT machine_id, kind, link_key, MAX(at) AS at FROM (
    SELECT machine_id, 'session' AS kind, 'session:' || machine_id || '/claude/' || cli_session_id AS link_key,
      last_activity_at AS at FROM claude_desktop_sessions
    UNION ALL
    SELECT d.machine_id, 'session', 'session:' || d.machine_id || '/claude/' || p.value, d.last_activity_at
      FROM claude_desktop_sessions d, json_each(d.prior_cli_session_ids_json) p
    UNION ALL
    SELECT s.machine_id, 'session',
      'session:' || s.machine_id || '/' || json_extract(s.source_row_json, '$.source.harnessKey')
        || '/' || json_extract(s.source_row_json, '$.source.sourceSessionId'),
      strftime('%Y-%m-%dT%H:%M:%fZ', s.active_time / 1000.0, 'unixepoch')
      FROM served_report_rows s JOIN served_report_current c ON c.singleton = 1 AND c.revision = s.revision
      JOIN served_report_revisions r ON r.revision = s.revision AND r.complete = 1
      WHERE s.source_authority = 'local-observed'
    UNION ALL
    SELECT machine_id, 'pull-request', lower(host || '/' || repository || '#' || number),
      MAX(COALESCE(updated_at, ''), COALESCE(merged_at, ''), COALESCE(created_at, ''), COALESCE(closed_at, ''))
      FROM pull_request_observations WHERE outcome = 'observed'
    UNION ALL
    SELECT machine_id, 'jira-issue', 'jira:default/' || issue_key, updated_at
      FROM jira_issue_observations WHERE outcome = 'observed'
  ) WHERE at IS NOT NULL AND at != '' GROUP BY machine_id, kind, link_key";

/// One member of a stored entry of the history. A text that is no JSON has none, and is counted by [`events`].
///
/// This is looser than the reading of an entry: one that no version can read still dates its task here. So a list can show
/// a later activity than the task does by itself, and then both count an entry that was left out.
fn event_member(path: &str) -> String {
    format!("CASE WHEN json_valid(e.event_json) THEN json_extract(e.event_json, '{path}') END")
}

/// When something last happened to the task `t`: what the operator did, and what changed in what it is linked to. That a
/// source found or linked something is no activity of the task.
///
/// A cross join goes from the links of the task to what they lead to, and never the other way round.
fn activity() -> String {
    let threads = task_and_members("t");
    let (kind, link_key) = (event_member("$.kind"), event_member("$.linkKey"));
    let is_not_detached = is_not_detached("t", BRANCH_SESSION);
    format!(
        "COALESCE((SELECT MAX(at) FROM (
           SELECT e.at AS at FROM work_thread_events e WHERE e.thread_id IN {threads} AND (
             {kind} IN ('follow-state', 'note', 'renamed', 'wait-satisfied', 'combined', 'separated')
             OR ({kind} = 'created' AND t.origin IN ('user', 'session'))
             OR ({kind} IN ('link-added', 'link-detached') AND EXISTS (
               SELECT 1 FROM work_thread_links l WHERE l.thread_id = e.thread_id AND l.provenance = 'user'
                 AND l.link_key = {link_key}
             ))
           )
           UNION ALL
           SELECT a.at FROM work_thread_links l JOIN source_activity a
             ON a.machine_id = t.machine_id AND a.kind = l.kind
             AND a.link_key = CASE WHEN l.kind = 'pull-request' THEN lower(l.link_key) ELSE l.link_key END
             WHERE l.thread_id IN {threads} AND l.detached_at IS NULL
           UNION ALL
           SELECT a.at FROM work_thread_links l
             JOIN work_session_branches sb ON sb.link_key = l.link_key AND sb.machine_id = t.machine_id
               AND sb.role IN {ROOT_ROLES}
             JOIN source_activity a
               ON a.machine_id = t.machine_id AND a.kind = 'session' AND a.link_key = {BRANCH_SESSION}
             WHERE l.thread_id IN {threads} AND l.kind = 'branch' AND l.detached_at IS NULL AND {is_not_detached}
           UNION ALL
           SELECT j.at FROM work_thread_links l CROSS JOIN pull_requests p
             ON p.machine_id = t.machine_id AND p.link_key = lower(l.link_key)
             CROSS JOIN source_activity j ON j.machine_id = t.machine_id AND j.kind = 'jira-issue'
               AND instr('/' || p.head_ref || '/', '/' || substr(j.link_key, length('jira:default/') + 1) || '/') > 0
             WHERE l.thread_id IN {threads} AND l.kind = 'pull-request' AND l.detached_at IS NULL
               AND p.outcome = 'observed'
               AND p.observed_at = (SELECT MAX(last.observed_at) FROM pull_request_observations last
                 WHERE last.machine_id = p.machine_id AND last.host = p.host AND last.repository = p.repository
                   AND last.number = p.number AND last.outcome = 'observed')
               AND NOT EXISTS (SELECT 1 FROM work_thread_links detached WHERE detached.thread_id IN {threads}
                 AND detached.link_key = j.link_key AND detached.detached_at IS NOT NULL)
         ) WHERE at IS NOT NULL AND at != ''), t.created_at)"
    )
}

/// Where the work of the task lands: the repository of the pull request that was looked at last, or else the project it
/// was given. The keys of the links are in lower case, so the name is the one that GitHub spells.
fn project() -> String {
    let threads = task_and_members("t");
    format!(
        "COALESCE((
           SELECT (
             SELECT spelled.repository FROM pull_requests spelled
             WHERE spelled.machine_id = chosen.machine_id AND spelled.link_key = chosen.link_key
               AND spelled.host = chosen.host
             ORDER BY spelled.repository = lower(spelled.repository), spelled.observed_at DESC, spelled.repository
             LIMIT 1
           ) FROM (
             SELECT p.machine_id, p.host, p.link_key FROM work_thread_links l CROSS JOIN pull_requests p
               ON p.machine_id = t.machine_id AND p.outcome = 'observed' AND p.link_key = lower(l.link_key)
             WHERE l.thread_id IN {threads} AND l.kind = 'pull-request' AND l.detached_at IS NULL
             ORDER BY p.observed_at DESC, p.id DESC LIMIT 1
           ) chosen
         ), t.project_label)"
    )
}

/// Whether a task has the text of `?2`.
fn is_found() -> String {
    let threads = task_and_members("t");
    format!(
        "(instr(lower(t.title), lower(?2)) > 0 OR EXISTS (
           SELECT 1 FROM work_thread_links l WHERE l.thread_id IN {threads} AND l.detached_at IS NULL AND (
             instr(lower(l.link_key), lower(?2)) > 0 OR (l.kind = 'session' AND l.link_key IN (
               SELECT 'session:' || session.machine_id || '/' ||
                 json_extract(session.source_row_json, '$.source.harnessKey') || '/' ||
                 json_extract(session.source_row_json, '$.source.sourceSessionId')
               FROM served_report_current current
               JOIN served_report_revisions revision USING (revision)
               JOIN served_report_rows session USING (revision)
               WHERE current.singleton = 1 AND revision.complete = 1
                 AND instr(lower(json_extract(session.source_row_json, '$.sessionLabel')), lower(?2)) > 0
               UNION ALL
               SELECT 'session:' || desktop.machine_id || '/claude/' || desktop.cli_session_id
               FROM claude_desktop_sessions desktop WHERE instr(lower(desktop.title), lower(?2)) > 0
               UNION ALL
               SELECT 'session:' || desktop.machine_id || '/claude/' || prior.value
               FROM claude_desktop_sessions desktop, json_each(desktop.prior_cli_session_ids_json) prior
               WHERE instr(lower(desktop.title), lower(?2)) > 0
             ))
           )
         ))"
    )
}

/// The tasks are narrowed by what they hold themselves first, so that nothing is derived for one that is not shown.
static PAGE: LazyLock<String> = LazyLock::new(|| {
    format!(
        "WITH {PULL_REQUESTS}, source_activity AS MATERIALIZED ({SOURCE_ACTIVITY}),
         activity AS MATERIALIZED (
           SELECT t.*, {} AS activity_at, {} AS effective_project FROM work_threads t
           WHERE (t.follow_state = 'done') = ?1 AND {} AND (?2 IS NULL OR {})
         )
         SELECT t.* FROM activity t
         WHERE (?3 IS NULL OR t.effective_project = ?3)
           AND (?4 IS NULL OR t.activity_at < ?4 OR (t.activity_at = ?4 AND t.thread_id > ?5))
         ORDER BY t.activity_at DESC, t.thread_id ASC LIMIT ?6",
        activity(),
        project(),
        is_not_combined("t"),
        is_found(),
    )
});

pub fn page(snapshot: &StoreSnapshot, query: &PageQuery) -> Result<Page, StoreError> {
    read(snapshot, "queryWorkThreadsPage", |store| {
        let search = query.search.as_deref().filter(|text| !text.is_empty());
        let after = query
            .cursor
            .as_deref()
            .map(|cursor| Position::read(cursor, query).ok_or_else(foreign_cursor))
            .transpose()?;
        let mut statement = store.prepare(&PAGE)?;
        let mut found = statement.query(params![
            query.tab == ThreadTab::Done,
            search,
            query.project,
            after.as_ref().map(|after| after.at.to_string()),
            after.as_ref().map(|after| &after.thread_id),
            query.limit + 1,
        ])?;
        let zone = time_zone::of_host();
        let (mut rows, mut has_more) = (Vec::new(), false);
        while let Some(row) = found.next()? {
            if rows.len() == query.limit {
                has_more = true;
                break;
            }
            let columns = columns(row)?;
            let at = columns.get("activity_at").and_then(Value::as_str);
            rows.push(PageRow {
                last_activity_at: at.and_then(Instant::parse).ok_or_else(|| invalid("activity"))?,
                thread: thread_of(&columns, &zone)?,
            });
        }
        let last = rows.last().filter(|_| has_more);
        Ok(Page {
            next_cursor: last.map(|last| Position::after(last).write(query)).transpose()?,
            rows,
        })
    })
}

/// Where a page ended.
struct Position {
    at: Instant,
    thread_id: String,
}

impl Position {
    fn after(row: &PageRow) -> Self {
        Self {
            at: row.last_activity_at,
            thread_id: row.thread.id.clone(),
        }
    }

    /// `None` for one that no page of this list ended with.
    fn read(cursor: &str, query: &PageQuery) -> Option<Self> {
        if cursor.len() > MAX_CURSOR {
            return None;
        }
        let json = String::from_utf8(URL_SAFE_NO_PAD.decode(cursor).ok()?).ok()?;
        let cursor: Value = from_str(&json).ok()?;
        let text = |name: &str| cursor.get(name).and_then(Value::as_str);
        (text("scope")? == scope_of(query).ok()?).then_some(Self {
            at: Instant::parse(text("at")?)?,
            thread_id: text("threadId").filter(|id| is_id(id))?.to_owned(),
        })
    }

    fn write(&self, query: &PageQuery) -> Result<String, StoreFailure> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Cursor<'text> {
            at: Instant,
            scope: String,
            thread_id: &'text str,
        }
        let cursor = Cursor {
            at: self.at,
            scope: scope_of(query)?,
            thread_id: &self.thread_id,
        };
        Ok(URL_SAFE_NO_PAD.encode(serde_json::to_vec(&cursor).map_err(|error| unwritten(&error))?))
    }
}

/// What tells a list from the others.
fn scope_of(query: &PageQuery) -> Result<String, StoreFailure> {
    serde_json::to_string(&(query.tab, &query.project, &query.search)).map_err(|error| unwritten(&error))
}

fn unwritten(error: &serde_json::Error) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::StorageFailure, error.to_string())
}

fn foreign_cursor() -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::InvalidInput,
        "Invalid work thread cursor or changed query scope",
    )
}

pub fn invalid(what: &str) -> StoreFailure {
    StoreFailure::Stated {
        reason: StoreErrorReason::Corrupt,
        message: format!("Invalid stored work thread {what}"),
        operation: Some(OPERATION),
    }
}

pub(super) fn thread_of(columns: &Map<String, Value>, zone: &TimeZone) -> Result<WorkThread, StoreFailure> {
    let record = Record::of(columns, zone);
    let waiting_on = if record.is_null("waiting_on_json") {
        None
    } else {
        Some(
            record
                .json("waiting_on_json")
                .ok_or_else(|| invalid("waiting_on_json"))?,
        )
    };
    let project = if columns.contains_key("effective_project") {
        "effective_project"
    } else {
        "project_label"
    };
    let thread = || {
        let origin = record.word("origin")?;
        let mut origin_key = record.maybe_named("origin_key", work_link::MAX_KEY)?;
        if origin == TaskOrigin::PullRequest {
            origin_key = origin_key.map(|key| canonical(LinkKind::PullRequest, &key).into_owned());
        }
        Some(WorkThread {
            id: record.text("thread_id", 36).filter(|id| is_id(id))?,
            machine_id: record.named("machine_id", work_link::MAX_KEY)?,
            title: record.named("title", MAX_TITLE)?,
            objective: record.maybe_named("objective", MAX_OBJECTIVE)?,
            project: record.maybe_named(project, MAX_TITLE)?,
            intent: record.maybe("intent", Record::word)?,
            origin,
            origin_key,
            // The schema sees to which of the next ones a state has.
            follow_state: record.word("follow_state")?,
            revision: record.positive("follow_revision")?,
            waiting_for: record.maybe_named("waiting_for", MAX_WAITING_FOR)?,
            waiting_on: match &waiting_on {
                Some(wait) => Some(wait_of(wait, record)?),
                None => None,
            },
            done_at: record.maybe("done_at", Record::instant)?,
            done_reason: record.maybe_named("done_reason", MAX_REASON)?,
            note: record.maybe_named("note", MAX_NOTE)?,
            created_at: record.instant("created_at")?,
            updated_at: record.instant("updated_at")?,
        })
    };
    thread().ok_or_else(|| invalid("row"))
}

fn wait_of(value: &Value, record: Record<'_>) -> Option<Wait> {
    let wait = record.exact(value, &["kind", "linkKey", "since"])?;
    Some(Wait {
        kind: wait.word("kind")?,
        link_key: wait.named("linkKey", work_link::MAX_KEY)?,
        since: wait.instant("since")?,
    })
}

fn link_of(columns: &Map<String, Value>, zone: &TimeZone) -> Result<ThreadLink, StoreFailure> {
    let record = Record::of(columns, zone);
    let link = || {
        let kind = record.word("kind")?;
        let key = canonical(kind, &record.named("link_key", work_link::MAX_KEY)?).into_owned();
        LinkKey::parse(kind, &key)?;
        Some(ThreadLink {
            id: record.text("link_id", 36).filter(|id| is_id(id))?,
            thread_id: record.text("thread_id", 36).filter(|id| is_id(id))?,
            kind,
            key,
            provenance: record.word("provenance")?,
            created_at: record.instant("created_at")?,
            detached_at: record.maybe("detached_at", Record::instant)?,
        })
    };
    link().ok_or_else(|| invalid("link"))
}

/// The task with this identity, with the project that a page tells of it.
pub fn one(snapshot: &StoreSnapshot, id: &str) -> Result<Option<WorkThread>, StoreError> {
    read(snapshot, "queryWorkThreadById", |store| {
        let sql = format!(
            "WITH {PULL_REQUESTS} SELECT t.*, {} AS effective_project FROM work_threads t WHERE t.thread_id = ?",
            project()
        );
        Ok(each(store, &sql, [id], thread_of)?.pop())
    })
}

/// The links of these tasks: all that hold, and the last ones that were detached.
pub fn links(snapshot: &StoreSnapshot, ids: &[&str]) -> Result<Vec<ThreadLink>, StoreError> {
    read(snapshot, "queryWorkThreadLinks", |store| {
        let sql = "SELECT * FROM (
                     SELECT *, ROW_NUMBER() OVER (
                       PARTITION BY thread_id, (detached_at IS NULL) ORDER BY detached_at DESC, rowid DESC
                     ) AS rank FROM work_thread_links WHERE thread_id IN (SELECT value FROM json_each(?))
                   ) WHERE detached_at IS NULL OR rank <= ? ORDER BY thread_id, created_at, link_id";
        each(store, sql, params![json_list(few(ids)?)?, MAX_EVENTS], link_of)
    })
}

/// What the tasks in progress are linked to.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OpenLinks {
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
pub fn open_link_keys(
    store: &Connection,
    machine_id: &str,
    links: OpenLinks,
    most: usize,
) -> Result<(Vec<String>, bool), StoreFailure> {
    let zone = time_zone::of_host();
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
        keys.push(link_of(&columns(row)?, &zone)?.key);
    }
    Ok((keys, false))
}

/// The history of these tasks, the last entries of each.
pub fn events(snapshot: &StoreSnapshot, ids: &[&str]) -> Result<Events, StoreError> {
    read(snapshot, "queryWorkThreadEvents", |store| {
        let sql = "SELECT event_json FROM (
                     SELECT thread_id, event_json, at, rowid AS sequence,
                       ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY at DESC, rowid DESC) AS rank
                     FROM work_thread_events WHERE thread_id IN (SELECT value FROM json_each(?))
                   ) WHERE rank <= ? ORDER BY thread_id, at, sequence";
        let mut found = Events::default();
        let read = each(
            store,
            sql,
            params![json_list(few(ids)?)?, MAX_EVENTS],
            |columns, zone| Ok(event_of(columns, zone)),
        )?;
        for event in read {
            match event {
                Some(event) => found.events.push(event),
                None => found.skipped += 1,
            }
        }
        Ok(found)
    })
}

fn event_of(columns: &Map<String, Value>, zone: &TimeZone) -> Option<ThreadEvent> {
    let record = Record::of(columns, zone);
    let stored = record.json("event_json")?;
    let event = record.exact(
        &stored,
        &[
            "acknowledgedRemainders",
            "at",
            "eventId",
            "fromState",
            "kind",
            "linkKey",
            "reason",
            "threadId",
            "toState",
        ],
    )?;
    let acknowledged = event.maybe("acknowledgedRemainders", |event, name| {
        let entries = event.list(name, MAX_ACKNOWLEDGED)?.iter();
        let said = entries.map(|entry| {
            let text = text_within(entry, MAX_REASON)?;
            (!ai_usage_domain::text::trimmed(text).is_empty()).then(|| text.to_owned())
        });
        said.collect()
    })?;
    Some(ThreadEvent {
        id: event.text("eventId", 36).filter(|id| is_id(id))?,
        thread_id: event.text("threadId", 36).filter(|id| is_id(id))?,
        at: event.instant("at")?,
        kind: event.word("kind")?,
        from: event.maybe("fromState", Record::word)?,
        to: event.maybe("toState", Record::word)?,
        link_key: event.maybe_named("linkKey", work_link::MAX_KEY)?,
        reason: event.maybe_named("reason", MAX_NOTE)?,
        acknowledged: acknowledged.unwrap_or_default(),
    })
}

/// How many tasks there are, without those combined into another one.
pub fn counts(snapshot: &StoreSnapshot) -> Result<Counts, StoreError> {
    read(snapshot, "countWorkThreads", |store| {
        let sql = format!(
            "SELECT COUNT(CASE WHEN follow_state != 'done' THEN 1 END), COUNT(CASE WHEN follow_state = 'done' THEN 1 END)
             FROM work_threads t WHERE {}",
            is_not_combined("t")
        );
        Ok(store.query_row(&sql, [], |row| {
            Ok(Counts {
                open: row.get(0)?,
                done: row.get(1)?,
            })
        })?)
    })
}

/// The projects of all tasks, in the order of their bytes.
pub fn projects(snapshot: &StoreSnapshot) -> Result<Vec<String>, StoreError> {
    read(snapshot, "queryWorkThreadProjects", |store| {
        let sql = format!(
            "WITH {PULL_REQUESTS}
             SELECT DISTINCT project_label FROM (SELECT {} AS project_label FROM work_threads t WHERE {})
             WHERE project_label IS NOT NULL ORDER BY project_label LIMIT ?",
            project(),
            is_not_combined("t")
        );
        let mut statement = store.prepare(&sql)?;
        let projects = statement.query_map([MAX_PROJECTS], |row| row.get(0))?;
        Ok(projects.collect::<Result<_, _>>()?)
    })
}

/// The combinations that one of these tasks is part of, in the order they were made.
pub fn combinations(snapshot: &StoreSnapshot, ids: &[&str]) -> Result<Vec<Combination>, StoreError> {
    read(snapshot, "queryWorkThreadCombinations", |store| {
        let mut statement = store.prepare(
            "SELECT c.kept_thread_id, kept.title, c.member_thread_id, member.title
             FROM work_thread_combinations c
             JOIN work_threads kept ON kept.thread_id = c.kept_thread_id
             JOIN work_threads member ON member.thread_id = c.member_thread_id
             WHERE c.separated_at IS NULL AND (c.kept_thread_id IN (SELECT value FROM json_each(?1))
               OR c.member_thread_id IN (SELECT value FROM json_each(?1)))
             ORDER BY c.combination_id",
        )?;
        let combinations = statement.query_map([json_list(few(ids)?)?], |row| {
            Ok(Combination {
                kept_id: row.get(0)?,
                kept_title: row.get(1)?,
                member_id: row.get(2)?,
                member_title: row.get(3)?,
            })
        })?;
        Ok(combinations.collect::<Result<_, _>>()?)
    })
}

/// The task that another one is combined into, while it is.
pub fn kept_id(store: &Connection, id: &str) -> Result<Option<String>, StoreFailure> {
    let mut kept = store.prepare_cached(
        "SELECT kept_thread_id FROM work_thread_combinations WHERE member_thread_id = ? AND separated_at IS NULL",
    )?;
    Ok(kept.query_row([id], |row| row.get(0)).optional()?)
}

/// The tasks that are combined into this one, in the order in which that was done.
pub fn member_ids(store: &Connection, kept: &str) -> Result<Vec<String>, StoreFailure> {
    let mut members = store.prepare_cached(
        "SELECT member_thread_id FROM work_thread_combinations WHERE kept_thread_id = ? AND separated_at IS NULL
         ORDER BY combination_id",
    )?;
    let members = members.query_map([kept], |row| row.get(0))?;
    Ok(members.collect::<Result<_, _>>()?)
}

/// The link with this identity, when one of these tasks has it.
pub fn link_among(
    store: &Connection,
    id: &str,
    threads: &[String],
    zone: &TimeZone,
) -> Result<Option<ThreadLink>, StoreFailure> {
    let found = store
        .prepare_cached(
            "SELECT * FROM work_thread_links WHERE link_id = ? AND thread_id IN (SELECT value FROM json_each(?))",
        )?
        .query_row([id, &json_list(threads)?], columns)
        .optional()?;
    found.map(|columns| link_of(&columns, zone)).transpose()
}

/// The task that answers for the one with this identity: itself, or the one it is combined into.
pub fn answering_for(store: &Connection, id: &str) -> Result<Option<WorkThread>, StoreFailure> {
    let zone = time_zone::of_host();
    let Some(task) = thread(store, id, &zone)? else {
        return Ok(None);
    };
    match kept_id(store, id)? {
        Some(kept) => Ok(thread(store, &kept, &zone)?.or(Some(task))),
        None => Ok(Some(task)),
    }
}

/// The task with this identity, as it is stored.
pub fn thread(store: &Connection, id: &str, zone: &TimeZone) -> Result<Option<WorkThread>, StoreFailure> {
    let found = store
        .prepare_cached("SELECT * FROM work_threads WHERE thread_id = ?")?
        .query_row([id], columns)
        .optional()?;
    found.map(|columns| thread_of(&columns, zone)).transpose()
}

/// Reads each row that a statement finds.
pub(super) fn each<T>(
    store: &Connection,
    sql: &str,
    params: impl Params,
    of: impl FnMut(&Map<String, Value>, &TimeZone) -> Result<T, StoreFailure>,
) -> Result<Vec<T>, StoreFailure> {
    each_in(store, sql, params, &time_zone::of_host(), of)
}

pub(super) fn each_in<T>(
    store: &Connection,
    sql: &str,
    params: impl Params,
    zone: &TimeZone,
    mut of: impl FnMut(&Map<String, Value>, &TimeZone) -> Result<T, StoreFailure>,
) -> Result<Vec<T>, StoreFailure> {
    let mut statement = store.prepare(sql)?;
    let mut rows = statement.query(params)?;
    let mut read = Vec::new();
    while let Some(row) = rows.next()? {
        read.push(of(&columns(row)?, zone)?);
    }
    Ok(read)
}

/// Whoever asks of more tasks at once than a page has asks in parts.
fn few<'ids, 'id>(ids: &'ids [&'id str]) -> Result<&'ids [&'id str], StoreFailure> {
    if ids.len() <= MAX_PAGE {
        return Ok(ids);
    }
    Err(StoreFailure::stated(
        StoreErrorReason::InvalidInput,
        "Invalid work thread scope",
    ))
}
