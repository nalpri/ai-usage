//! The pull requests that the tasks of Work are about. The counterpart of `work-thread-seeding.ts` in
//! `packages/usage-store/src`.
//!
//! A pull request that somebody wrote or is asked to review goes to the task whose work it is, or becomes a task. A
//! Session that says that one is its own goes to the tasks of that one. What the operator detached is not linked again.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pull_request::{PullRequest, PullRequestLink, PullRequestLook, Role};
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_domain::work_link::{BranchKey, JiraIssueKey, is_branch_name, jira_issues_in};
use ai_usage_domain::work_thread::{FollowState, LinkProvenance, MAX_LINKS, MAX_TITLE, TaskIntent, WorkThread};
use ai_usage_store::work::threads::{answering_for, invalid};
use ai_usage_store::work::tickets::Followers;
use ai_usage_store::{StoreError, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, params};

use super::branches::SHARED_BRANCHES;
use super::threads::{Happened, Linked, NewThread};
use super::threads::{has_room, is_known, link, link_count, note, save};
use crate::StoreWriter;
use crate::pull_requests::Declared;

const FOLLOW: &str = "seedWorkThreads";
const ATTACH: &str = "attachDeclaredWorkThreadSessions";

/// The Sessions that are linked in one run, and those that are asked about.
const MAX_DECLARED: usize = 500;

/// As the links of tasks spell it: GitHub tells no capitals apart.
fn key_of(link: &PullRequestLink) -> String {
    link.key().to_ascii_lowercase()
}

/// The task that answers for this one, which is stored.
fn task(store: &Connection, id: &str) -> Result<WorkThread, StoreFailure> {
    answering_for(store, id)?.ok_or_else(|| invalid("row"))
}

/// The Sessions that say which pull requests are their own.
#[derive(Clone, Copy, Debug)]
pub struct Declarations<'a> {
    pub declared: &'a [Declared],
    /// Whether there may be more, so that none of them tells for sure whose a pull request is.
    pub is_truncated: bool,
}

/// Gives each pull request that was found to a task, or makes one of it. One that no login wrote or is asked to review
/// makes none. Gives the number of those that Sessions of tasks say are theirs, and nobody can tell which task it is.
pub fn follow(
    writer: &mut StoreWriter,
    machine_id: &str,
    looks: &[PullRequestLook],
    declarations: Declarations<'_>,
    now: Timestamp,
) -> Result<u64, StoreError> {
    let now = Instant::from(now);
    let found = looks
        .iter()
        .filter_map(|look| Some((key_of(&look.link), look, look.found.as_ref().ok()?)));
    let mut found: Vec<_> = found.collect();
    found.sort_by(|(left, ..), (right, ..)| left.cmp(right));
    writer.transaction(FOLLOW, |store| {
        // All of them are known before the first one is linked, so that their order says nothing.
        let tasks = tasks_by_session(store, machine_id, &found, declarations)?;
        let mut uncertain = 0;
        for (key, look, pull_request) in &found {
            let linked = Linked::PullRequest(key);
            let Some(role) = look.role else {
                continue;
            };
            if is_known(store, linked)? {
                continue;
            }
            match tasks.iter().find(|(of, _)| of == key).map(|(_, task)| task) {
                Some(Some(task)) => {
                    join(store, task, linked, None, now)?;
                    continue;
                }
                Some(None) => uncertain += 1,
                None => {}
            }
            Found {
                store,
                machine_id,
                key,
                look,
                pull_request,
                role,
                now,
            }
            .place()?;
        }
        // Nobody follows them for themselves. They are of a task all the same when a Session of it made them.
        let has_role = |key: &String| found.iter().any(|(of, look, _)| of == key && look.role.is_some());
        for (key, task) in tasks.iter().filter(|(key, _)| !has_role(key)) {
            match task {
                Some(task) => join(store, task, Linked::PullRequest(key), None, now)?,
                None => uncertain += 1,
            }
        }
        Ok(uncertain)
    })
}

