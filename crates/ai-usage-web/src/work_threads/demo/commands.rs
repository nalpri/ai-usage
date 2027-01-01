//! What the operator of a demo does with its tasks. The words of the refusals are those of the TypeScript demo, which are
//! not all those of the store.

use ai_usage_domain::work_command::{
    FollowStateChange, Link, Participant, WorkThreadCommand, WorkThreadFailure, WorkThreadResult,
};
use ai_usage_domain::work_thread::{
    EventKind, FollowState, LinkKind, LinkProvenance, MAX_LINKS, TaskOrigin, ThreadEvent, ThreadLink, WaitKind,
    WorkThread,
};

use super::{Stored, Tasks};

const MAX_TASKS: usize = 200;
/// The commands that change nothing when they are sent again, the last ones.
const MAX_ANSWERED: usize = 2000;

/// The refusal is an answer like the other one.
type Outcome = Result<WorkThreadResult, WorkThreadResult>;

/// An entry of the history of a task, without what every entry has.
struct Entry {
    kind: EventKind,
    from: Option<FollowState>,
    to: Option<FollowState>,
    link_key: Option<String>,
    reason: Option<String>,
    acknowledged: Vec<String>,
}

impl Entry {
    const fn of(kind: EventKind) -> Self {
        Self {
            kind,
            from: None,
            to: None,
            link_key: None,
            reason: None,
            acknowledged: Vec::new(),
        }
    }

    fn about(kind: EventKind, link_key: &str) -> Self {
        Self {
            link_key: Some(link_key.to_owned()),
            ..Self::of(kind)
        }
    }

    fn because(self, reason: impl Into<Option<String>>) -> Self {
        Self {
            reason: reason.into(),
            ..self
        }
    }
}

impl Tasks {
    /// Does what is asked, once: the same command again is answered as before, and has nothing more to do.
    pub(super) fn answer(&mut self, command: WorkThreadCommand) -> WorkThreadResult {
        let id = command.id().to_owned();
        if let Some((_, answered)) = self.answered.iter().find(|(known, _)| *known == id) {
            let mut answer = answered.clone();
            if let WorkThreadResult::Done { applied, .. } = &mut answer {
                *applied = false;
            }
            return answer;
        }
        let answer = self.apply(command).unwrap_or_else(|refusal| refusal);
        self.answered.push_back((id, answer.clone()));
        if self.answered.len() > MAX_ANSWERED {
            self.answered.pop_front();
        }
        answer
    }

