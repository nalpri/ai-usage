//! Making one task of those that follow one ticket, and several of it again. The counterpart of the combinations in
//! `work-thread-commands.ts`.
//!
//! The one that is kept answers for all. The others keep their links, their history and their state, and have them when they
//! are separated.

use std::collections::HashSet;

use ai_usage_domain::work_command::{Participant, WorkThreadFailure};
use ai_usage_domain::work_link::canonical;
use ai_usage_domain::work_thread::{LinkKind, Wait, WaitKind, WorkThread};
use ai_usage_store::StoreFailure;
use ai_usage_store::work::threads::{member_ids, thread};
use ai_usage_store::work::tickets::{blockers, kept_of, open_by_ticket};

use super::{Answer, Operator, done, refused};
use crate::work::threads::{Happened, comparable, note, save};

impl Operator<'_> {
    /// The operator agreed to exactly these tasks for this ticket. Whatever differs by now is refused, and never put right
    /// without a word.
    pub(super) fn combine(
        &self,
        kept: WorkThread,
        ticket: &str,
        participants: &[Participant],
        command_id: &str,
    ) -> Answer {
        let followers = open_by_ticket(self.store, self.machine_id)?;
        let followers = followers.into_iter().find(|(followed, _)| followed == ticket);
        let followers: HashSet<String> = followers
            .into_iter()
            .flat_map(|(_, tasks)| tasks)
            .map(|task| task.id)
            .collect();
        let mut tasks = Vec::new();
        for participant in participants {
            let task = thread(self.store, &participant.thread_id, &self.zone)?;
            let Some(task) = task.filter(|task| task.machine_id == self.machine_id) else {
                let message = "A task of this combination was not found";
                return refused(WorkThreadFailure::NotFound, message, kept.revision);
            };
            tasks.push(task);
        }
        if followers.len() != tasks.len() || tasks.iter().any(|task| !followers.contains(&task.id)) {
            let message = "The tasks following this ticket changed since the preview; review the combination again.";
            return refused(WorkThreadFailure::StalePreview, message, kept.revision);
        }
        for (task, participant) in tasks.iter().zip(participants) {
            if task.revision != participant.expected_revision {
                let message = format!("“{}” changed since the preview", task.title);
                return refused(WorkThreadFailure::RevisionConflict, message, task.revision);
            }
        }
        if kept_of(ticket, &tasks).is_none_or(|decided| decided.id != kept.id) {
            let message = "Another task now keeps this combination; review it again.";
            return refused(WorkThreadFailure::StalePreview, message, kept.revision);
        }
        let blockers = blockers(self.store, &tasks)?;
        if !blockers.is_empty() {
            return refused(WorkThreadFailure::InvalidTransition, blockers.join(" "), kept.revision);
        }

        let kept = self.advanced(kept)?;
        let now = self.now.to_string();
        let mut titles = Vec::new();
        for member in tasks.into_iter().filter(|task| task.id != kept.id) {
            self.store.execute(
                "INSERT INTO work_thread_combinations (
                   member_thread_id, kept_thread_id, ticket_key, combined_at, combine_command_id
                 ) VALUES (?, ?, ?, ?, ?)",
                [&member.id, &kept.id, ticket, &now, command_id],
            )?;
            let member = self.advanced(member)?;
            let reason = format!("Combined into “{}”", kept.title);
            self.tell(
                &member,
                Happened::Combined {
                    ticket,
                    reason: &reason,
                },
            )?;
            titles.push(format!("“{}”", member.title));
        }
        let reason = format!("Combined {}: {}", tasks_of(titles.len()), titles.join(", "));
        self.tell(
            &kept,
            Happened::Combined {
                ticket,
                reason: &reason,
            },
        )?;
        done(kept, true)
    }

    /// Ends a combination. What was done to the kept task meanwhile stays with it.
    pub(super) fn separate(&self, kept: WorkThread, expected_revision: u64, command_id: &str) -> Answer {
        if kept.revision != expected_revision {
            let message = "The task changed since this command was prepared";
            return refused(WorkThreadFailure::RevisionConflict, message, kept.revision);
        }
        let members = member_ids(self.store, &kept.id)?;
        if members.is_empty() {
            let message = "No task is combined into this one";
            return refused(WorkThreadFailure::InvalidTransition, message, kept.revision);
        }
        if let Some(wait) = &kept.waiting_on
            && !self.has_itself(&kept.id, wait)?
        {
            let message = "This task waits on a link that would leave with a separated task; change the wait first.";
            return refused(WorkThreadFailure::InvalidTransition, message, kept.revision);
        }

        self.store.execute(
            "UPDATE work_thread_combinations SET separated_at = ?, separate_command_id = ?
             WHERE kept_thread_id = ? AND separated_at IS NULL",
            [&self.now.to_string(), command_id, &kept.id],
        )?;
        let kept = self.advanced(kept)?;
        let reason = format!("Separated {}", tasks_of(members.len()));
        self.tell(&kept, Happened::Separated { reason: &reason })?;
        for member in members {
            if let Some(member) = thread(self.store, &member, &self.zone)? {
                let member = self.advanced(member)?;
                let reason = format!("Separated from “{}”", kept.title);
                self.tell(&member, Happened::Separated { reason: &reason })?;
            }
        }
        done(kept, true)
    }

    /// Whether the task has what it waits for without the ones that are combined into it.
    fn has_itself(&self, id: &str, wait: &Wait) -> Result<bool, StoreFailure> {
        let kind = match wait.kind {
            WaitKind::PullRequestReview => LinkKind::PullRequest,
            WaitKind::JiraUpdate => LinkKind::JiraIssue,
        };
        Ok(self.store.query_row(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM work_thread_links
                   WHERE thread_id = ? AND kind = ? AND detached_at IS NULL AND {} = ?)",
                comparable(kind)
            ),
            [id, kind.as_str(), &canonical(kind, &wait.link_key)],
            |row| row.get(0),
        )?)
    }

    /// The next revision of a task, so that a command about its state that was prepared before is refused.
    fn advanced(&self, task: WorkThread) -> Result<WorkThread, StoreFailure> {
        let next = WorkThread {
            revision: task.revision + 1,
            ..task
        };
        save(self.store, &next, self.now)?;
        Ok(next)
    }

    fn tell(&self, task: &WorkThread, happened: Happened<'_>) -> Result<(), StoreFailure> {
        note(self.store, &task.id, happened, self.now)
    }
}

fn tasks_of(count: usize) -> String {
    format!("{count} {}", if count == 1 { "task" } else { "tasks" })
}
