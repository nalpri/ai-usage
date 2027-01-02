//! The tasks as the operator reads them: what each one is linked to, what is left of it, and whose turn it is. The
//! counterpart of `work-thread-read.ts` and its neighbours of `packages/report-data`.
//!
//! Nothing of this is stored. A page is read in one snapshot, so its rows, its counts and its sources agree.

pub mod detail;
mod gathering;
pub mod given;
mod history;
mod markers;
pub mod reading;
pub mod requests;
mod sources;
mod tree;
mod volume;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_fact::{CheckoutObservation, JiraIssueObservation, Observation, PullRequestObservation};
use ai_usage_domain::work_reading::{CheckoutVia, PullRequestStep};
use ai_usage_domain::work_thread::{ThreadLink, WorkThread};
use ai_usage_store::local_machine::local_machine;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::work::facts::{self, Latest};
use ai_usage_store::work::sessions;
use ai_usage_store::work::threads::{self, Counts, PageQuery};
use ai_usage_store::work::tickets::{self, Assigned, Suggestion};
use ai_usage_store::{StoreError, StoreSnapshot};

use self::gathering::{Found, Gathered};
pub use self::history::StepOf;
use self::reading::Reading;
use self::requests::Request;
use self::sources::Runs;
pub use self::sources::SourceStatus;
pub use self::volume::Volume;

/// The issues of Jira that are shown for the operator to choose from.
const MAX_INTAKE: usize = 100;
/// Milliseconds after which nobody says that what was seen still holds.
const STALE_AFTER_MS: i64 = 7 * DAY_MS;
const DAY_MS: i64 = 86_400_000;
/// The UTF-16 units of a text about a Session.
const MAX_TEXT: usize = 1000;

#[derive(Clone, Debug)]
pub struct List {
    pub generated_at: Instant,
    pub machine_id: String,
    pub rows: Vec<Row>,
    pub next_cursor: Option<String>,
    pub counts: Counts,
    pub projects: Vec<String>,
    pub sources: Vec<SourceStatus>,
    /// The entries of the history of these tasks that no version can read any more.
    pub skipped_events: u64,
    /// The issues that are assigned to the operator and that no open task follows.
    pub intake: Known<Assigned>,
    /// The issues that several open tasks follow.
    pub suggestions: Known<Suggestion>,
}

/// Things that each name an issue of Jira, with what is known of it.
#[derive(Clone, Debug)]
pub struct Known<T> {
    pub items: Vec<(T, Option<JiraIssueObservation>)>,
    /// Whether some are left out.
    pub is_truncated: bool,
}

#[derive(Clone, Debug)]
pub struct Row {
    pub task: Task,
    pub reading: Reading,
}

/// A task with everything that was found of it.
#[derive(Clone, Debug)]
pub struct Task {
    pub thread: WorkThread,
    /// The tasks that are combined into this one. What they are linked to and what happened to them is part of it.
    pub combined: Vec<Reference>,
    /// Those that hold.
    pub links: Vec<ThreadLink>,
    pub pull_requests: Vec<Fact<PullRequestObservation>>,
    pub jira_issues: Vec<Fact<JiraIssueObservation>>,
    pub checkouts: Vec<Checkout>,
    /// The points of its timeline, the oldest one first.
    pub marks: Vec<Mark>,
    /// What its Sessions asked: first what is open, then the last one that was asked.
    pub requests: Vec<Request>,
    /// Whether everything that they asked could be read.
    pub are_requests_whole: bool,
    /// What happened after the operator ended it. That opens nothing again.
    pub after_done: Option<AfterDone>,
    pub first_activity_at: Instant,
    pub last_activity_at: Instant,
    /// The linked Sessions, and those that they started.
    pub session_count: u64,
    pub delegated_count: u64,
    /// The usage of all of them.
    pub volume: Volume,
}

#[derive(Clone, Debug)]
pub struct Reference {
    pub id: String,
    pub title: String,
}

/// What is known of something that a task is linked to.
#[derive(Clone, Debug)]
pub struct Fact<T> {
    pub key: String,
    /// `None` when nobody looked yet.
    pub known: Option<Latest<T>>,
}

impl<T: Observation> Fact<T> {
    /// What the last look that succeeded found.
    pub fn observed(&self) -> Option<&T> {
        self.known.as_ref()?.observed.as_ref()
    }

    /// The last look, whether it succeeded or not.
    pub fn last(&self) -> Option<&T> {
        self.known.as_ref().map(|known| &known.last)
    }