/// Links something to a task that is there.
fn join(
    store: &Connection,
    task: &WorkThread,
    linked: Linked<'_>,
    reason: Option<&str>,
    now: Instant,
) -> Result<(), StoreFailure> {
    link(store, &task.id, linked, LinkProvenance::Declared, now)?;
    save(store, task, now)?;
    let (_, key) = linked.kind_and_key();
    note(store, &task.id, Happened::Linked { key, reason }, now)
}

/// The tasks whose Sessions say that one of these pull requests is their own, with its key, in the order of the Sessions:
/// the one task that it can be of, or `None` where nobody can tell. That needs a single task, a Session that Claude Code
/// recorded the pull request for, and a task that never had another one.
fn tasks_by_session(
    store: &Connection,
    machine_id: &str,
    found: &[(String, &PullRequestLook, &PullRequest)],
    declarations: Declarations<'_>,
) -> Result<Vec<(String, Option<WorkThread>)>, StoreFailure> {
    let is_complete = !declarations.is_truncated && declarations.declared.len() <= MAX_DECLARED;
    let mut sessions: Vec<(String, Vec<&Declared>)> = Vec::new();
    for declared in declarations.declared.iter().take(MAX_DECLARED) {
        let key = declared.pull_request.to_ascii_lowercase();
        match sessions.iter_mut().find(|(of, _)| *of == key) {
            Some((_, others)) => others.push(declared),
            None => sessions.push((key, vec![declared])),
        }
    }
    let mut holders = store.prepare_cached(
        "SELECT thread_id FROM work_threads thread WHERE machine_id = ?1 AND EXISTS (
           SELECT 1 FROM work_thread_links link WHERE link.thread_id = thread.thread_id AND link.kind = 'session'
             AND link.link_key = ?2 AND link.detached_at IS NULL)
         ORDER BY thread_id LIMIT 2",
    )?;
    let mut tasks = Vec::new();
    for (key, sessions) in sessions {
        if !found.iter().any(|(of, ..)| *of == key) || is_known(store, Linked::PullRequest(&key))? {
            continue;
        }
        // Each task, and whether one of its Sessions is known to have made the pull request.
        let mut holding: HashMap<String, (WorkThread, bool)> = HashMap::new();
        for declared in sessions {
            let mut rows = holders.query([machine_id, &declared.session])?;
            while let Some(row) = rows.next()? {
                let task = task(store, &row.get::<_, String>(0)?)?;
                holding.entry(task.id.clone()).or_insert((task, false)).1 |= declared.is_recorded;
            }
        }
        let mut holding = holding.into_values();
        let task = match (holding.next(), holding.next()) {
            (None, _) => continue,
            (Some((task, true)), None) if is_complete && !had_a_pull_request(store, &task.id)? => Some(task),
            (Some(_), _) => None,
        };
        tasks.push((key, task));
    }
    // A task takes all of those that are its own, or none of them when it has no place for all.
    let mut additions: HashMap<String, usize> = HashMap::new();
    for task in tasks.iter().filter_map(|(_, task)| task.as_ref()) {
        *additions.entry(task.id.clone()).or_default() += 1;
    }
    for (task, count) in additions {
        if link_count(store, &task)? + count > MAX_LINKS {
            let is_own = |own: &Option<WorkThread>| own.as_ref().is_some_and(|own| own.id == task);
            for (_, own) in tasks.iter_mut().filter(|(_, own)| is_own(own)) {
                *own = None;
            }
        }
    }
    Ok(tasks)
}

/// Whether it is linked to one, or was until the operator detached it.
fn had_a_pull_request(store: &Connection, task: &str) -> Result<bool, StoreFailure> {
    let mut linked = store.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM work_thread_links WHERE thread_id = ? AND kind = 'pull-request')",
    )?;
    Ok(linked.query_row([task], |row| row.get(0))?)
}