    fn apply(&mut self, command: WorkThreadCommand) -> Outcome {
        match command {
            WorkThreadCommand::DismissIntake { key, dismissed, .. } => Ok(WorkThreadResult::Done {
                applied: if dismissed {
                    self.dismissed.insert(key)
                } else {
                    self.dismissed.remove(&key)
                },
                follow_revision: 1,
                thread_id: None,
            }),
            WorkThreadCommand::Create {
                intent,
                links,
                objective,
                project_label,
                title,
                ..
            } => {
                let now = self.records.read_at;
                let thread = WorkThread {
                    // The task has its name once it is clear that there is room for it.
                    id: String::new(),
                    machine_id: self.records.machine_id.clone(),
                    title,
                    objective,
                    project: project_label,
                    intent,
                    origin: TaskOrigin::User,
                    origin_key: None,
                    follow_state: FollowState::Following,
                    revision: 1,
                    waiting_for: None,
                    waiting_on: None,
                    done_at: None,
                    done_reason: None,
                    note: None,
                    created_at: now,
                    updated_at: now,
                };
                self.create(thread, links)
            }
            WorkThreadCommand::SetFollowState(change) => self.set_follow_state(change),
            WorkThreadCommand::Link {
                key, kind, thread_id, ..
            } => self.link(&thread_id, Link { key, kind }),
            WorkThreadCommand::DetachLink { link_id, thread_id, .. } => {
                let task = self.own(&thread_id)?;
                let Some(link) = task.links.iter().find(|link| link.id == link_id) else {
                    return Err(task.refused(WorkThreadFailure::InvalidLink, "This source is not linked to the task."));
                };
                if !link.is_active() {
                    return Ok(task.done(false));
                }
                let key = link.key.clone();
                self.detach(&thread_id, &key, |link| link.id == link_id)
            }
            WorkThreadCommand::DetachSession { key, thread_id, .. } => {
                let task = self.own(&thread_id)?;
                if !task.keys(LinkKind::Session).any(|known| known == key) {
                    return Ok(task.done(false));
                }
                self.detach(&thread_id, &key, |link| {
                    link.kind == LinkKind::Session && link.key == key && link.is_active()
                })
            }
            WorkThreadCommand::SetNote { note, thread_id, .. } => {
                let task = self.own(&thread_id)?;
                if task.thread.note == note {
                    return Ok(task.done(false));
                }
                let entry = Entry::of(EventKind::Note).because(note.clone());
                self.change(&thread_id, entry, |task| task.thread.note = note)
            }
            WorkThreadCommand::Rename { thread_id, title, .. } => {
                let task = self.own(&thread_id)?;
                if task.thread.title == title {
                    return Ok(task.done(false));
                }
                let entry = Entry::of(EventKind::Renamed).because(title.clone());
                self.change(&thread_id, entry, |task| task.thread.title = title)
            }
            WorkThreadCommand::Combine {
                participants,
                thread_id,
                ticket_key,
                ..
            } => self.combine(&thread_id, &ticket_key, &participants),
            WorkThreadCommand::Separate {
                expected_revision,
                thread_id,
                ..
            } => self.separate(&thread_id, expected_revision),
        }
    }

    /// The task, if it takes commands.
    fn own(&self, id: &str) -> Result<&Stored, WorkThreadResult> {
        let Some(task) = self.task(id) else {
            return Err(not_found());
        };
        match self.kept_for(id) {
            Some(kept) => Err(task.refused(
                WorkThreadFailure::TaskCombined,
                format!(
                    "This task was combined into “{}”; act on that task or separate it first.",
                    kept.thread.title
                ),
            )),
            None => Ok(task),
        }
    }

    /// Changes a task and writes that into its history.
    fn change(&mut self, id: &str, entry: Entry, edit: impl FnOnce(&mut Stored)) -> Outcome {
        let now = self.records.read_at;
        let Some(task) = self.tasks.iter_mut().find(|task| task.thread.id == id) else {
            return Err(not_found());
        };
        edit(task);
        self.ids.last_event += 1;
        task.events.push(ThreadEvent {
            id: numbered("13000000", self.ids.last_event),
            thread_id: id.to_owned(),
            at: now,
            kind: entry.kind,
            from: entry.from,
            to: entry.to,
            link_key: entry.link_key,
            reason: entry.reason,
            acknowledged: entry.acknowledged,
        });
        task.thread.updated_at = now;
        Ok(task.done(true))
    }

    /// Tasks that are done count too.
    fn create(&mut self, mut thread: WorkThread, links: Vec<Link>) -> Outcome {
        if self.tasks.len() >= MAX_TASKS {
            return Err(WorkThreadResult::Refused {
                current_revision: None,
                failure: WorkThreadFailure::InvalidTransition,
                message: format!(
                    "Synthetic demo has reached its limit of {MAX_TASKS} tasks. Restart the demo to create more."
                ),
            });
        }
        let id = (self.ids.new_task)();
        thread.id.clone_from(&id);
        self.tasks.push(Stored {
            thread,
            links: Vec::new(),
            events: Vec::new(),
        });
        let entry = Entry {
            to: Some(FollowState::Following),
            ..Entry::of(EventKind::Created)
        };
        let created = self.change(&id, entry, |_| {})?;
        for link in links {
            self.attach(&id, link)?;
        }
        Ok(created)
    }

