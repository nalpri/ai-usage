//! What the looks at pull requests and at issues of Jira do to the tasks that wait. The counterpart of
//! `work-thread-waits.ts` in `packages/usage-store/src`.
//!
//! A task that waits for the review of a pull request, or for another status of an issue, is followed again once a look
//! shows one that came after the wait began.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::{IssueKey, IssueLook};
use ai_usage_domain::pull_request::{PullRequestLink, PullRequestLook, State};
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::cut;
use ai_usage_domain::work_link::canonical;
use ai_usage_domain::work_thread::{FollowState, LinkKind, Wait, WaitKind, WorkThread};
use ai_usage_platform::time_zone;
use ai_usage_store::work::threads::{OPERATION, answering_for, invalid};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, Rows, params};

use super::threads::{Happened, note, save};
use crate::StoreWriter;

const READ_WAITS: &str = "queryWorkThreadWaitCandidates";
const END_WAITS: &str = "applyWorkThreadWaitObservations";

/// The tasks whose waits are judged in one run.
const MAX_WAITS: usize = 500;
/// The looks at one of these that a wait is judged by.
const MAX_FACTS: usize = 6;
/// What GitHub says of the reviews when they were asked for, and what somebody may wait for.
const UNDECIDED: &str = "REVIEW_REQUIRED";
const DECISIONS: [&str; 2] = ["APPROVED", "CHANGES_REQUESTED"];
/// The UTF-16 units of a status in what is noted.
const MAX_STATUS: usize = 96;

/// A task that waits for something, as it was before the look at it.
#[derive(Clone, Debug)]
pub struct Waiting {
    thread_id: String,
    revision: u64,
    /// The link to what it waits for.
    link_id: String,
    kind: WaitKind,
    /// The canonical key of what it waits for.
    key: String,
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
    /// Of a pull request. An issue has none.
    state: Option<String>,
    /// What the reviews of a pull request decided, or the status of an issue.
    says: Option<String>,
}

/// What a task is linked to that waits like this.
const fn awaited(kind: WaitKind) -> LinkKind {
    match kind {
        WaitKind::JiraUpdate => LinkKind::JiraIssue,
        WaitKind::PullRequestReview => LinkKind::PullRequest,
    }
}

/// The tasks that wait for a review of one of these, and whether there are more than are judged.
pub fn waiting_for_reviews(
    writer: &mut StoreWriter,
    machine_id: &str,
    links: &[PullRequestLink],
) -> Result<(Vec<Waiting>, bool), StoreError> {
    let keys = links.iter().map(PullRequestLink::key);
    waiting_for(writer, machine_id, WaitKind::PullRequestReview, keys)
}

/// The tasks that wait for another status of one of these, and whether there are more than are judged.
pub fn waiting_for_issues(
    writer: &mut StoreWriter,
    machine_id: &str,
    keys: &[IssueKey],
) -> Result<(Vec<Waiting>, bool), StoreError> {
    let keys = keys.iter().map(IssueKey::link);
    waiting_for(writer, machine_id, WaitKind::JiraUpdate, keys)
}

