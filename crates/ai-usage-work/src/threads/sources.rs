//! What the page says of the sources that its tasks are read from.

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_fact::{Observation, RemoteOutcome};
use ai_usage_domain::work_reading::{TaskSource, TaskSourceState};
use ai_usage_store::work::facts::Run;

use super::gathering::Found;
use super::{Fact, Task};

#[derive(Clone, Debug)]
pub struct SourceStatus {
    pub source: TaskSource,
    pub state: TaskSourceState,
    pub last_run_at: Option<Instant>,
    pub message: Option<String>,
}

/// How each source did when it last ran, and how many of the records of that cannot be read.
pub(super) type Runs = (Vec<Run>, u64);

/// The sources of a page without a task. `served_at` is when the served report was made.
pub(super) fn of_no_task(runs: &Runs, machine_id: &str, served_at: Option<Instant>) -> Vec<SourceStatus> {
    let mut sources = of_facts(runs, machine_id, &[]);
    sources.push(SourceStatus {
        source: TaskSource::Sessions,
        state: if served_at.is_some() {
            TaskSourceState::Ok
        } else {
            TaskSourceState::NeverRun
        },
        last_run_at: served_at,
        message: None,
    });
    sources
}

pub(super) fn of_tasks(runs: &Runs, machine_id: &str, tasks: &[Found]) -> Vec<SourceStatus> {
    let mut sources = of_facts(runs, machine_id, tasks);
    let last_run_at = tasks
        .iter()
        .find_map(|found| found.served_at)
        .or_else(|| tasks.iter().filter_map(|found| found.desktop_observed_at).max());
    let is_truncated = tasks
        .iter()
        .any(|found| found.truncated.contains(&TaskSource::Sessions));
    let mut messages = Vec::new();
    if is_truncated {
        messages.push("Some linked session evidence was unavailable or exceeded the read bounds.");
    }
    if tasks.iter().any(|found| found.has_sessions) {
        // Neither a report nor the registry of Desktop says whether a process runs.
        messages.push("Running state is unknown for the linked sessions.");
    }
    sources.push(SourceStatus {
        source: TaskSource::Sessions,
        state: match last_run_at {
            _ if is_truncated => TaskSourceState::Truncated,
            Some(_) => TaskSourceState::Ok,
            None => TaskSourceState::NeverRun,
        },
        last_run_at,
        message: (!messages.is_empty()).then(|| messages.join(" ")),
    });
    sources
}

fn of_facts((runs, skipped): &Runs, machine_id: &str, tasks: &[Found]) -> Vec<SourceStatus> {
    let status = |(source, id)| {
        let is_truncated = tasks.iter().any(|found| found.truncated.contains(&source));
        let run = runs.iter().find(|run| run.source == id && run.machine_id == machine_id);
        let Some(run) = run else {
            let is_unreadable = *skipped > 0;
            return SourceStatus {
                source,
                state: match is_unreadable {
                    _ if is_truncated => TaskSourceState::Truncated,
                    true => TaskSourceState::Unavailable,
                    false => TaskSourceState::NeverRun,
                },
                last_run_at: None,
                message: is_unreadable.then(|| "Some source run records could not be read.".to_owned()),
            };
        };
        let is_unauthenticated =
            || run.is_unauthenticated || tasks.iter().any(|found| is_unauthenticated(&found.task, source));
        let state = if run.is_disabled {
            TaskSourceState::Disabled
        } else if run.failed > 0 {
            if is_unauthenticated() {
                TaskSourceState::Unauthenticated
            } else {
                TaskSourceState::Failed
            }
        } else if is_truncated {
            TaskSourceState::Truncated
        } else {
            TaskSourceState::Ok
        };
        SourceStatus {
            source,
            state,
            last_run_at: Some(run.ran_at),
            message: run.message.clone(),
        }
    };
    [
        (TaskSource::Checkouts, SourceId::CheckoutsStatus),
        (TaskSource::Github, SourceId::GithubPullRequests),
        (TaskSource::Jira, SourceId::JiraIssues),
    ]
    .map(status)
    .into()
}

/// Whether the last look at something of the task was refused for want of an account.
fn is_unauthenticated(task: &Task, source: TaskSource) -> bool {
    fn any<T: Observation>(facts: &[Fact<T>]) -> bool {
        let refused = RemoteOutcome::Unauthenticated.as_str();
        facts
            .iter()
            .filter_map(Fact::last)
            .any(|last| last.outcome() == refused)
    }
    match source {
        TaskSource::Github => any(&task.pull_requests),
        TaskSource::Jira => any(&task.jira_issues),
        TaskSource::Checkouts | TaskSource::Sessions => false,
    }
}
