//! What the operator does to the tasks of Work. The counterpart of `work-thread-commands.ts` in `packages/usage-store/src`.
//!
//! A command is kept with its answer, so that one that comes again changes nothing more, whatever it says then. What cannot
//! be done is refused in words, and changes nothing but that record.

mod combining;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::from_str;
use ai_usage_domain::work_command::{FollowStateChange, Link, WorkThreadCommand, WorkThreadFailure, WorkThreadResult};
use ai_usage_domain::work_link::canonical;
use ai_usage_domain::work_thread::{FollowState, LinkKind, LinkProvenance, WorkThread, is_id};
use ai_usage_platform::time_zone;
use ai_usage_store::work::json_list;
use ai_usage_store::work::threads::{invalid, kept_id, link_among, member_ids, thread};
use ai_usage_store::{StoreError, StoreFailure};
use jiff::tz::TimeZone;
use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::Value;

use super::threads::{Happened, Linked, NewThread, comparable, detached, has_room, link, note, save};
use crate::StoreWriter;

/// The name that the TypeScript store has for it.
const APPLY: &str = "applyWorkThreadCommand";
/// An answer about the intake is about no task, and has a revision all the same.
const REVISION_OF_NO_TASK: u64 = 1;

type Answer = Result<WorkThreadResult, StoreFailure>;

/// Does what the operator asks, or says why not.
pub fn carry_out(
    writer: &mut StoreWriter,
    machine_id: &str,
    command: &WorkThreadCommand,
    now: Instant,
) -> Result<WorkThreadResult, StoreError> {
    writer.transaction(APPLY, |store| {
        if let Some(answer) = answered(store, command.id())? {
            return Ok(answer);
        }
        let operator = Operator {
            store,
            machine_id,
            now,
            zone: time_zone::of_host(),
        };
        let answer = operator.asks(command)?;
        let kept = serde_json::to_string(&answer)
            .map_err(|error| StoreFailure::corrupt(format!("An answer cannot be written: {error}")))?;
        store.execute(
            "INSERT INTO work_thread_commands (command_id, result_json, recorded_at) VALUES (?, ?, ?)",
            [command.id(), &kept, &now.to_string()],
        )?;
        Ok(answer)
    })
}

/// What was answered to the command when it came first. It is not done once more.
fn answered(store: &Connection, id: &str) -> Result<Option<WorkThreadResult>, StoreFailure> {
    let kept: Option<String> = store
        .query_row(
            "SELECT result_json FROM work_thread_commands WHERE command_id = ?",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    kept.map(|kept| again(&kept).ok_or_else(|| invalid("command result")))
        .transpose()
}

fn again(kept: &str) -> Option<WorkThreadResult> {
    let kept: Value = from_str(kept).ok()?;
    let revision = |name: &str| kept.get(name)?.as_u64().filter(|revision| *revision > 0);
    let text = |name: &str| kept.get(name)?.as_str();
    let is_null = |name: &str| kept.get(name).map(Value::is_null);
    if kept.get("ok")?.as_bool()? {
        return Some(WorkThreadResult::Done {
            applied: false,
            follow_revision: revision("followRevision")?,
            thread_id: if is_null("threadId")? {
                None
            } else {
                Some(text("threadId").filter(|id| is_id(id))?.to_owned())
            },
        });
    }
    Some(WorkThreadResult::Refused {
        current_revision: if is_null("currentRevision")? {
            None
        } else {
            Some(revision("currentRevision")?)
        },
        failure: WorkThreadFailure::parse(text("failure")?)?,
        message: text("message")?.to_owned(),
    })
}

fn done(task: WorkThread, applied: bool) -> Answer {
    Ok(WorkThreadResult::Done {
        applied,
        follow_revision: task.revision,
        thread_id: Some(task.id),
    })
}

fn refused(failure: WorkThreadFailure, message: impl Into<String>, current_revision: impl Into<Option<u64>>) -> Answer {
    Ok(WorkThreadResult::Refused {
        current_revision: current_revision.into(),
        failure,
        message: message.into(),
    })
}

/// One command, in the transaction that keeps it.
struct Operator<'a> {
    store: &'a Connection,
    machine_id: &'a str,
    now: Instant,
    /// The one of this machine, for a stored time that names no offset.
    zone: TimeZone,
}

