//! Tasks that somebody gives, where there is no store to read them from. What is said of them is put together by the code
//! that reads a store, so a task reads the same whoever holds its records.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_fact::{CheckoutObservation, JiraIssueObservation, PullRequestObservation};
use ai_usage_domain::work_thread::{ThreadEvent, ThreadLink, WorkThread};
use ai_usage_store::StoreFailure;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::work::facts::{Latest, Run};
use ai_usage_store::work::sessions::Evidence;

use super::detail::{Detail, detail_of};
use super::gathering::{Facts, Found, Gathering};
use super::{Reference, Row, SourceStatus, page_of, requests, sources};

/// One task, with what a store holds of it.
#[derive(Clone, Debug)]
pub struct Given {
    pub thread: WorkThread,
    /// The tasks that are combined into it.
    pub combined: Vec<Reference>,
    /// The task that it is combined into.
    pub combined_into: Option<Reference>,
    /// Its own first, and then those of the tasks that are combined into it.
    pub links: Vec<ThreadLink>,
    /// What happened to all of them, in any order.
    pub events: Vec<ThreadEvent>,
    /// The Sessions that the links which hold lead to.
    pub evidence: Evidence,
}

/// What the sources on one machine were last found to say of anything that a task is linked to.
#[derive(Clone, Debug)]
pub struct Records {
    pub machine_id: String,
    pub pull_requests: Vec<Latest<PullRequestObservation>>,
    pub jira_issues: Vec<Latest<JiraIssueObservation>>,
    pub checkouts: Vec<Latest<CheckoutObservation>>,
    pub runs: Vec<Run>,
    /// When the Sessions were last read. None of them asked anything.
    pub read_at: Instant,
}

impl Records {
    /// At most `most` of these tasks, the one with the latest activity first, after the first `skipped` ones.
    pub fn page(
        &self,
        tasks: Vec<Given>,
        (skipped, most): (usize, usize),
        now: Instant,
    ) -> Result<(Vec<Row>, Vec<SourceStatus>), StoreFailure> {
        let tasks: Vec<Gathering> = tasks.into_iter().map(Gathering::from).collect();
        let mut found = self.found(&tasks, now)?;
        found.sort_by(|left, right| {
            let (left, right) = (&left.task, &right.task);
            (right.last_activity_at.cmp(&left.last_activity_at)).then_with(|| left.thread.id.cmp(&right.thread.id))
        });
        let shown: Vec<Found> = found.into_iter().skip(skipped).take(most).collect();
        let runs = (self.runs.clone(), 0);
        if shown.is_empty() {
            return Ok((
                Vec::new(),
                sources::of_no_task(&runs, &self.machine_id, Some(self.read_at)),
            ));
        }
        Ok(page_of(shown, &runs, &self.machine_id, now))
    }

    pub fn detail(&self, task: Given, now: Instant) -> Result<Option<Detail>, StoreFailure> {
        let task = Gathering::from(task);
        let found = self.found(std::slice::from_ref(&task), now)?.pop();
        let runs = (self.runs.clone(), 0);
        Ok(found.map(|found| detail_of(task, found, 0, (&runs, &self.machine_id), now)))
    }

    fn found(&self, tasks: &[Gathering], now: Instant) -> Result<Vec<Found>, StoreFailure> {
        let facts = Facts::of(
            self.pull_requests.clone(),
            self.jira_issues.clone(),
            self.checkouts.clone(),
            requests::none(tasks.iter().map(|task| &task.evidence), self.read_at),
        );
        let order = TextOrder::new()?;
        tasks.iter().map(|task| task.assemble(&facts, now, &order)).collect()
    }
}