fn waiting_for(
    writer: &mut StoreWriter,
    machine_id: &str,
    kind: WaitKind,
    keys: impl Iterator<Item = String>,
) -> Result<(Vec<Waiting>, bool), StoreError> {
    let link_kind = awaited(kind);
    let keys: Vec<String> = keys.map(|key| canonical(link_kind, &key).into_owned()).collect();
    if keys.is_empty() {
        return Ok((Vec::new(), false));
    }
    let keys = serde_json::Value::from(keys).to_string();
    let (link_key, awaited_key) = match kind {
        WaitKind::JiraUpdate => ("link.link_key", "json_extract(thread.waiting_on_json, '$.linkKey')"),
        WaitKind::PullRequestReview => (
            "lower(link.link_key)",
            "lower(json_extract(thread.waiting_on_json, '$.linkKey'))",
        ),
    };
    writer.transaction(READ_WAITS, |store| {
        let mut statement = store.prepare(&format!(
            "SELECT * FROM (
               SELECT thread.thread_id, thread.updated_at, link.link_id, ROW_NUMBER() OVER (
                 PARTITION BY thread.thread_id ORDER BY link.created_at, link.link_id) AS candidate_rank
               FROM work_threads thread JOIN work_thread_links link ON link.thread_id IN (
                 SELECT thread.thread_id UNION ALL SELECT member_thread_id FROM work_thread_combinations
                 WHERE kept_thread_id = thread.thread_id AND separated_at IS NULL)
               WHERE thread.machine_id = ?1 AND thread.follow_state = 'waiting'
                 AND NOT EXISTS (SELECT 1 FROM work_thread_combinations
                   WHERE member_thread_id = thread.thread_id AND separated_at IS NULL)
                 AND json_extract(thread.waiting_on_json, '$.kind') = ?2
                 AND link.kind = ?3 AND link.detached_at IS NULL
                 AND {link_key} = {awaited_key} AND {link_key} IN (SELECT value FROM json_each(?4))
             ) WHERE candidate_rank = 1 ORDER BY updated_at, thread_id LIMIT ?5",
        ))?;
        let mut rows = statement.query(params![
            machine_id,
            kind.as_str(),
            link_kind.as_str(),
            keys,
            MAX_WAITS + 1
        ])?;
        let mut waiting = Vec::new();
        let mut known: HashMap<String, Vec<Fact>> = HashMap::new();
        while let Some(row) = rows.next()? {
            if waiting.len() == MAX_WAITS {
                return Ok((waiting, true));
            }
            let thread = answering_for(store, &row.get::<_, String>("thread_id")?)?.ok_or_else(|| invalid("row"))?;
            let wait = thread.waiting_on.ok_or_else(|| invalid("wait candidate"))?;
            let key = canonical(link_kind, &wait.link_key).into_owned();
            let facts = match known.get(&key) {
                Some(facts) => facts.clone(),
                None => stored_facts(store, machine_id, kind, &key, None)?,
            };
            known.insert(key.clone(), facts.clone());
            waiting.push(Waiting {
                thread_id: thread.id,
                revision: thread.revision,
                link_id: row.get("link_id")?,
                kind,
                key,
                since: wait.since,
                facts,
            });
        }
        Ok((waiting, false))
    })
}

/// The last looks at one of these that showed it, or those of one instant.
fn stored_facts(
    store: &Connection,
    machine_id: &str,
    kind: WaitKind,
    key: &str,
    at: Option<Instant>,
) -> Result<Vec<Fact>, StoreFailure> {
    let at = at.map(|at| at.to_string());
    match kind {
        WaitKind::JiraUpdate => {
            let Some(issue) = IssueKey::of_link(key) else {
                return Ok(Vec::new());
            };
            let mut statement = store.prepare_cached(
                "SELECT observed_at, updated_at, NULL, NULL, status FROM jira_issue_observations
                 WHERE machine_id = ?1 AND issue_key = ?2 AND outcome = 'observed' AND (?3 IS NULL OR observed_at = ?3)
                 ORDER BY observed_at DESC, id DESC LIMIT ?4",
            )?;
            facts_of(statement.query(params![machine_id, issue.as_str(), at, MAX_FACTS])?)
        }
        WaitKind::PullRequestReview => {
            let Some(link) = PullRequestLink::of_key(key) else {
                return Ok(Vec::new());
            };
            let mut statement = store.prepare_cached(
                "SELECT observed_at, updated_at, merged_at, state, review_decision FROM pull_request_observations
                 WHERE machine_id = ?1 AND lower(host) = ?2 AND lower(repository) = ?3 AND number = ?4
                   AND outcome = 'observed' AND (?5 IS NULL OR observed_at = ?5)
                 ORDER BY observed_at DESC, id DESC LIMIT ?6",
            )?;
            let PullRequestLink {
                host,
                repository,
                number,
            } = link;
            facts_of(statement.query(params![machine_id, host, repository, number, at, MAX_FACTS])?)
        }
    }
}

fn facts_of(mut rows: Rows<'_>) -> Result<Vec<Fact>, StoreFailure> {
    let zone = time_zone::of_host();
    let date = |text: Option<String>| {
        let read = |text: String| instant_ms_in(&text, &zone).and_then(Instant::from_ms);
        text.map(|text| read(text).ok_or_else(|| invalid("wait fact date")))
            .transpose()
    };
    let mut facts = Vec::new();
    while let Some(row) = rows.next()? {
        facts.push(Fact {
            looked_at: date(row.get(0)?)?.ok_or_else(|| invalid("wait fact observation date"))?,
            updated_at: date(row.get(1)?)?,
            merged_at: date(row.get(2)?)?,
            state: row.get(3)?,
            says: row.get(4)?,
        });
    }
    Ok(facts)
}

