//! The tasks that a demo starts with. `tasks.json` holds what the TypeScript application makes up, as it writes it there:
//! `tests/golden/demo-tasks.js`.

use std::collections::{HashMap, HashSet, VecDeque};

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::vocabulary::Vocabulary;
use ai_usage_domain::work_fact::{
    CheckoutObservation, History, JiraIssueObservation, Milestone, Observation, PullRequestObservation,
};
use ai_usage_domain::work_thread::{ThreadEvent, ThreadLink, Wait, WorkThread};
use ai_usage_store::work::facts::{Latest, Run};
use ai_usage_store::work::sessions::{Campaign, LinkedSession, Volume};
use ai_usage_store::work::tickets::Assigned;
use ai_usage_work::threads::given::Records;
use serde_json::Value;

use super::{Identities, Stored, Tasks};

const TASKS: &str = include_str!("tasks.json");

/// The file is part of the program, so this never happens to who starts a demo.
#[derive(Debug, thiserror::Error)]
pub(crate) enum UnreadTask {
    #[error("The tasks of the demo are no JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("The tasks of the demo lack {0:?}, or hold something else there")]
    Member(&'static str),
}

/// One object of the file.
#[derive(Clone, Copy)]
struct Item<'file>(&'file Value);

impl<'file> Item<'file> {
    /// `None` for a member that is null or not there.
    fn maybe<T>(
        self,
        name: &'static str,
        read: impl FnOnce(&'file Value) -> Option<T>,
    ) -> Result<Option<T>, UnreadTask> {
        let value = self.0.get(name).filter(|value| !value.is_null());
        value
            .map(|value| read(value).ok_or(UnreadTask::Member(name)))
            .transpose()
    }

    fn must<T>(self, name: &'static str, read: impl FnOnce(&'file Value) -> Option<T>) -> Result<T, UnreadTask> {
        self.maybe(name, read)?.ok_or(UnreadTask::Member(name))
    }

    fn text(self, name: &'static str) -> Result<String, UnreadTask> {
        self.must(name, text)
    }

    fn each<T>(self, name: &'static str, read: impl Fn(Self) -> Result<T, UnreadTask>) -> Result<Vec<T>, UnreadTask> {
        let items = self.must(name, Value::as_array)?;
        items.iter().map(|item| read(Item(item))).collect()
    }

    fn inside(self, name: &'static str) -> Result<Self, UnreadTask> {
        self.must(name, |value| Some(Item(value)))
    }

    fn maybe_inside<T>(
        self,
        name: &'static str,
        read: impl Fn(Self) -> Result<T, UnreadTask>,
    ) -> Result<Option<T>, UnreadTask> {
        self.maybe(name, |value| Some(Item(value)))?.map(read).transpose()
    }
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

fn instant(value: &Value) -> Option<Instant> {
    Instant::parse(value.as_str()?)
}

fn word<T: Vocabulary>(value: &Value) -> Option<T> {
    T::from_text(value.as_str()?)
}

impl Tasks {
    /// `new_id` names the tasks that are made later.
    pub(super) fn of_file(new_id: impl FnMut() -> String + Send + 'static) -> Result<Self, UnreadTask> {
        let file: Value = serde_json::from_str(TASKS)?;
        let file = Item(&file);
        let tasks = file.each("tasks", stored_of)?;
        let count_of = |held: fn(&Stored) -> usize| tasks.iter().map(|task| held(task) as u64).sum();
        let directory_of = |item: Item<'_>| Ok((item.text("key")?, item.text("checkoutPath")?));
        Ok(Self {
            ids: Identities {
                last_link: count_of(|task| task.links.len()),
                last_event: count_of(|task| task.events.len()),
                new_task: Box::new(new_id),
            },
            tasks,
            combined: Vec::new(),
            sessions: file.each("sessions", session_of)?,
            directories: file
                .each("branchCheckouts", directory_of)?
                .into_iter()
                .collect::<HashMap<_, _>>(),
            assigned: file.each("intake", |item| {
                Ok(Assigned {
                    key: item.text("key")?,
                    first_seen_at: item.must("firstSeenAt", instant)?,
                })
            })?,
            dismissed: HashSet::new(),
            answered: VecDeque::new(),
            records: Records {
                machine_id: file.text("machineId")?,
                pull_requests: file.each("pullRequests", |item| pull_request_of(item).map(seen))?,
                jira_issues: file.each("jiraIssues", |item| issue_of(item).map(seen))?,
                checkouts: file.each("checkouts", |item| checkout_of(item).map(seen))?,
                runs: file.each("runs", run_of)?,
                read_at: file.must("now", instant)?,
            },
        })
    }
}

/// The only look at a thing.
fn seen<T: Observation + Clone>(look: T) -> Latest<T> {
    Latest {
        observed: look.is_observed().then(|| look.clone()),
        last: look,
    }
}

fn stored_of(item: Item<'_>) -> Result<Stored, UnreadTask> {
    Ok(Stored {
        thread: thread_of(item.inside("thread")?)?,
        links: item.each("links", link_of)?,
        events: item.each("events", event_of)?,
    })
}

fn thread_of(item: Item<'_>) -> Result<WorkThread, UnreadTask> {
    let wait_of = |wait: Item<'_>| {
        Ok(Wait {
            kind: wait.must("kind", word)?,
            link_key: wait.text("linkKey")?,
            since: wait.must("since", instant)?,
        })
    };
    Ok(WorkThread {
        id: item.text("threadId")?,
        machine_id: item.text("machineId")?,
        title: item.text("title")?,
        objective: item.maybe("objective", text)?,
        project: item.maybe("projectLabel", text)?,
        intent: item.maybe("intent", word)?,
        origin: item.must("origin", word)?,
        origin_key: item.maybe("originKey", text)?,
        follow_state: item.must("followState", word)?,
        revision: item.must("followRevision", Value::as_u64)?,
        waiting_for: item.maybe("waitingFor", text)?,
        waiting_on: item.maybe_inside("waitingOn", wait_of)?,
        done_at: item.maybe("doneAt", instant)?,
        done_reason: item.maybe("doneReason", text)?,
        note: item.maybe("note", text)?,
        created_at: item.must("createdAt", instant)?,
        updated_at: item.must("updatedAt", instant)?,
    })
}