/// A pull request that no task knows, and that a login wrote or is asked to review.
struct Found<'a> {
    store: &'a Connection,
    machine_id: &'a str,
    /// In lower case.
    key: &'a str,
    look: &'a PullRequestLook,
    pull_request: &'a PullRequest,
    role: Role,
    now: Instant,
}

impl Found<'_> {
    /// Gives it to the task of its branch, or else to the one of the issue that the branch names, or makes a task of it.
    fn place(&self) -> Result<(), StoreFailure> {
        let head = &self.pull_request.head;
        let branch = self.own_branch()?;
        let is_author = self.role == Role::Author;
        let linked = Linked::PullRequest(self.key);
        if let Some(branch) = branch.as_deref().filter(|_| is_author)
            && let Some(task) = holder_of(self.store, branch)?
            && has_room(self.store, &task.id)?
        {
            let reason = format!("Head branch {head}");
            return join(self.store, &task, linked, Some(&reason), self.now);
        }
        // Whoever reviews it does not work on its issue.
        let issue = match jira_issues_in(head)[..] {
            [issue] if is_author => Some((issue, JiraIssueKey::of_default_site(issue).to_string())),
            _ => None,
        };
        let followers = match &issue {
            Some((_, key)) => Followers::of_issue(self.store, self.machine_id, key)?,
            None => Followers::default(),
        };
        let reason = issue.as_ref().map(|(issue, _)| format!("Head branch names {issue}"));
        if let [task] = &followers.open[..]
            && has_room(self.store, &task.id)?
        {
            return join(self.store, task, linked, reason.as_deref(), self.now);
        }
        let found_at = self.look.looked_at;
        let task = NewThread {
            machine_id: self.machine_id,
            title: &self.title(),
            objective: None,
            project: Some(&self.look.link.repository),
            intent: Some(if is_author {
                TaskIntent::Change
            } else {
                TaskIntent::Review
            }),
            origin: Some(linked),
            began_at: found_at,
        }
        .store(self.store, self.now)?;
        link(self.store, &task, linked, LinkProvenance::TaskOrigin, found_at)?;
        note(self.store, &task, Happened::Created { reason: None }, found_at)?;
        if let Some(branch) = branch.as_deref().map(Linked::Branch)
            && !is_known(self.store, branch)?
        {
            link(self.store, &task, branch, LinkProvenance::Declared, found_at)?;
        }
        // What comes later finds the task by the issue. One that was ended is not opened again.
        if let Some((_, key)) = &issue
            && followers.open.is_empty()
            && !followers.has_done
        {
            link(
                self.store,
                &task,
                Linked::JiraIssue(key),
                LinkProvenance::Declared,
                found_at,
            )?;
            let reason = reason.as_deref();
            note(self.store, &task, Happened::Linked { key, reason }, found_at)?;
        }
        Ok(())
    }

    /// The key of the branch that it comes from, when that is one of the same repository and of its own.
    fn own_branch(&self) -> Result<Option<String>, StoreFailure> {
        let head = &self.pull_request.head;
        let is_own = self.pull_request.is_from_fork == Some(false)
            && is_branch_name(head)
            && !SHARED_BRANCHES.contains(&head.as_str());
        if !is_own {
            return Ok(None);
        }
        let key = BranchKey {
            host: &self.look.link.host,
            repository: &self.look.link.repository.to_ascii_lowercase(),
            branch: head,
        }
        .to_string();
        match BranchKey::parse(&key) {
            Some(_) => Ok(Some(key)),
            None => Err(invalid("pull request branch")),
        }
    }

    fn title(&self) -> String {
        let PullRequestLink { repository, number, .. } = &self.look.link;
        let title = match trimmed(&self.pull_request.title) {
            "" => &format!("{repository}#{number}"),
            title => title,
        };
        cut(title, MAX_TITLE).into_owned()
    }
}