/// Follows the tasks again whose wait for a review has ended, as these looks show, which are stored. Gives the number of
/// those of which nobody can tell: there is a review, and no look from the time of the wait shows that there was none
/// before.
///
/// A task that somebody changed since it was read stays as it is.
pub fn end_waits_for_reviews(
    writer: &mut StoreWriter,
    machine_id: &str,
    waiting: &[Waiting],
    looks: &[PullRequestLook],
    now: Timestamp,
) -> Result<u64, StoreError> {
    let seen = looks.iter().filter_map(|look| {
        let found = look.found.as_ref().ok()?;
        let fact = Fact {
            looked_at: look.looked_at,
            updated_at: Some(found.updated_at),
            merged_at: found.merged_at,
            state: Some(found.state.as_str().to_owned()),
            says: found.review_decision.clone(),
        };
        Some((canonical(LinkKind::PullRequest, &look.link.key()).into_owned(), fact))
    });
    end_waits(writer, machine_id, waiting, &seen.collect::<Vec<_>>(), now)
}

/// The same for the tasks that wait for another status of an issue. One whose status is told without a look from the time
/// of the wait that shows another one is among those of which nobody can tell. While one waits, all of
/// them are refused with a look that the store does not take.
pub fn end_waits_for_issues(
    writer: &mut StoreWriter,
    machine_id: &str,
    waiting: &[Waiting],
    looks: &[IssueLook],
    now: Timestamp,
) -> Result<u64, StoreError> {
    if !waiting.is_empty() && !looks.iter().all(IssueLook::is_storable) {
        let refused = StoreFailure::Stated {
            reason: StoreErrorReason::InvalidInput,
            message: "Invalid Jira wait observation".to_owned(),
            operation: Some(OPERATION),
        };
        return writer.transaction(END_WAITS, |_| Err(refused));
    }
    let seen = looks.iter().filter_map(|look| {
        let found = look.found.as_ref().ok()?;
        let fact = Fact {
            looked_at: look.looked_at,
            updated_at: found.updated_at,
            merged_at: None,
            state: None,
            says: found.status.as_ref().map(|status| status.name.clone()),
        };
        Some((look.key.link(), fact))
    });
    end_waits(writer, machine_id, waiting, &seen.collect::<Vec<_>>(), now)
}

fn end_waits(
    writer: &mut StoreWriter,
    machine_id: &str,
    waiting: &[Waiting],
    seen: &[(String, Fact)],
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
            for (key, fact) in seen {
                if *key == waiting.key && fact.looked_at <= now {
                    // Another look at the same instant was there first, and this one was not stored.
                    let stored = stored_facts(store, machine_id, waiting.kind, key, Some(fact.looked_at))?;
                    facts.extend(stored.contains(fact).then(|| fact.clone()));
                }
            }
            let reason = match end_of_wait(waiting.kind, waiting.since, facts, now) {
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
                key: &waiting.key,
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
        wait.kind == waiting.kind
            && wait.since == waiting.since
            && canonical(awaited(wait.kind), &wait.link_key) == waiting.key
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

/// Whether what was seen until now shows something that happened after the wait began. Any other status of an issue counts.
fn end_of_wait(kind: WaitKind, since: Instant, mut facts: Vec<Fact>, now: Instant) -> Ended {
    facts.retain(|fact| fact.looked_at <= now);
    facts.sort_by_key(|fact| fact.looked_at);
    let is_after = |at: Instant| at > since && at <= now;
    let mut known: Vec<(Instant, &str)> = Vec::new();
    let mut ended = Ended::Not;
    for fact in &facts {
        if fact.state.as_deref() == Some(State::Merged.as_str()) {
            if let Some(merged_at) = fact.merged_at.filter(|at| is_after(*at)) {
                return Ended::Because(format!("Pull request MERGED at {merged_at}"));
            }
            continue;
        }
        let Some(says) = fact.says.as_deref() else {
            continue;
        };
        let is_awaited = kind == WaitKind::JiraUpdate || DECISIONS.contains(&says);
        if is_awaited && fact.updated_at.is_none_or(is_after) {
            // A look is dated when it began. What happened while it was read may be later, and not later than now.
            let previous = fact.updated_at.and_then(|updated_at| {
                let is_before = |(looked_at, said): &&(Instant, &str)| {
                    *looked_at >= since && *looked_at < fact.looked_at && *looked_at <= updated_at && *said != says
                };
                Some((known.iter().rfind(is_before)?, updated_at))
            });
            if let Some(((looked_at, said), updated_at)) = previous {
                return Ended::Because(match kind {
                    WaitKind::JiraUpdate => format!(
                        "Jira status {} -> {}; source updated at {updated_at}; previous observed at {looked_at}",
                        cut(said, MAX_STATUS),
                        cut(says, MAX_STATUS)
                    ),
                    WaitKind::PullRequestReview => format!(
                        "Pull request review {says}; source updated at {updated_at}; previous {said} observed at {looked_at}"
                    ),
                });
            }
            ended = Ended::Unproven;
        }
        if is_awaited || says == UNDECIDED {
            known.push((fact.looked_at, says));
        }
    }
    ended
}