fn link_of(item: Item<'_>) -> Result<ThreadLink, UnreadTask> {
    Ok(ThreadLink {
        id: item.text("linkId")?,
        thread_id: item.text("threadId")?,
        kind: item.must("kind", word)?,
        key: item.text("key")?,
        provenance: item.must("provenance", word)?,
        created_at: item.must("createdAt", instant)?,
        detached_at: item.maybe("detachedAt", instant)?,
    })
}

fn event_of(item: Item<'_>) -> Result<ThreadEvent, UnreadTask> {
    Ok(ThreadEvent {
        id: item.text("eventId")?,
        thread_id: item.text("threadId")?,
        at: item.must("at", instant)?,
        kind: item.must("kind", word)?,
        from: item.maybe("fromState", word)?,
        to: item.maybe("toState", word)?,
        link_key: item.maybe("linkKey", text)?,
        reason: item.maybe("reason", text)?,
        acknowledged: Vec::new(),
    })
}

fn session_of(item: Item<'_>) -> Result<LinkedSession, UnreadTask> {
    let member = item.inside("member")?;
    let campaign = item.inside("campaign")?;
    let volume_of = |volume: Item<'_>| {
        let cost = volume.inside("apiValue")?.must("knownCost", Value::as_f64)?;
        Ok(Volume {
            price: ApiPrice::new(true, 0, cost).map_err(|_| UnreadTask::Member("knownCost"))?,
            is_partial: volume.must("partial", Value::as_bool)?,
            is_unavailable: volume.must("usageUnavailable", Value::as_bool)?,
            may_be_owned_by_root: volume.must("rootOwnedCandidate", Value::as_bool)?,
        })
    };
    Ok(LinkedSession {
        machine_id: member.text("machineId")?,
        harness: item.text("harness")?,
        id: member.text("sourceSessionId")?,
        parent_id: member.maybe("parentSourceSessionId", text)?,
        title: member.text("title")?,
        first_prompt: None,
        project: member.maybe("projectLabel", text)?,
        origin: member.maybe("origin", text)?,
        branch: None,
        checkout: None,
        started_at: member.maybe("startedAt", instant)?,
        ended_at: member.maybe("activeAt", |at| Instant::from_ms(at.as_i64()?))?,
        active_ms: member.maybe("durationMs", Value::as_f64)?,
        // All of them are Sessions of Codex.
        delegated: member.each("delegatedSessions", |started| started.text("sourceSessionId"))?,
        desktop: None,
        volume: item.maybe_inside("volume", volume_of)?,
        campaign: Some(Campaign {
            key: campaign.text("key")?,
            is_root: campaign.must("root", Value::as_bool)?,
            members: None,
        }),
    })
}