    fn link(&mut self, id: &str, link: Link) -> Outcome {
        let task = self.own(id)?;
        let links = self.active_links_of(task);
        let is_known = links
            .iter()
            .any(|known| known.kind == link.kind && known.key == link.key);
        if !is_known && links.len() >= MAX_LINKS {
            return Err(task.refused(
                WorkThreadFailure::InvalidLink,
                "This task has reached its linked source limit.",
            ));
        }
        self.attach(id, link)
    }

    /// A source that was detached gets another link, and the old one stays in the history.
    fn attach(&mut self, id: &str, Link { key, kind }: Link) -> Outcome {
        let task = self.own(id)?;
        let mut links = self.active_links_of(task).into_iter();
        if links.any(|known| known.kind == kind && known.key == key) {
            return Ok(task.done(false));
        }
        self.ids.last_link += 1;
        let link = ThreadLink {
            id: numbered("14000000", self.ids.last_link),
            thread_id: id.to_owned(),
            kind,
            key,
            provenance: LinkProvenance::User,
            created_at: self.records.read_at,
            detached_at: None,
        };
        let entry = Entry::about(EventKind::LinkAdded, &link.key);
        self.change(id, entry, |task| task.links.push(link))
    }

    fn detach(&mut self, id: &str, key: &str, is_meant: impl Fn(&ThreadLink) -> bool) -> Outcome {
        let now = self.records.read_at;
        self.change(id, Entry::about(EventKind::LinkDetached, key), |task| {
            for link in task.links.iter_mut().filter(|link| is_meant(link)) {
                link.detached_at = Some(now);
            }
        })
    }

    fn set_follow_state(&mut self, change: FollowStateChange) -> Outcome {
        let task = self.own(&change.thread_id)?;
        let from = task.thread.follow_state;
        if change.expected_revision != task.thread.revision {
            return Err(task.refused(
                WorkThreadFailure::RevisionConflict,
                "This task changed in another tab. Reload it before trying again.",
            ));
        }
        if change.to == from {
            return Err(task.refused(
                WorkThreadFailure::InvalidTransition,
                "This task already has that follow state.",
            ));
        }
        if from == FollowState::Done && change.to != FollowState::Following {
            return Err(task.refused(
                WorkThreadFailure::InvalidTransition,
                "Reopen this task before marking it as waiting.",
            ));
        }
        if let Some(wait) = &change.waiting_on {
            let kind = match wait.kind {
                WaitKind::PullRequestReview => LinkKind::PullRequest,
                WaitKind::JiraUpdate => LinkKind::JiraIssue,
            };
            let mut links = self.active_links_of(task).into_iter();
            if !links.any(|link| link.kind == kind && link.key == wait.link_key) {
                return Err(task.refused(
                    WorkThreadFailure::InvalidLink,
                    "The waiting source must be linked to this task.",
                ));
            }
        }
        let now = self.records.read_at;
        let is_done = change.to == FollowState::Done;
        let entry = Entry {
            from: Some(from),
            to: Some(change.to),
            reason: change.reason.clone(),
            acknowledged: change.acknowledged_remainders,
            ..Entry::of(EventKind::FollowState)
        };
        self.change(&change.thread_id, entry, |Stored { thread, .. }| {
            thread.done_at = is_done.then_some(now);
            thread.done_reason = change.reason.filter(|_| is_done);
            thread.revision += 1;
            thread.follow_state = change.to;
            // The contract has them only for a task that waits.
            thread.waiting_for = change.waiting_for;
            thread.waiting_on = change.waiting_on;
        })
    }

