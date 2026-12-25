//! What happened to a task and when, by the dates of the sources themselves and never by the ones of a look.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_domain::work_fact::{JiraIssueObservation, MilestoneKind, PullRequestObservation, PullRequestState};
use ai_usage_domain::work_reading::PullRequestStep;
use ai_usage_domain::work_thread::{
    EventKind, FollowState, LinkProvenance, TaskOrigin, ThreadEvent, ThreadLink, WorkThread,
};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::work::sessions::{Evidence, LinkedSession};

use super::requests::Request;
use super::tree::{Tree, began_at};
use super::{AfterDone, Checkout, DAY_MS, Fact, MAX_TEXT, Mark, MarkOf};

/// What happened to pull requests, the last ones. There is still room for the Sessions beside them.
const MAX_STEPS: usize = 192;
const MAX_MARKS: usize = 240;
/// How far back the timeline goes, with the day that is not over.
const MAX_DAYS: i64 = 366 + 1;
/// GitHub closes a pull request when it merges it.
const MERGE_CLOSES_WITHIN_MS: u64 = 60_000;

/// Something that happened to a pull request.
#[derive(Clone, Debug)]
pub struct StepOf {
    pub at: Instant,
    pub step: PullRequestStep,
    /// The key of the link to it.
    pub key: String,
    pub number: u64,
    pub title: Option<String>,
    /// Who did it, when GitHub says so.
    pub actor: Option<String>,
}

impl StepOf {
    /// `PR #12`
    pub fn name(&self) -> String {
        format!("PR #{}", self.number)
    }

    /// `PR #12 approved by somebody`
    pub(super) fn label(&self) -> String {
        let what = match self.step {
            PullRequestStep::Approved => "approved",
            PullRequestStep::ChangesRequested => "changes requested",
            PullRequestStep::Closed => "closed",
            PullRequestStep::Draft => "converted to draft",
            PullRequestStep::Merged => "merged",
            PullRequestStep::Opened => "opened",
            PullRequestStep::Ready => "ready for review",
            PullRequestStep::Reopened => "reopened",
        };
        let by = self.actor.as_ref().map(|actor| format!(" by {actor}"));
        format!("{} {what}{}", self.name(), by.unwrap_or_default())
    }
}

/// What happened to the pull requests of a task, the oldest step first.
pub(super) fn steps_of(pull_requests: &[Fact<PullRequestObservation>], order: &TextOrder) -> Vec<StepOf> {
    let mut steps: Vec<StepOf> = Vec::new();
    let mut known = HashSet::new();
    for fact in pull_requests {
        let Some(observed) = fact.observed() else {
            continue;
        };
        let mut add = |step: PullRequestStep, at: Option<Instant>, actor: Option<&String>| {
            let Some(at) = at else {
                return;
            };
            // Two links can lead to one pull request, and then the first one names its steps.
            if known.insert((observed.name(), step, at, actor.cloned())) {
                steps.push(StepOf {
                    at,
                    step,
                    key: fact.key.clone(),
                    number: observed.number,
                    title: observed.title.as_deref().and_then(said),
                    actor: actor.cloned(),
                });
            }
        };
        add(PullRequestStep::Opened, observed.created_at, None);
        add(PullRequestStep::Merged, observed.merged_at, None);
        let Some(history) = &observed.history else {
            // Then the last time that it was closed is the only one that is known.
            if observed.merged_at.is_none() && observed.state != Some(PullRequestState::Merged) {
                add(PullRequestStep::Closed, observed.closed_at, None);
            }
            continue;
        };
        for item in &history.items {
            let is_merge = item.kind == MilestoneKind::Closed
                && observed
                    .merged_at
                    .is_some_and(|merged_at| item.at.ms().abs_diff(merged_at.ms()) <= MERGE_CLOSES_WITHIN_MS);
            if !is_merge {
                add(item.kind.into(), Some(item.at), item.actor.as_ref());
            }
        }
    }
    steps.sort_by(|left, right| {
        left.at
            .cmp(&right.at)
            .then_with(|| order.compare(&left.key, &right.key))
            .then(left.step.cmp(&right.step))
    });
    let first = steps.len().saturating_sub(MAX_STEPS);
    steps.split_off(first)
}

/// The points of the timeline, the oldest one first. Where there are too many, those of the pull requests stay, then those
/// of the Sessions, and of each the last ones.
pub(super) fn marks(
    steps: &[StepOf],
    tree: &Tree,
    evidence: &Evidence,
    events: &[ThreadEvent],
    now: Instant,
    order: &TextOrder,
) -> Vec<Mark> {
    let recent = |marks: &mut dyn Iterator<Item = Mark>| {
        let since = now.ms() - MAX_DAYS * DAY_MS;
        let mut marks: Vec<Mark> = marks
            .filter(|mark| (since..=now.ms()).contains(&mark.at.ms()))
            .collect();
        marks.sort_by(|left, right| compare(right, left, order));
        marks
    };
    let mut marks = recent(&mut steps.iter().map(|step| Mark {
        at: step.at,
        label: step.label(),
        of: MarkOf::PullRequest {
            step: step.step,
            key: step.key.clone(),
            name: step.name(),
        },
    }));
    marks.extend(recent(&mut tree.roots.iter().filter_map(|root| {
        let session = evidence.sessions.get(root.session)?;
        Some(Mark {
            at: began_at(session)?,
            label: title_of(session).unwrap_or_else(|| format!("Session {}", session.id)),
            of: MarkOf::Session {
                harness: session.harness.clone(),
            },
        })
    })));
    marks.extend(recent(&mut events.iter().filter_map(|event| {
        let to = event.to.filter(|_| event.kind == EventKind::FollowState)?;
        let label = match to {
            FollowState::Following => "Following",
            FollowState::Waiting => "Waiting",
            FollowState::Done => "Follow-up ended",
        };
        Some(Mark {
            at: event.at,
            label: label.to_owned(),
            of: MarkOf::FollowState,
        })
    })));
    marks.truncate(MAX_MARKS);
    marks.sort_by(|left, right| compare(left, right, order));
    marks
}