/// The one task that holds a branch, unless it was ended.
fn holder_of(store: &Connection, branch: &str) -> Result<Option<WorkThread>, StoreFailure> {
    let mut holders = store.prepare_cached(
        "SELECT thread_id FROM work_threads thread WHERE origin_key = ?1 OR EXISTS (
           SELECT 1 FROM work_thread_links link WHERE link.thread_id = thread.thread_id AND link.kind = 'branch'
             AND lower(substr(link_key, 1, instr(link_key, '@') - 1)) || substr(link_key, instr(link_key, '@')) = ?1
             AND link.detached_at IS NULL)",
    )?;
    let mut rows = holders.query([branch])?;
    let mut holding: Vec<WorkThread> = Vec::new();
    while let Some(row) = rows.next()? {
        let task = task(store, &row.get::<_, String>(0)?)?;
        if !holding.iter().any(|known| known.id == task.id) {
            holding.push(task);
        }
    }
    let task = holding
        .pop()
        .filter(|task| holding.is_empty() && task.follow_state != FollowState::Done);
    Ok(task)
}

/// Links the Sessions to the tasks of the pull requests that they say are their own. Gives whether some are left out.
pub fn attach_sessions(
    writer: &mut StoreWriter,
    machine_id: &str,
    declared: &[Declared],
    now: Timestamp,
) -> Result<bool, StoreError> {
    let now = Instant::from(now);
    let mut pairs: Vec<(String, &str)> = Vec::new();
    for declared in declared.iter().take(MAX_DECLARED) {
        let pair = (declared.pull_request.to_ascii_lowercase(), declared.session.as_str());
        if !pairs.contains(&pair) {
            pairs.push(pair);
        }
    }
    writer.transaction(ATTACH, |store| {
        let mut is_truncated = declared.len() > MAX_DECLARED;
        let mut left = MAX_DECLARED;
        // The tasks of the pull request that never had the Session, and whether each one has a place for it.
        let mut lacking = store.prepare(
            "SELECT thread_id, (
               SELECT COUNT(*) FROM work_thread_links link
               WHERE link.thread_id = thread.thread_id AND link.detached_at IS NULL) < ?4 AS has_room
             FROM work_threads thread WHERE machine_id = ?1 AND EXISTS (
               SELECT 1 FROM work_thread_links link WHERE link.thread_id = thread.thread_id
                 AND link.kind = 'pull-request' AND lower(link.link_key) = ?2 AND link.detached_at IS NULL)
             AND NOT EXISTS (
               SELECT 1 FROM work_thread_links link WHERE link.thread_id = thread.thread_id
                 AND link.kind = 'session' AND link.link_key = ?3)
             ORDER BY thread_id",
        )?;
        let mut had = store.prepare(
            "SELECT EXISTS (SELECT 1 FROM work_thread_links WHERE kind = 'session' AND link_key = ?2 AND thread_id IN (
               SELECT ?1 UNION ALL SELECT member_thread_id FROM work_thread_combinations
               WHERE kept_thread_id = ?1 AND separated_at IS NULL))",
        )?;
        for (pull_request, session) in &pairs {
            let mut tasks = Vec::new();
            let mut rows = lacking.query(params![machine_id, pull_request, session, MAX_LINKS])?;
            while let Some(row) = rows.next()? {
                if !row.get::<_, bool>("has_room")? || tasks.len() == left {
                    is_truncated = true;
                    continue;
                }
                // The Sessions of a combination are those of the task that is kept.
                tasks.push(task(store, &row.get::<_, String>("thread_id")?)?);
            }
            for task in tasks {
                if had.query_row([&task.id, *session], |row| row.get(0))? {
                    continue;
                }
                join(store, &task, Linked::Session(session), None, now)?;
                left -= 1;
            }
        }
        Ok(is_truncated)
    })
}
