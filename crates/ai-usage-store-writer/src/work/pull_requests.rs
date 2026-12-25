//! What the looks at pull requests do to the tasks of Work. The counterpart of `work-thread-waits.ts` and
//! `work-thread-seeding.ts` in `packages/usage-store/src`.
//!
//! A task that waits for a review is followed again once a look shows one that came after the wait began. A pull request
//! that somebody wrote or is asked to review goes to the task whose work it is, or becomes a task. A Session that says
//! that one is its own goes to the tasks of that one. What the operator detached is not linked again.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pull_request::{PullRequest, PullRequestLink, PullRequestLook, Role, State};
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_domain::work_link::{BranchKey, JiraIssueKey, is_branch_name, jira_issues_in};
use ai_usage_domain::work_thread::{
    FollowState, LinkProvenance, MAX_LINKS, MAX_TITLE, TaskIntent, Wait, WaitKind, WorkThread,
};
use ai_usage_platform::time_zone;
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

const READ_WAITS: &str = "queryWorkThreadWaitCandidates";
const END_WAITS: &str = "applyWorkThreadWaitObservations";
const FOLLOW: &str = "seedWorkThreads";
const ATTACH: &str = "attachDeclaredWorkThreadSessions";

/// The tasks whose waits are judged in one run.
const MAX_WAITS: usize = 500;
/// The looks at one pull request that a wait is judged by.
const MAX_FACTS: usize = 6;
/// The Sessions that are linked in one run, and those that are asked about.
const MAX_DECLARED: usize = 500;
/// What GitHub says of the reviews when they were asked for, and what somebody may wait for.
const UNDECIDED: &str = "REVIEW_REQUIRED";
const DECISIONS: [&str; 2] = ["APPROVED", "CHANGES_REQUESTED"];

/// A task that waits for the review of a pull request, as it was before the look at it.
#[derive(Clone, Debug)]
pub struct Waiting {
    thread_id: String,
    revision: u64,
    /// The link to what it waits for.
    link_id: String,
    /// Its key in lower case.
    pull_request: String,
    since: Instant,
    /// What was known until then, the latest look first.
    facts: Vec<Fact>,
}

/// What a look showed that a wait can end with.
#[derive(Clone, Debug, Eq, PartialEq)]
struct Fact {
    looked_at: Instant,
    updated_at: Option<Instant>,
    merged_at: Option<Instant>,
    state: Option<String>,
    decision: Option<String>,
}

impl Fact {
    fn of(looked_at: Instant, pull_request: &PullRequest) -> Self {
        Self {
            looked_at,
            updated_at: Some(pull_request.updated_at),
            merged_at: pull_request.merged_at,
            state: Some(pull_request.state.as_str().to_owned()),
            decision: pull_request.review_decision.clone(),
        }
    }
}

/// As the links of tasks spell it: GitHub tells no capitals apart.
fn key_of(link: &PullRequestLink) -> String {
    link.key().to_ascii_lowercase()
}

/// The task that answers for this one, which is stored.
fn task(store: &Connection, id: &str) -> Result<WorkThread, StoreFailure> {
    answering_for(store, id)?.ok_or_else(|| invalid("row"))
}

