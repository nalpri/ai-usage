//! Which tasks follow an issue of Jira, and what the list says of it: the issues that nobody follows yet, and those that
//! several tasks follow, which could be one.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::cut;
use ai_usage_domain::work_link::{JiraIssueKey, jira_issues_in};
use ai_usage_domain::work_thread::{FollowState, MAX_COMBINED, MAX_LINKS, TaskIntent, WorkThread};
use ai_usage_platform::time_zone;
use rusqlite::{Connection, params};

use super::threads::{each, kept_id, thread, thread_of};
use super::{json_list, read};
use crate::text_order::TextOrder;
use crate::{StoreError, StoreFailure, StoreSnapshot};

/// The issues that are looked at for the intake, the last ones that were seen.
const MAX_ASSIGNED: usize = 500;
/// The tasks that are looked at for what they follow.
const MAX_LOOKED_AT: usize = 2000;
const MAX_SUGGESTIONS: usize = 50;
/// A larger group is told and not listed.
const MAX_PARTICIPANTS: usize = 16;
const MAX_BLOCKERS: usize = 12;
/// The UTF-16 units of a title inside a sentence.
const MAX_TITLE_IN_SENTENCE: usize = 60;

/// The tasks of a change, each with the branch of a pull request that it is linked to, as the last look that succeeded
/// found it. The branches are found once, and a cross join looks each link up in them.
const PROPOSED: &str = "WITH latest AS MATERIALIZED (
    SELECT lower(host) || '/' || lower(repository) || '#' || number AS link_key, head_ref,
      ROW_NUMBER() OVER (PARTITION BY lower(host), lower(repository), number ORDER BY observed_at DESC, id DESC) AS rank
    FROM pull_request_observations WHERE machine_id = ?1 AND outcome = 'observed'
  )
  SELECT t.thread_id, latest.head_ref FROM work_threads t
  JOIN work_thread_links l ON l.thread_id = t.thread_id AND l.kind = 'pull-request' AND l.detached_at IS NULL
  CROSS JOIN latest ON latest.link_key = lower(l.link_key) AND latest.rank = 1
  WHERE t.machine_id = ?1 AND (t.intent IS NULL OR t.intent != 'review')";

/// The tasks of a change by the issues that the branches of their pull requests name. To find them, every look at a pull
/// request is read: who asks for several issues finds them once.
#[derive(Debug, Default)]
struct Proposed(HashMap<String, Vec<String>>);

impl Proposed {
    fn of(store: &Connection, machine_id: &str) -> Result<Self, StoreFailure> {
        let mut of_issue: HashMap<String, Vec<String>> = HashMap::new();
        let mut statement = store.prepare(PROPOSED)?;
        let mut rows = statement.query([machine_id])?;
        while let Some(row) = rows.next()? {
            let head: Option<String> = row.get("head_ref")?;
            for issue in jira_issues_in(&head.unwrap_or_default()) {
                let tasks = of_issue.entry(issue.to_owned()).or_default();
                tasks.push(row.get("thread_id")?);
            }
        }
        Ok(Self(of_issue))
    }
}

/// The tasks that follow an issue of Jira.
#[derive(Clone, Debug, Default)]
pub struct Followers {
    /// Those that are followed or wait.
    pub open: Vec<WorkThread>,
    /// Whether one was ended. What comes later neither opens it again nor joins it.
    pub has_done: bool,
}

impl Followers {
    /// Those made from the issue, those with a link to it, and those of a change whose pull request comes from a branch
    /// with its key. A review counts by its link only: what others work on is its context. A combination answers with the
    /// task it is kept in, and a link that was detached from one of its tasks holds for all of them.
    pub fn of_issue(store: &Connection, machine_id: &str, key: &str) -> Result<Self, StoreFailure> {
        Self::among(&Proposed::of(store, machine_id)?, store, machine_id, key)
    }