    fn combine(&mut self, id: &str, ticket_key: &str, participants: &[Participant]) -> Outcome {
        let kept = self.own(id)?;
        let followers = self.followers().into_iter().find(|(ticket, _)| ticket == ticket_key);
        let tasks = followers.map(|(_, tasks)| tasks).unwrap_or_default();
        let expected = |task: &Stored| {
            let previewed = participants
                .iter()
                .find(|previewed| previewed.thread_id == task.thread.id);
            previewed.map(|previewed| previewed.expected_revision)
        };
        if tasks.len() != participants.len() || tasks.iter().any(|task| expected(task).is_none()) {
            return Err(kept.refused(
                WorkThreadFailure::StalePreview,
                "The tasks following this ticket changed since the preview; review the combination again.",
            ));
        }
        if let Some(changed) = tasks.iter().find(|task| expected(task) != Some(task.thread.revision)) {
            return Err(changed.refused(
                WorkThreadFailure::RevisionConflict,
                format!("“{}” changed since the preview", changed.thread.title),
            ));
        }
        let blockers = self.blockers_of(&tasks);
        if !blockers.is_empty() {
            return Err(kept.refused(WorkThreadFailure::InvalidTransition, blockers.join(" ")));
        }
        let into = format!("Combined into “{}”", kept.thread.title);
        let members: Vec<(String, String)> = tasks
            .iter()
            .filter(|task| task.thread.id != id)
            .map(|task| (task.thread.id.clone(), format!("“{}”", task.thread.title)))
            .collect();
        for (member, _) in &members {
            self.combined.push((member.clone(), id.to_owned()));
            let entry = Entry::about(EventKind::Combined, ticket_key).because(into.clone());
            self.change(member, entry, |task| task.thread.revision += 1)?;
        }
        let titles: Vec<&str> = members.iter().map(|(_, title)| title.as_str()).collect();
        let reason = format!("Combined {}: {}", counted(members.len()), titles.join(", "));
        let entry = Entry::about(EventKind::Combined, ticket_key).because(reason);
        self.change(id, entry, |task| task.thread.revision += 1)
    }

    fn separate(&mut self, id: &str, expected_revision: u64) -> Outcome {
        let kept = self.own(id)?;
        if kept.thread.revision != expected_revision {
            return Err(kept.refused(
                WorkThreadFailure::RevisionConflict,
                "The task changed since this command was prepared",
            ));
        }
        let members = self.members_of(id).into_iter();
        let members: Vec<String> = members.map(|member| member.thread.id.clone()).collect();
        if members.is_empty() {
            return Err(kept.refused(
                WorkThreadFailure::InvalidTransition,
                "No task is combined into this one",
            ));
        }
        let from = format!("Separated from “{}”", kept.thread.title);
        self.combined.retain(|(_, kept)| kept != id);
        for member in &members {
            let entry = Entry::of(EventKind::Separated).because(from.clone());
            self.change(member, entry, |task| task.thread.revision += 1)?;
        }
        let entry = Entry::of(EventKind::Separated).because(format!("Separated {}", counted(members.len())));
        self.change(id, entry, |task| task.thread.revision += 1)
    }
}

impl Stored {
    fn done(&self, applied: bool) -> WorkThreadResult {
        WorkThreadResult::Done {
            applied,
            follow_revision: self.thread.revision,
            thread_id: Some(self.thread.id.clone()),
        }
    }

    fn refused(&self, failure: WorkThreadFailure, message: impl Into<String>) -> WorkThreadResult {
        WorkThreadResult::Refused {
            current_revision: Some(self.thread.revision),
            failure,
            message: message.into(),
        }
    }
}

fn not_found() -> WorkThreadResult {
    WorkThreadResult::Refused {
        current_revision: None,
        failure: WorkThreadFailure::NotFound,
        message: "This task could not be found.".to_owned(),
    }
}

/// In their order, so that what happens at one moment stays in the order in which it did.
fn numbered(prefix: &str, number: u64) -> String {
    format!("{prefix}-0000-4000-8000-{number:012x}")
}

fn counted(tasks: usize) -> String {
    format!("{tasks} {}", if tasks == 1 { "task" } else { "tasks" })
}