impl Operator<'_> {
    fn asks(&self, command: &WorkThreadCommand) -> Answer {
        match command {
            WorkThreadCommand::Create {
                intent,
                links,
                objective,
                project_label,
                title,
                ..
            } => {
                let task = NewThread {
                    machine_id: self.machine_id,
                    title,
                    objective: objective.as_deref(),
                    project: project_label.as_deref(),
                    intent: *intent,
                    origin: None,
                    began_at: self.now,
                };
                self.create(&task, links)
            }
            WorkThreadCommand::DismissIntake { dismissed, key, .. } => self.dismiss(key, *dismissed),
            WorkThreadCommand::SetFollowState(change) => {
                self.of(&change.thread_id, |task| self.change_state(task, change))
            }
            WorkThreadCommand::Link {
                key, kind, thread_id, ..
            } => self.of(thread_id, |task| self.link(task, *kind, key)),
            WorkThreadCommand::DetachLink { link_id, thread_id, .. } => {
                self.of(thread_id, |task| self.detach_link(task, link_id))
            }
            WorkThreadCommand::DetachSession { key, thread_id, .. } => {
                self.of(thread_id, |task| self.detach_session(task, key))
            }
            WorkThreadCommand::SetNote { note, thread_id, .. } => {
                self.of(thread_id, |task| self.write_note(task, note.as_deref()))
            }
            WorkThreadCommand::Rename { thread_id, title, .. } => self.of(thread_id, |task| self.rename(task, title)),
            WorkThreadCommand::Combine {
                command_id,
                participants,
                thread_id,
                ticket_key,
            } => self.of(thread_id, |kept| {
                self.combine(kept, ticket_key, participants, command_id)
            }),
            WorkThreadCommand::Separate {
                command_id,
                expected_revision,
                thread_id,
            } => self.of(thread_id, |kept| self.separate(kept, *expected_revision, command_id)),
        }
    }

    /// Does something to a task. One that is combined into another one takes no commands.
    fn of(&self, id: &str, act: impl FnOnce(WorkThread) -> Answer) -> Answer {
        let Some(task) = thread(self.store, id, &self.zone)? else {
            return refused(WorkThreadFailure::NotFound, "The work thread was not found", None);
        };
        let Some(kept) = kept_id(self.store, &task.id)? else {
            return act(task);
        };
        let title = thread(self.store, &kept, &self.zone)?.map_or(kept, |kept| kept.title);
        let message = format!("This task was combined into “{title}”; act on that task or separate it first.");
        refused(WorkThreadFailure::TaskCombined, message, task.revision)
    }

    fn create(&self, task: &NewThread<'_>, links: &[Link]) -> Answer {
        let id = task.store(self.store, self.now)?;
        let mut known = Vec::new();
        for Link { key, kind } in links {
            let key = canonical(*kind, key);
            if !known.contains(&(*kind, key.clone())) {
                let linked = Linked::of(*kind, &key);
                link(self.store, &id, linked, LinkProvenance::User, self.now)?;
                known.push((*kind, key));
            }
        }
        note(self.store, &id, Happened::Created { reason: None }, self.now)?;
        Ok(WorkThreadResult::Done {
            applied: true,
            follow_revision: 1,
            thread_id: Some(id),
        })
    }

    /// Hides a ticket from the intake, or shows it again. One that no look has found yet can be hidden before.
    fn dismiss(&self, key: &str, is_dismissed: bool) -> Answer {
        let was_dismissed: Option<bool> = self
            .store
            .query_row(
                "SELECT dismissed_at IS NOT NULL FROM work_jira_intake WHERE machine_id = ? AND link_key = ?",
                [self.machine_id, key],
                |row| row.get(0),
            )
            .optional()?;
        let now = self.now.to_string();
        let dismissed_at = is_dismissed.then_some(&now);
        if was_dismissed.is_none() {
            self.store.execute(
                "INSERT INTO work_jira_intake (machine_id, link_key, first_seen_at, assigned, assigned_at, dismissed_at)
                 VALUES (?1, ?2, ?3, 0, ?3, ?4)",
                params![self.machine_id, key, now, dismissed_at],
            )?;
        } else if was_dismissed != Some(is_dismissed) {
            self.store.execute(
                "UPDATE work_jira_intake SET dismissed_at = ? WHERE machine_id = ? AND link_key = ?",
                params![dismissed_at, self.machine_id, key],
            )?;
        }
        Ok(WorkThreadResult::Done {
            applied: was_dismissed != Some(is_dismissed),
            follow_revision: REVISION_OF_NO_TASK,
            thread_id: None,
        })
    }

    fn change_state(&self, task: WorkThread, change: &FollowStateChange) -> Answer {
        let (from, to) = (task.follow_state, change.to);
        if task.revision != change.expected_revision {
            let message = "The follow state changed since this command was prepared";
            return refused(WorkThreadFailure::RevisionConflict, message, task.revision);
        }
        if from == to || (from == FollowState::Done && to != FollowState::Following) {
            let message = "This follow-state transition is not allowed";
            return refused(WorkThreadFailure::InvalidTransition, message, task.revision);
        }
        let is_done = to == FollowState::Done;
        let next = WorkThread {
            follow_state: to,
            revision: task.revision + 1,
            done_at: is_done.then_some(self.now),
            done_reason: change.reason.clone().filter(|_| is_done),
            waiting_for: change.waiting_for.clone(),
            waiting_on: change.waiting_on.clone(),
            ..task
        };
        self.changed(
            next,
            Happened::StateChanged {
                from,
                to,
                reason: change.reason.as_deref(),
                acknowledged: &change.acknowledged_remainders,
            },
        )
    }

    fn link(&self, task: WorkThread, kind: LinkKind, key: &str) -> Answer {
        let key = canonical(kind, key);
        let is_linked: bool = self.store.query_row(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM work_thread_links
                   WHERE thread_id = ? AND kind = ? AND {} = ? AND detached_at IS NULL)",
                comparable(kind)
            ),
            [&task.id, kind.as_str(), &key],
            |row| row.get(0),
        )?;
        if is_linked {
            return done(task, false);
        }
        if !has_room(self.store, &task.id)? {
            let message = "The thread has reached its active link limit";
            return refused(WorkThreadFailure::InvalidLink, message, task.revision);
        }
        link(
            self.store,
            &task.id,
            Linked::of(kind, &key),
            LinkProvenance::User,
            self.now,
        )?;
        self.changed(
            task,
            Happened::Linked {
                key: &key,
                reason: None,
            },
        )
    }

    /// Takes away a link of the task. Those combined into it show their links as its own, so that every one with the same
    /// key goes with it, or it would stay through another one.
    fn detach_link(&self, task: WorkThread, link_id: &str) -> Answer {
        let group = self.group(&task.id)?;
        let Some(taken) = link_among(self.store, link_id, &group, &self.zone)? else {
            let message = "The link does not belong to this thread";
            return refused(WorkThreadFailure::InvalidLink, message, task.revision);
        };
        if !taken.is_active() {
            return done(task, false);
        }
        self.store.execute(
            &format!(
                "UPDATE work_thread_links SET detached_at = ? WHERE detached_at IS NULL AND kind = ? AND {} = ?
                   AND thread_id IN (SELECT value FROM json_each(?))",
                comparable(taken.kind)
            ),
            [
                &self.now.to_string(),
                taken.kind.as_str(),
                &taken.key,
                &json_list(&group)?,
            ],
        )?;
        self.changed(task, Happened::Detached { key: &taken.key })
    }

    /// Takes a Session from the task. It may be there through a branch only, without a link of its own: the one that is
    /// written then, already detached, keeps it from coming back.
    fn detach_session(&self, task: WorkThread, key: &str) -> Answer {
        let group = json_list(&self.group(&task.id)?)?;
        let taken = self.store.execute(
            "UPDATE work_thread_links SET detached_at = ? WHERE kind = 'session' AND link_key = ? AND detached_at IS NULL
               AND thread_id IN (SELECT value FROM json_each(?))",
            [&self.now.to_string(), key, &group],
        )?;
        if taken == 0 {
            let was_detached: bool = self.store.query_row(
                "SELECT EXISTS (SELECT 1 FROM work_thread_links
                   WHERE kind = 'session' AND link_key = ? AND thread_id IN (SELECT value FROM json_each(?)))",
                [key, &group],
                |row| row.get(0),
            )?;
            if was_detached {
                return done(task, false);
            }
            detached(self.store, &task.id, Linked::Session(key), self.now)?;
        }
        self.changed(task, Happened::Detached { key })
    }

    fn write_note(&self, task: WorkThread, text: Option<&str>) -> Answer {
        if task.note.as_deref() == text {
            return done(task, false);
        }
        let next = WorkThread {
            note: text.map(str::to_owned),
            ..task
        };
        self.changed(next, Happened::Noted { note: text })
    }

    fn rename(&self, task: WorkThread, title: &str) -> Answer {
        if task.title == title {
            return done(task, false);
        }
        let next = WorkThread {
            title: title.to_owned(),
            ..task
        };
        self.changed(next, Happened::Renamed { title })
    }

    /// Writes the task as it is now, and what happened to it.
    fn changed(&self, task: WorkThread, happened: Happened<'_>) -> Answer {
        save(self.store, &task, self.now)?;
        note(self.store, &task.id, happened, self.now)?;
        done(task, true)
    }

    /// The task and those combined into it.
    fn group(&self, id: &str) -> Result<Vec<String>, StoreFailure> {
        let mut group = vec![id.to_owned()];
        group.extend(member_ids(self.store, id)?);
        Ok(group)
    }
}