    fn among(proposed: &Proposed, store: &Connection, machine_id: &str, key: &str) -> Result<Self, StoreFailure> {
        let Some(JiraIssueKey { issue, .. }) = JiraIssueKey::parse(key) else {
            return Ok(Self::default());
        };
        let zone = time_zone::of_host();
        let mut found = each(
            store,
            "SELECT * FROM work_threads t WHERE machine_id = ?1 AND (origin_key = ?2 OR EXISTS (
               SELECT 1 FROM work_thread_links l WHERE l.thread_id = t.thread_id AND l.kind = 'jira-issue'
                 AND l.link_key = ?2 AND l.detached_at IS NULL
             ))",
            params![machine_id, key],
            thread_of,
        )?;
        for id in proposed.0.get(issue).into_iter().flatten() {
            found.extend(thread(store, id, &zone)?);
        }

        let mut refusals = store.prepare_cached(
            "SELECT DISTINCT thread_id FROM work_thread_links
             WHERE kind = 'jira-issue' AND link_key = ? AND detached_at IS NOT NULL",
        )?;
        let mut refused = HashSet::new();
        for id in refusals.query_map([key], |row| row.get::<_, String>(0))? {
            let id = id?;
            refused.insert(kept_id(store, &id)?.unwrap_or(id));
        }
        let (mut followers, mut seen) = (Self::default(), HashSet::new());
        for task in found {
            let kept = match kept_id(store, &task.id)? {
                Some(kept) => thread(store, &kept, &zone)?.unwrap_or(task),
                None => task,
            };
            if refused.contains(&kept.id) || !seen.insert(kept.id.clone()) {
                continue;
            }
            if kept.follow_state == FollowState::Done {
                followers.has_done = true;
            } else {
                followers.open.push(kept);
            }
        }
        Ok(followers)
    }
}

/// An issue that is assigned to the operator and that no open task follows.
#[derive(Clone, Debug)]
pub struct Assigned {
    pub key: String,
    pub first_seen_at: Instant,
}

/// The issues of the intake, the last one that was seen first, and whether there are more.
pub fn intake(snapshot: &StoreSnapshot, machine_id: &str, most: usize) -> Result<(Vec<Assigned>, bool), StoreError> {
    read(snapshot, "queryJiraIntake", |store| {
        let mut assigned = each(
            store,
            "SELECT link_key, first_seen_at FROM work_jira_intake
             WHERE machine_id = ? AND assigned = 1 AND dismissed_at IS NULL
             ORDER BY first_seen_at DESC, link_key LIMIT ?",
            params![machine_id, MAX_ASSIGNED + 1],
            |columns, zone| {
                let record = super::record::Record::of(columns, zone);
                let assigned = || {
                    Some(Assigned {
                        key: record.text("link_key", usize::MAX)?,
                        first_seen_at: record.instant("first_seen_at")?,
                    })
                };
                assigned().ok_or_else(|| StoreFailure::corrupt("Invalid stored Jira intake"))
            },
        )?;
        let is_cut = assigned.len() > MAX_ASSIGNED;
        assigned.truncate(MAX_ASSIGNED);
        let mut waiting = Vec::new();
        let proposed = if assigned.is_empty() {
            Proposed::default()
        } else {
            Proposed::of(store, machine_id)?
        };
        for issue in assigned {
            if Followers::among(&proposed, store, machine_id, &issue.key)?
                .open
                .is_empty()
            {
                waiting.push(issue);
            }
        }
        let has_more = is_cut || waiting.len() > most;
        waiting.truncate(most);
        Ok((waiting, has_more))
    })
}