/// The tasks that wait for a review of one of these, and whether there are more than are judged.
pub fn waiting_for_reviews(
    writer: &mut StoreWriter,
    machine_id: &str,
    links: &[PullRequestLink],
) -> Result<(Vec<Waiting>, bool), StoreError> {
    if links.is_empty() {
        return Ok((Vec::new(), false));
    }
    let keys: Vec<String> = links.iter().map(key_of).collect();
    let keys = serde_json::Value::from(keys).to_string();
    writer.transaction(READ_WAITS, |store| {
        let mut statement = store.prepare(
            "SELECT * FROM (
               SELECT thread.thread_id, thread.updated_at, link.link_id, ROW_NUMBER() OVER (
                 PARTITION BY thread.thread_id ORDER BY link.created_at, link.link_id) AS candidate_rank
               FROM work_threads thread JOIN work_thread_links link ON link.thread_id IN (
                 SELECT thread.thread_id UNION ALL SELECT member_thread_id FROM work_thread_combinations
                 WHERE kept_thread_id = thread.thread_id AND separated_at IS NULL)
               WHERE thread.machine_id = ?1 AND thread.follow_state = 'waiting'
                 AND NOT EXISTS (SELECT 1 FROM work_thread_combinations
                   WHERE member_thread_id = thread.thread_id AND separated_at IS NULL)
                 AND json_extract(thread.waiting_on_json, '$.kind') = 'pull-request-review'
                 AND link.kind = 'pull-request' AND link.detached_at IS NULL
                 AND lower(link.link_key) = lower(json_extract(thread.waiting_on_json, '$.linkKey'))
                 AND lower(link.link_key) IN (SELECT value FROM json_each(?2))
             ) WHERE candidate_rank = 1 ORDER BY updated_at, thread_id LIMIT ?3",
        )?;
        let mut rows = statement.query(params![machine_id, keys, MAX_WAITS + 1])?;
        let mut waiting = Vec::new();
        let mut known: HashMap<String, Vec<Fact>> = HashMap::new();
        while let Some(row) = rows.next()? {
            if waiting.len() == MAX_WAITS {
                return Ok((waiting, true));
            }
            let thread = task(store, &row.get::<_, String>("thread_id")?)?;
            let wait = thread.waiting_on.ok_or_else(|| invalid("wait candidate"))?;
            let pull_request = wait.link_key.to_ascii_lowercase();
            let facts = match known.get(&pull_request) {
                Some(facts) => facts.clone(),
                None => stored_facts(store, machine_id, &pull_request, None)?,
            };
            known.insert(pull_request.clone(), facts.clone());
            waiting.push(Waiting {
                thread_id: thread.id,
                revision: thread.revision,
                link_id: row.get("link_id")?,
                pull_request,
                since: wait.since,
                facts,
            });
        }
        Ok((waiting, false))
    })
}

/// The last looks at a pull request that showed it, or those of one instant.
fn stored_facts(
    store: &Connection,
    machine_id: &str,
    pull_request: &str,
    at: Option<Instant>,
) -> Result<Vec<Fact>, StoreFailure> {
    let Some(link) = PullRequestLink::of_key(pull_request) else {
        return Ok(Vec::new());
    };
    let mut statement = store.prepare_cached(
        "SELECT observed_at, updated_at, merged_at, state, review_decision FROM pull_request_observations
         WHERE machine_id = ?1 AND lower(host) = ?2 AND lower(repository) = ?3 AND number = ?4 AND outcome = 'observed'
           AND (?5 IS NULL OR observed_at = ?5)
         ORDER BY observed_at DESC, id DESC LIMIT ?6",
    )?;
    let zone = time_zone::of_host();
    let date = |text: Option<String>| {
        let read = |text: String| instant_ms_in(&text, &zone).and_then(Instant::from_ms);
        text.map(|text| read(text).ok_or_else(|| invalid("wait fact date")))
            .transpose()
    };
    let at = at.map(|at| at.to_string());
    let mut rows = statement.query(params![
        machine_id,
        link.host,
        link.repository,
        link.number,
        at,
        MAX_FACTS
    ])?;
    let mut facts = Vec::new();
    while let Some(row) = rows.next()? {
        facts.push(Fact {
            looked_at: date(row.get(0)?)?.ok_or_else(|| invalid("wait fact observation date"))?,
            updated_at: date(row.get(1)?)?,
            merged_at: date(row.get(2)?)?,
            state: row.get(3)?,
            decision: row.get(4)?,
        });
    }
    Ok(facts)
}

