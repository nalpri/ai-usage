//! The ends that a job does not come to by itself: somebody cancels it, the engine ends, or one before it ended without a
//! word. Only a process that this engine started is ever stopped, and no other one is taken over. A job that is lost holds
//! its place until nothing carries its mark any more.

use std::collections::HashMap;
use std::sync::PoisonError;

use ai_usage_control::output::{JobCancellation, Output};
use ai_usage_domain::review::{JobState, ReleaseEvidence};
use ai_usage_sources::reviews::ProcessScan;
use ai_usage_store::delegations::{Jobs, Query, query_delegation_jobs};
use ai_usage_store_writer::delegations::{
    mark_delegation_jobs_lost, release_delegation_job_reservation, request_delegation_cancel,
};
use tokio::sync::oneshot;

use super::policy::{MAX_JOBS, told};
use super::{Answer, Delegations};
use crate::commands::CommandFailure;
use crate::store::WriteError;

/// The states of a job that may have a process.
const LIVE: [JobState; 3] = [JobState::Requested, JobState::Starting, JobState::Running];
const WITHOUT_MARKER: &str =
    "no launch marker was recorded, so the process cannot be looked for; the target stays reserved";
const WITHOUT_PROCESS: &str =
    "engine stopped before this job had a tracked process; verify in the harness (the target stays reserved)";

impl Delegations {
    /// Asks the client of a job to end. It gets a moment for that, and what it said until then is kept.
    pub(crate) async fn cancel(&self, id: &str) -> Answer {
        let answer = |result, state| {
            Ok(Output::DelegationCancel {
                job_id: id.to_owned(),
                result,
                state,
            })
        };
        if self.host.jobs.pid_of(id).is_some() {
            let (job, at) = (id.to_owned(), self.host.now().to_string());
            let marking = self
                .host
                .store
                .write(move |writer| request_delegation_cancel(writer, &job, &at));
            let marked = marking.await?;
            self.host.jobs.stop(id);
            self.host.tell(format_args!(
                "usage-engine delegation=cancelling job={id} applied={}",
                marked["applied"]
            ));
            let state = marked["state"].as_str().and_then(JobState::parse);
            return answer(JobCancellation::Cancelling, Some(state.unwrap_or(JobState::Running)));
        }
        let Some(job) = self.job(id).await? else {
            return answer(JobCancellation::NotFound, None);
        };
        let state = job["state"].as_str().and_then(JobState::parse);
        let state = state.ok_or(CommandFailure::NotAnswered)?;
        let is_out_of_reach = if state == JobState::Lost {
            job["releasedAt"].is_null() && !self.host.settle_job(id, job["launchMarker"].as_str()).await?
        } else {
            // Nothing leads to its process from here. The next start of an engine says what became of it.
            LIVE.contains(&state)
        };
        let result = if is_out_of_reach {
            JobCancellation::NotCancellableLost
        } else {
            JobCancellation::AlreadyEnded
        };
        answer(result, Some(state))
    }

    /// Takes the jobs that an engine before this one did not end for lost. Each one keeps its place, unless no process
    /// carries its mark. Before the first command, and once: it means every job that is not over.
    pub(crate) async fn recover(&self) -> Result<(), WriteError> {
        let (machine_id, at) = (self.host.machine.current().id, self.host.now().to_string());
        let live = self.live().await?;
        let mut scans = HashMap::new();
        for job in live.jobs.iter().chain(&live.unreadable) {
            if let (Some(id), Some(marker)) = (job["jobId"].as_str(), job["launchMarker"].as_str()) {
                scans.insert(id.to_owned(), self.host.look_for(marker).await);
            }
        }
        let directories = self.directories.clone();
        let recovery = self.host.store.write(move |writer| {
            let lost = mark_delegation_jobs_lost(writer, &machine_id, &at, |row| {
                let found = scans.get(&row.id).map_or_else(|| WITHOUT_MARKER.to_owned(), told);
                format!("engine restarted while {}; {found}", row.state)
            })?;
            let lost: Vec<&str> = lost["lost"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|id| id.as_str())
                .collect();
            let is_gone = |id: &str| scans.get(id) == Some(&ProcessScan::Absent);
            for id in &lost {
                if is_gone(id) {
                    release_delegation_job_reservation(writer, id, &at, ReleaseEvidence::ProcessAbsent, None)?;
                }
                // Also when its client still runs: nobody reads any more what that one leaves there.
                directories.remove(id);
            }
            Ok((lost.len(), lost.iter().filter(|id| !is_gone(id)).count()))
        });
        let (lost, held) = recovery.await?;
        if lost > 0 {
            self.host.tell(format_args!(
                "usage-engine delegation=lost count={lost} held={held} phase=startup"
            ));
        }
        Ok(())
    }

    /// Stops the clients, and returns once the end of each one is written. A job that still has none is lost then. Nothing
    /// starts any more.
    ///
    /// It does not wait for the reviews, which end at the same time. What it tells comes after what they tell, as in the
    /// TypeScript engine: `reviews` closes once they have told it.
    pub(crate) async fn shut_down(&self, reviews: oneshot::Receiver<()>) -> Result<(), WriteError> {
        let stopped = self.host.jobs.stop_all().await;
        let left = self.lose_what_is_left().await;
        drop(reviews.await);
        let untold = std::mem::take(&mut *self.untold.lock().unwrap_or_else(PoisonError::into_inner));
        for line in untold {
            self.host.tell(format_args!("{line}"));
        }
        let left = left?;
        if left > 0 {
            self.host.tell(format_args!(
                "usage-engine delegation=lost count={left} stopped={stopped} phase=shutdown"
            ));
        } else if stopped > 0 {
            self.host.tell(format_args!(
                "usage-engine delegation=stopped count={stopped} phase=shutdown"
            ));
        }
        Ok(())
    }

    /// Says how many there were.
    async fn lose_what_is_left(&self) -> Result<usize, WriteError> {
        let left = self.live().await?.jobs.len();
        if left > 0 {
            let (machine_id, at) = (self.host.machine.current().id, self.host.now().to_string());
            let lose = self.host.store.write(move |writer| {
                mark_delegation_jobs_lost(writer, &machine_id, &at, |_| WITHOUT_PROCESS.to_owned())
            });
            lose.await?;
        }
        Ok(left)
    }

    /// The jobs of this machine that are not over.
    async fn live(&self) -> Result<Jobs, WriteError> {
        let live = Query {
            limit: Some(MAX_JOBS),
            machine_id: Some(self.host.machine.current().id),
            states: LIVE.map(|state| state.as_str().to_owned()).to_vec(),
            ..Query::default()
        };
        self.host.look(move |store| query_delegation_jobs(store, &live)).await
    }
}