/// Tasks that follow one issue and could be one.
#[derive(Clone, Debug)]
pub struct Suggestion {
    pub ticket_key: String,
    /// The task that would be kept.
    pub kept_id: String,
    pub participants: Vec<Participant>,
    /// Why they cannot be combined as they are, as sentences.
    pub blockers: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Participant {
    pub thread: WorkThread,
    pub pull_request_keys: Vec<String>,
    pub session_count: u64,
}

/// The issues that several open tasks follow, in the order of their keys, and whether some are left out.
pub fn suggestions(snapshot: &StoreSnapshot, machine_id: &str) -> Result<(Vec<Suggestion>, bool), StoreError> {
    read(snapshot, "queryWorkThreadCombineSuggestions", |store| {
        let (mut suggestions, mut has_more) = (Vec::new(), false);
        for (ticket_key, threads) in open_by_ticket(store, machine_id)? {
            let mut answering = HashSet::new();
            for task in &threads {
                answering.insert(kept_id(store, &task.id)?.unwrap_or_else(|| task.id.clone()));
            }
            let Some(kept) = kept_of(&ticket_key, &threads).filter(|_| answering.len() > 1) else {
                continue;
            };
            if threads.len() > MAX_PARTICIPANTS {
                has_more = true;
                continue;
            }
            let mut blockers = blockers(store, &threads)?;
            blockers.truncate(MAX_BLOCKERS);
            suggestions.push(Suggestion {
                kept_id: kept.id.clone(),
                blockers,
                participants: threads
                    .into_iter()
                    .map(|thread| participant(store, thread))
                    .collect::<Result<_, _>>()?,
                ticket_key,
            });
        }
        let order = TextOrder::new()?;
        suggestions.sort_by(|left, right| order.compare(&left.ticket_key, &right.ticket_key));
        has_more |= suggestions.len() > MAX_SUGGESTIONS;
        suggestions.truncate(MAX_SUGGESTIONS);
        Ok((suggestions, has_more))
    })
}

/// The task that a combination keeps: the one that was made from the issue, or else the oldest one.
pub fn kept_of<'task>(ticket_key: &str, threads: &'task [WorkThread]) -> Option<&'task WorkThread> {
    let made_from_it = threads
        .iter()
        .find(|task| task.origin_key.as_deref() == Some(ticket_key));
    made_from_it.or_else(|| threads.iter().min_by_key(|task| (task.created_at, &task.id)))
}

/// What keeps these tasks from being combined.
pub fn blockers(store: &Connection, threads: &[WorkThread]) -> Result<Vec<String>, StoreFailure> {
    let mut blockers = Vec::new();
    for task in threads {
        let title = format!("“{}”", cut(&task.title, MAX_TITLE_IN_SENTENCE));
        match task.follow_state {
            FollowState::Following => {}
            FollowState::Waiting => blockers.push(format!("{title} is Waiting; resume following it first.")),
            FollowState::Done => blockers.push(format!("{title} is Done; resume following it first.")),
        }
        if task.intent == Some(TaskIntent::Review) {
            blockers.push(format!("{title} is a review; a review stays its own task."));
        }
        if task.note.is_some() {
            blockers.push(format!("{title} has a note; move or clear it first."));
        }
        let is_combined: bool = store
            .prepare_cached(
                "SELECT EXISTS (SELECT 1 FROM work_thread_combinations
                   WHERE separated_at IS NULL AND ?1 IN (kept_thread_id, member_thread_id))",
            )?
            .query_row([&task.id], |row| row.get(0))?;
        if is_combined {
            blockers.push(format!("{title} is already part of a combination."));
        }
    }
    if threads.len() > MAX_COMBINED {
        blockers.push(format!("More than {MAX_COMBINED} tasks follow this ticket."));
    }
    let ids: Vec<&str> = threads.iter().map(|task| task.id.as_str()).collect();
    let ids = json_list(&ids)?;
    let links: usize = store.query_row(
        "SELECT COUNT(DISTINCT kind || ' ' || CASE WHEN kind = 'pull-request' THEN lower(link_key) ELSE link_key END)
         FROM work_thread_links WHERE detached_at IS NULL AND thread_id IN (SELECT value FROM json_each(?))",
        [&ids],
        |row| row.get(0),
    )?;
    if links > MAX_LINKS {
        blockers.push(format!("Together they hold more than {MAX_LINKS} links."));
    }
    let mut refused = store.prepare_cached(
        "SELECT active.link_key FROM work_thread_links active JOIN work_thread_links detached
           ON detached.kind = active.kind AND detached.link_key = active.link_key AND detached.detached_at IS NOT NULL
           AND detached.thread_id != active.thread_id
         WHERE active.detached_at IS NULL AND active.thread_id IN (SELECT value FROM json_each(?1))
           AND detached.thread_id IN (SELECT value FROM json_each(?1))
         ORDER BY detached.thread_id, detached.detached_at DESC, detached.rowid",
    )?;
    let mut told = HashSet::new();
    for key in refused.query_map([&ids], |row| row.get::<_, String>(0))? {
        let key = key?;
        if told.insert(key.clone()) {
            blockers.push(format!("{key} is detached from one task but active on another."));
        }
    }
    Ok(blockers)
}