fn compare(left: &Mark, right: &Mark, order: &TextOrder) -> Ordering {
    let harness = |mark: &Mark| match &mark.of {
        MarkOf::Session { harness } => Some(harness.clone()),
        MarkOf::FollowState | MarkOf::PullRequest { .. } => None,
    };
    let (of_left, of_right) = (harness(left), harness(right));
    // What happened comes before a Session of the same moment.
    (left.at, of_left.is_some())
        .cmp(&(right.at, of_right.is_some()))
        .then_with(|| order.compare(&left.label, &right.label))
        .then_with(|| order.compare(&of_left.unwrap_or_default(), &of_right.unwrap_or_default()))
}

/// The start of a title. `None` when it says nothing.
fn said(title: &str) -> Option<String> {
    Some(cut(trimmed(title), MAX_TEXT).into_owned()).filter(|title| !title.is_empty())
}

/// The title of a Session, as Claude Desktop gives it, or else its own.
pub(super) fn title_of(session: &LinkedSession) -> Option<String> {
    let desktop = session.desktop.as_ref();
    desktop
        .and_then(|desktop| said(&desktop.title))
        .or_else(|| said(&session.title))
}

/// When a Session was last active, as far as anybody knows.
pub(super) fn active_at(session: &LinkedSession) -> Option<Instant> {
    let desktop = session.desktop.as_ref().map(|desktop| desktop.last_activity_at);
    desktop.or(session.ended_at).or(session.started_at)
}

/// When something happened that a source dates: to what the task is linked to, and in its Sessions.
pub(super) fn dates(
    pull_requests: &[Fact<PullRequestObservation>],
    jira_issues: &[Fact<JiraIssueObservation>],
    checkouts: &[Checkout],
    evidence: &Evidence,
    requests: &[Request],
) -> Vec<Instant> {
    // Two links can lead to one thing, which then counts once.
    let mut of_things: HashMap<String, Option<Instant>> = HashMap::new();
    for observed in pull_requests.iter().filter_map(Fact::observed) {
        let at = observed
            .updated_at
            .max(observed.merged_at)
            .max(observed.created_at)
            .max(observed.closed_at);
        of_things.insert(format!("pr:{}", observed.name()), at);
    }
    for observed in jira_issues.iter().filter_map(Fact::observed) {
        of_things.insert(format!("jira:{}", observed.key), observed.updated_at);
    }
    for observed in checkouts.iter().filter_map(|checkout| checkout.fact.observed()) {
        let at = observed.last_commit_at.max(observed.counts_changed_at);
        of_things.insert(format!("checkout:{}:{}", observed.machine_id, observed.path), at);
    }
    of_things
        .into_values()
        .flatten()
        .chain(evidence.sessions.iter().filter_map(active_at))
        .chain(requests.iter().map(|request| request.asked_at))
        .chain(requests.iter().filter_map(|request| request.answered_at))
        .collect()
}

/// The last thing that happened to a task, by these dates and by its own history. That a source made the task, or a link of
/// it, is nothing that happened.
///
/// A page has it from the store, which reads it in another way: of a commit in a directory, for one, only the page knows
/// nothing. The two can differ, as they do in the TypeScript application.
pub(super) fn last_activity(
    thread: &WorkThread,
    links: &[ThreadLink],
    events: &[ThreadEvent],
    dates: &[Instant],
) -> Instant {
    let of_operator = |event: &&ThreadEvent| match event.kind {
        EventKind::FollowState | EventKind::Note | EventKind::Renamed | EventKind::WaitSatisfied => true,
        EventKind::Created => matches!(thread.origin, TaskOrigin::User | TaskOrigin::Session),
        EventKind::LinkAdded | EventKind::LinkDetached => links.iter().any(|link| {
            link.provenance == LinkProvenance::User && Some(link.key.as_str()) == event.link_key.as_deref()
        }),
        EventKind::Combined | EventKind::Separated => false,
    };
    let of_events = events.iter().filter(of_operator).map(|event| event.at);
    let without_dates = dates.is_empty().then_some(thread.created_at);
    let all = dates.iter().copied().chain(of_events).chain(without_dates);
    all.max().unwrap_or(thread.created_at)
}

/// What happened after the operator ended a task.
pub(super) fn after(done_at: Instant, dates: &[Instant]) -> Option<AfterDone> {
    let later: Vec<Instant> = dates.iter().copied().filter(|at| *at > done_at).collect();
    Some(AfterDone {
        count: later.len() as u64,
        last_at: later.into_iter().max()?,
    })
}