fn pull_request_of(item: Item<'_>) -> Result<PullRequestObservation, UnreadTask> {
    let history_of = |history: Item<'_>| {
        Ok(History {
            is_complete: history.must("complete", Value::as_bool)?,
            items: history.each("items", |item| {
                Ok(Milestone {
                    actor: item.maybe("actor", text)?,
                    at: item.must("at", instant)?,
                    kind: item.must("kind", word)?,
                })
            })?,
        })
    };
    Ok(PullRequestObservation {
        machine_id: item.text("machineId")?,
        host: item.text("host")?,
        repository: item.text("repository")?,
        number: item.must("number", Value::as_u64)?,
        observed_at: item.must("observedAt", instant)?,
        outcome: item.must("outcome", word)?,
        outcome_message: None,
        account: item.maybe("accountLabel", text)?,
        state: item.maybe("state", word)?,
        is_draft: item.maybe("draft", Value::as_bool)?,
        review_decision: item.maybe("reviewDecision", text)?,
        merged_at: item.maybe("mergedAt", instant)?,
        updated_at: item.maybe("updatedAt", instant)?,
        created_at: item.maybe("createdAt", instant)?,
        closed_at: item.maybe("closedAt", instant)?,
        title: item.maybe("title", text)?,
        url: item.maybe("url", text)?,
        head: item.maybe("headRef", text)?,
        base: item.maybe("baseRef", text)?,
        checks: item.maybe("checksRollup", word)?,
        role: item.maybe("discoveryRole", word)?,
        mergeable: item.maybe("mergeable", word)?,
        merge_state: item.maybe("mergeStateStatus", text)?,
        unresolved_threads: item.maybe("unresolvedReviewThreads", Value::as_u64)?,
        is_from_fork: None,
        history: item.maybe_inside("history", history_of)?,
    })
}

fn issue_of(item: Item<'_>) -> Result<JiraIssueObservation, UnreadTask> {
    Ok(JiraIssueObservation {
        machine_id: item.text("machineId")?,
        key: item.text("key")?,
        observed_at: item.must("observedAt", instant)?,
        outcome: item.must("outcome", word)?,
        outcome_message: None,
        status: item.maybe("status", text)?,
        category: item.maybe("statusCategory", word)?,
        summary: item.maybe("summary", text)?,
        updated_at: item.maybe("updatedAt", instant)?,
        assignee: item.maybe("assigneeLabel", text)?,
        sprint: item.maybe("sprint", text)?,
        parent: item.maybe("parentKey", text)?,
        comment_count: item.maybe("commentCount", Value::as_u64)?,
        comments: Vec::new(),
        url: item.maybe("url", text)?,
        is_handed_off: false,
    })
}

fn checkout_of(item: Item<'_>) -> Result<CheckoutObservation, UnreadTask> {
    Ok(CheckoutObservation {
        machine_id: item.text("machineId")?,
        path: item.text("checkoutPath")?,
        observed_at: item.must("observedAt", instant)?,
        outcome: item.must("outcome", word)?,
        branch: item.maybe("branch", text)?,
        head: item.maybe("headSha", text)?,
        upstream: item.maybe("upstream", text)?,
        ahead: item.maybe("ahead", Value::as_u64)?,
        behind: item.maybe("behind", Value::as_u64)?,
        staged: item.maybe("stagedCount", Value::as_u64)?,
        modified: item.maybe("modifiedCount", Value::as_u64)?,
        untracked: item.maybe("untrackedCount", Value::as_u64)?,
        last_commit_at: item.maybe("lastCommitAt", instant)?,
        is_dirty: item.maybe("dirty", Value::as_bool)?,
        counts_changed_at: None,
    })
}

fn run_of(item: Item<'_>) -> Result<Run, UnreadTask> {
    Ok(Run {
        source: item.must("sourceId", |id| SourceId::parse(id.as_str()?))?,
        machine_id: item.text("machineId")?,
        ran_at: item.must("ranAt", instant)?,
        is_disabled: item.must("disabled", Value::as_bool)?,
        is_unauthenticated: false,
        observed: item.must("observed", Value::as_u64)?,
        failed: item.must("failed", Value::as_u64)?,
        message: item.maybe("message", text)?,
    })
}