fn participant(store: &Connection, thread: WorkThread) -> Result<Participant, StoreFailure> {
    let mut links = store.prepare_cached(
        "SELECT kind, link_key FROM work_thread_links
         WHERE thread_id = ? AND detached_at IS NULL AND kind IN ('pull-request', 'session') ORDER BY rowid",
    )?;
    let mut rows = links.query([&thread.id])?;
    let (mut pull_request_keys, mut session_count) = (Vec::new(), 0);
    while let Some(row) = rows.next()? {
        if row.get_ref("kind")?.as_str().is_ok_and(|kind| kind == "session") {
            session_count += 1;
        } else {
            pull_request_keys.push(row.get("link_key")?);
        }
    }
    Ok(Participant {
        thread,
        pull_request_keys,
        session_count,
    })
}

/// The open tasks that follow each issue, by a stricter rule than [`Followers`]: the branch of a pull request counts only
/// when it names one issue. One that was ended is history, and joins no combination.
pub fn open_by_ticket(store: &Connection, machine_id: &str) -> Result<Vec<(String, Vec<WorkThread>)>, StoreFailure> {
    let zone = time_zone::of_host();
    let mut known: HashMap<String, Option<WorkThread>> = HashMap::new();
    let mut open = Vec::new();
    for (ticket, ids) in by_ticket(store, machine_id)? {
        let mut threads = Vec::new();
        for id in ids {
            let task = match known.get(&id) {
                Some(task) => task.clone(),
                None => {
                    let task = thread(store, &id, &zone)?;
                    known.insert(id, task.clone());
                    task
                }
            };
            threads.extend(task.filter(|task| task.follow_state != FollowState::Done));
        }
        open.push((ticket, threads));
    }
    Ok(open)
}

/// The tasks of each issue, both in the order they are found.
fn by_ticket(store: &Connection, machine_id: &str) -> Result<Vec<(String, Vec<String>)>, StoreFailure> {
    let pairs = |sql: &str| -> Result<Vec<(String, Option<String>)>, StoreFailure> {
        let mut statement = store.prepare(sql)?;
        let rows = statement.query_map(params![machine_id, MAX_LOOKED_AT], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    };
    let linked = pairs(
        "SELECT t.thread_id, t.origin_key AS ticket FROM work_threads t
           WHERE t.machine_id = ?1 AND t.origin = 'jira-issue'
         UNION SELECT l.thread_id, l.link_key FROM work_thread_links l JOIN work_threads t USING (thread_id)
           WHERE t.machine_id = ?1 AND l.kind = 'jira-issue' AND l.detached_at IS NULL
         ORDER BY 1, 2 LIMIT ?2",
    )?;
    let proposed = pairs(&format!("{PROPOSED} ORDER BY t.thread_id, l.link_key LIMIT ?2"))?;
    let refused: HashSet<(String, String)> = store
        .prepare(
            "SELECT l.thread_id, l.link_key FROM work_thread_links l JOIN work_threads t USING (thread_id)
             WHERE t.machine_id = ? AND l.kind = 'jira-issue' AND l.detached_at IS NOT NULL",
        )?
        .query_map([machine_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;

    let mut groups = Groups::default();
    for (id, ticket) in linked {
        groups.add(ticket.unwrap_or_default(), id);
    }
    for (id, head) in proposed {
        if let [issue] = *jira_issues_in(&head.unwrap_or_default()) {
            groups.add(JiraIssueKey::of_default_site(issue).to_string(), id);
        }
    }
    for (ticket, ids) in &mut groups.of_ticket {
        ids.retain(|id| !refused.contains(&(id.clone(), ticket.clone())));
    }
    Ok(groups.of_ticket)
}

#[derive(Default)]
struct Groups {
    of_ticket: Vec<(String, Vec<String>)>,
    places: HashMap<String, usize>,
    known: HashSet<(String, String)>,
}

impl Groups {
    fn add(&mut self, ticket: String, id: String) {
        if !self.known.insert((ticket.clone(), id.clone())) {
            return;
        }
        let next = self.of_ticket.len();
        let place = *self.places.entry(ticket.clone()).or_insert(next);
        match self.of_ticket.get_mut(place) {
            Some((_, ids)) => ids.push(id),
            None => self.of_ticket.push((ticket, vec![id])),
        }
    }
}