/// Follows the tasks again whose wait has ended, as these looks show, which are stored. Gives the number of those of
/// which nobody can tell: there is a review, and no look from the time of the wait shows that there was none before.
///
/// A task that somebody changed since it was read stays as it is.
pub fn end_waits(
    writer: &mut StoreWriter,
    machine_id: &str,
    waiting: &[Waiting],
    looks: &[PullRequestLook],
    now: Timestamp,
) -> Result<u64, StoreError> {
    let now = Instant::from(now);
    writer.transaction(END_WAITS, |store| {
        let mut unproven = 0;
        for waiting in waiting {
            let Some(thread) = still_waiting(store, machine_id, waiting)? else {
                continue;
            };
            let mut facts = waiting.facts.clone();
            for look in looks {
                if let Ok(found) = &look.found
                    && key_of(&look.link) == waiting.pull_request
                    && look.looked_at <= now
                {
                    let fact = Fact::of(look.looked_at, found);
                    // Another look at the same instant was there first, and this one was not stored.
                    let stored = stored_facts(store, machine_id, &waiting.pull_request, Some(look.looked_at))?;
                    facts.extend(stored.contains(&fact).then_some(fact));
                }
            }
            let reason = match end_of_wait(waiting.since, facts, now) {
                Ended::Because(reason) => reason,
                Ended::Unproven => {
                    unproven += 1;
                    continue;
                }
                Ended::Not => continue,
            };
            let next = WorkThread {
                follow_state: FollowState::Following,
                revision: thread.revision + 1,
                waiting_for: None,
                waiting_on: None,
                ..thread
            };
            save(store, &next, now)?;
            let happened = Happened::WaitedLongEnough {
                key: &waiting.pull_request,
                reason: &reason,
            };
            note(store, &waiting.thread_id, happened, now)?;
        }
        Ok(unproven)
    })
}

/// The task, unless somebody changed it since.
fn still_waiting(store: &Connection, machine_id: &str, waiting: &Waiting) -> Result<Option<WorkThread>, StoreFailure> {
    // One that was combined into another one since is not the task that answers for it.
    let thread = answering_for(store, &waiting.thread_id)?.filter(|thread| thread.id == waiting.thread_id);
    let Some(thread) = thread else {
        return Ok(None);
    };
    let is_same = |wait: &Wait| {
        wait.kind == WaitKind::PullRequestReview
            && wait.since == waiting.since
            && wait.link_key.eq_ignore_ascii_case(&waiting.pull_request)
    };
    if thread.machine_id != machine_id
        || thread.revision != waiting.revision
        || !thread.waiting_on.as_ref().is_some_and(is_same)
    {
        return Ok(None);
    }
    let mut linked = store.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM work_thread_links WHERE link_id = ?1 AND detached_at IS NULL AND thread_id IN (
           SELECT ?2 UNION ALL SELECT member_thread_id FROM work_thread_combinations
           WHERE kept_thread_id = ?2 AND separated_at IS NULL))",
    )?;
    let is_linked: bool = linked.query_row([&waiting.link_id, &thread.id], |row| row.get(0))?;
    Ok(is_linked.then_some(thread))
}

enum Ended {
    Because(String),
    /// Something is there that may have been there before.
    Unproven,
    Not,
}

/// Whether what was seen until now shows something that happened after the wait began.
fn end_of_wait(since: Instant, mut facts: Vec<Fact>, now: Instant) -> Ended {
    facts.retain(|fact| fact.looked_at <= now);
    facts.sort_by_key(|fact| fact.looked_at);
    let is_after = |at: Instant| at > since && at <= now;
    let mut known: Vec<&Fact> = Vec::new();
    let mut ended = Ended::Not;
    for fact in &facts {
        if fact.state.as_deref() == Some(State::Merged.as_str()) {
            if let Some(merged_at) = fact.merged_at.filter(|at| is_after(*at)) {
                return Ended::Because(format!("Pull request MERGED at {merged_at}"));
            }
            continue;
        }
        let Some(decision) = fact.decision.as_deref() else {
            continue;
        };
        if DECISIONS.contains(&decision) && fact.updated_at.is_none_or(is_after) {
            // A look is dated when it began. What happened while it was read may be later, and not later than now.
            let previous = fact.updated_at.and_then(|updated_at| {
                let is_before = |known: &&&Fact| {
                    known.looked_at >= since
                        && known.looked_at < fact.looked_at
                        && known.looked_at <= updated_at
                        && known.decision != fact.decision
                };
                Some((known.iter().rfind(is_before)?, updated_at))
            });
            if let Some((previous, updated_at)) = previous {
                return Ended::Because(format!(
                    "Pull request review {decision}; source updated at {updated_at}; previous {} observed at {}",
                    previous.decision.as_deref().unwrap_or_default(),
                    previous.looked_at
                ));
            }
            ended = Ended::Unproven;
        }
        if decision == UNDECIDED || DECISIONS.contains(&decision) {
            known.push(fact);
        }
    }
    ended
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