    fn is_current(&self) -> bool {
        self.last().is_some_and(Observation::is_observed)
    }
}

/// A directory in which somebody worked on the task.
#[derive(Clone, Debug)]
pub struct Checkout {
    pub fact: Fact<CheckoutObservation>,
    /// `None` for a Session that names an empty one.
    pub path: Option<String>,
    /// The last activity there of a Session of the task.
    pub last_session_activity_at: Option<Instant>,
    pub via: CheckoutVia,
}

#[derive(Clone, Debug)]
pub struct AfterDone {
    pub count: u64,
    pub last_at: Instant,
}

/// One point of the timeline.
#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub at: Instant,
    pub label: String,
    pub of: MarkOf,
}

#[derive(Clone, Debug, PartialEq)]
pub enum MarkOf {
    /// A Session of this harness began.
    Session { harness: String },
    /// The operator changed the state of the task.
    FollowState,
    /// Something happened to a pull request.
    PullRequest {
        step: PullRequestStep,
        key: String,
        name: String,
    },
}

/// One page of the tasks, as they are at `now`.
pub fn list(snapshot: &StoreSnapshot, query: &PageQuery, now: Instant) -> Result<List, StoreError> {
    let page = threads::page(snapshot, query)?;
    let machine_id = local_machine(snapshot)?.id;
    let runs = facts::runs(snapshot)?;
    let (rows, sources, skipped_events) = if page.rows.is_empty() {
        // The page still says whether a report was ever published.
        let sources = sources::of_no_task(&runs, &machine_id, sessions::served_at(snapshot)?);
        (Vec::new(), sources, 0)
    } else {
        let page_rows = page.rows.into_iter();
        let gathered = Gathered::read(
            snapshot,
            page_rows.map(|row| (row.thread, Some(row.last_activity_at))).collect(),
        )?;
        let skipped_events = gathered.skipped_events;
        let (rows, sources) = snapshot.read("queryWorkThreads", |_| {
            let order = TextOrder::new()?;
            let tasks = gathered
                .tasks
                .iter()
                .map(|task| task.assemble(&gathered.facts, now, &order));
            Ok(page_of(tasks.collect::<Result<_, _>>()?, &runs, &machine_id, now))
        })?;
        (rows, sources, skipped_events)
    };
    Ok(List {
        generated_at: now,
        suggestions: known(
            snapshot,
            &machine_id,
            tickets::suggestions(snapshot, &machine_id)?,
            |suggestion| &suggestion.ticket_key,
        )?,
        counts: threads::counts(snapshot)?,
        intake: known(
            snapshot,
            &machine_id,
            tickets::intake(snapshot, &machine_id, MAX_INTAKE)?,
            |assigned| &assigned.key,
        )?,
        projects: threads::projects(snapshot)?,
        machine_id,
        rows,
        next_cursor: page.next_cursor,
        sources,
        skipped_events,
    })
}

/// The tasks of a page, each read by what the page says of its sources.
fn page_of(found: Vec<Found>, runs: &Runs, machine_id: &str, now: Instant) -> (Vec<Row>, Vec<SourceStatus>) {
    let sources = sources::of_tasks(runs, machine_id, &found);
    let rows = found.into_iter().map(|found| Row {
        reading: reading::read(&found.task, &sources, now),
        task: found.task,
    });
    (rows.collect(), sources)
}

/// Tells what is known of the issue that each item names. The site is not looked at: whatever it is, the issue of that name
/// on the default one is meant.
fn known<T>(
    snapshot: &StoreSnapshot,
    machine_id: &str,
    (items, is_truncated): (Vec<T>, bool),
    key_of: impl Fn(&T) -> &str,
) -> Result<Known<T>, StoreError> {
    let default_site: Vec<(&str, &str)> = items
        .iter()
        .filter_map(|item| gathering::issue_of_default_site(key_of(item)))
        .map(|issue| (machine_id, issue))
        .collect();
    let issues = facts::jira_issues(snapshot, &default_site)?.items;
    let issue_of = |key: &str| {
        let name = key.rsplit_once('/').map_or(key, |(_, name)| name);
        let known = issues.iter().find(|issue| issue.last.key == name)?;
        known.observed.clone()
    };
    let items = items.into_iter().map(|item| {
        let issue = issue_of(key_of(&item));
        (item, issue)
    });
    Ok(Known {
        items: items.collect(),
        is_truncated,
    })
}
