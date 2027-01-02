//! The tasks of a demo. They are made up, the pages of one server share them, and they end with it: nothing is read from
//! this machine and nothing is written. The counterpart of `work-threads-e2e-fixture.server.ts` of `apps/web/e2e/fixtures`.
//!
//! What a store would hold and what it would select of that is here. What is said of it comes from the code that reads the
//! tasks of the operator.

mod commands;
mod seed;

use std::collections::{HashMap, HashSet, VecDeque};
use std::error::Error;
use std::sync::{Mutex, MutexGuard, PoisonError};

use ai_usage_contract::operation::Operation;
use ai_usage_contract::work_threads as contract;
use ai_usage_domain::json_output;
use ai_usage_domain::text::{cut, trimmed, utf16_order};
use ai_usage_domain::work_command::WorkThreadResult;
use ai_usage_domain::work_link::JiraIssueKey;
use ai_usage_domain::work_thread::{FollowState, LinkKind, TaskIntent, ThreadEvent, ThreadLink, ThreadTab, WorkThread};
use ai_usage_store::StoreFailure;
use ai_usage_store::work::sessions::{BranchCheckout, Evidence, LinkedSession, MAX_CHILDREN};
use ai_usage_store::work::threads::{Counts, PageQuery};
use ai_usage_store::work::tickets::{Assigned, Participant, Suggestion};
use ai_usage_work::threads::detail::Detail;
use ai_usage_work::threads::given::{Given, Records};
use ai_usage_work::threads::{Known, List, Reference};
use uuid::Uuid;

pub(crate) use self::seed::UnreadTask;
use super::command::{answer_to, unrecorded};
use super::detail::detail_of;
use super::{UnreadTasks, fitting, list_of, maybe, query_of, unavailable};
use crate::operation::{Answer, Encoded, Failure};

/// The projects that a list can be narrowed to.
const MAX_PROJECTS: usize = 200;
/// The UTF-16 units of a title inside a sentence.
const MAX_TITLE_IN_SENTENCE: usize = 60;
/// The UTF-16 units of what the person is told. The engine has a limit of its own, where there is one.
const MAX_MESSAGE: usize = 512;

/// The service that the pages of a demo ask.
pub(crate) struct Demo(Mutex<Tasks>);

impl Demo {
    pub(crate) fn new() -> Result<Self, UnreadTask> {
        Self::naming(|| Uuid::new_v4().to_string())
    }

    /// A test knows how the tasks that it makes are called.
    pub(crate) fn naming(new_id: impl FnMut() -> String + Send + 'static) -> Result<Self, UnreadTask> {
        Ok(Self(Mutex::new(Tasks::of_file(new_id)?)))
    }

    fn tasks(&self) -> MutexGuard<'_, Tasks> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn unread<Op: Operation>(cause: impl Into<Box<dyn Error + Send + Sync>>) -> Failure {
    Failure::new(
        unavailable::<Op>("Tasks could not be read. Try again."),
        UnreadTasks(cause.into()),
    )
}

impl Answer<contract::List> for Demo {
    async fn answer(&self, request: contract::TaskQuery) -> Result<Encoded<contract::List>, Failure> {
        let list = self.tasks().list(&query_of(request));
        fitting(list_of(list.map_err(unread::<contract::List>)?))
    }
}

impl Answer<contract::Detail> for Demo {
    async fn answer(&self, request: contract::TaskDetailRequest) -> Result<Encoded<contract::Detail>, Failure> {
        let found = self.tasks().detail(&request.thread_id);
        let found = found.map_err(unread::<contract::Detail>)?;
        fitting(maybe(found, detail_of).map(contract::FoundTask))
    }
}

impl Answer<contract::Command> for Demo {
    async fn answer(&self, request: contract::TaskCommand) -> Result<Encoded<contract::Command>, Failure> {
        let result = self.tasks().answer(request.into());
        if let WorkThreadResult::Refused { message, .. } = &result
            && message.encode_utf16().count() > MAX_MESSAGE
        {
            return Err(unrecorded("the reason for a refusal is longer than an answer may tell"));
        }
        answer_to(result)
    }
}

/// What a store would hold of one task.
struct Stored {
    thread: WorkThread,
    links: Vec<ThreadLink>,
    events: Vec<ThreadEvent>,
}

/// Names what is made, in the order in which it is.
struct Identities {
    last_link: u64,
    last_event: u64,
    new_task: Box<dyn FnMut() -> String + Send>,
}

struct Tasks {
    /// In the order in which they were made.
    tasks: Vec<Stored>,
    /// The tasks that are part of another one, each with the task that is kept, in the order in which that happened.
    combined: Vec<(String, String)>,
    /// Every Session that a link can lead to.
    sessions: Vec<LinkedSession>,
    /// Where somebody worked on a branch, by the key of the branch.
    directories: HashMap<String, String>,
    /// The tickets that are assigned to the operator of the demo.
    assigned: Vec<Assigned>,
    dismissed: HashSet<String>,
    /// What came of the last commands, by their identities.
    answered: VecDeque<(String, WorkThreadResult)>,
    /// What the sources say, whatever is done here. Their last look is the moment at which a demo stands still.
    records: Records,
    ids: Identities,
}

#[derive(Debug, thiserror::Error)]
#[error("The cursor is not one of this list")]
struct OfAnotherList;

impl Tasks {
    fn task(&self, id: &str) -> Option<&Stored> {
        self.tasks.iter().find(|task| task.thread.id == id)
    }

    /// The task that this one is part of.
    fn kept_for(&self, id: &str) -> Option<&Stored> {
        let (_, kept) = self.combined.iter().find(|(member, _)| member == id)?;
        self.task(kept)
    }

    fn members_of(&self, id: &str) -> Vec<&Stored> {
        let of_task = self.combined.iter().filter(|(_, kept)| kept == id);
        of_task.filter_map(|(member, _)| self.task(member)).collect()
    }

    /// The links of a task, and then those of its members. Of two that hold and lead to the same thing the first one counts.
    fn links_of(&self, task: &Stored) -> Vec<ThreadLink> {
        let mut known = HashSet::new();
        let members = self.members_of(&task.thread.id);
        let links = task.links.iter().chain(members.iter().flat_map(|member| &member.links));
        let mut counts = |link: &&ThreadLink| {
            let key = match link.kind {
                LinkKind::PullRequest => link.key.to_lowercase(),
                LinkKind::Branch | LinkKind::JiraIssue | LinkKind::Session => link.key.clone(),
            };
            !link.is_active() || known.insert((link.kind, key))
        };
        links.filter(|link| counts(link)).cloned().collect()
    }

    fn active_links_of(&self, task: &Stored) -> Vec<ThreadLink> {
        let mut links = self.links_of(task);
        links.retain(ThreadLink::is_active);
        links
    }

    fn given(&self, task: &Stored) -> Given {
        let members = self.members_of(&task.thread.id);
        let links = self.links_of(task);
        Given {
            thread: task.thread.clone(),
            combined: members.iter().map(|member| reference_to(member)).collect(),
            combined_into: self.kept_for(&task.thread.id).map(reference_to),
            evidence: self.evidence_of(&links),
            links,
            events: task
                .events
                .iter()
                .chain(members.iter().flat_map(|member| &member.events))
                .cloned()
                .collect(),
        }
    }

    /// The Sessions that these links lead to, and those that one of them started.
    fn evidence_of(&self, links: &[ThreadLink]) -> Evidence {
        let active = || links.iter().filter(|link| link.is_active());
        let is_linked = |key: &str| active().any(|link| link.key == key);
        // A Session that was detached stays out, also when a linked one started it.
        let detached: HashSet<&str> = links
            .iter()
            .filter(|link| link.kind == LinkKind::Session && !link.is_active() && !is_linked(&link.key))
            .map(|link| link.key.as_str())
            .collect();
        let shown = || {
            let sessions = self.sessions.iter();
            sessions.filter(|session| !detached.contains(session.key().as_str()))
        };
        let (mut sessions, mut is_truncated) = (Vec::<LinkedSession>::new(), false);
        let mut add = |found: &LinkedSession| {
            if sessions.iter().any(|known| known.key() == found.key()) {
                return;
            }
            let mut found = found.clone();
            if let Some(campaign) = found.campaign.as_mut().filter(|campaign| campaign.is_root) {
                let members = shown().filter(|session| {
                    let of = session.campaign.as_ref();
                    of.is_some_and(|of| of.key == campaign.key)
                });
                campaign.members = Some(members.count() as u64);
            }
            sessions.push(found);
        };
        for link in active().filter(|link| link.kind == LinkKind::Session) {
            let Some(root) = self.sessions.iter().find(|session| session.key() == link.key) else {
                is_truncated = true;
                continue;
            };
            add(root);
            let children: Vec<_> = shown().filter(|session| is_started_by(session, root)).collect();
            is_truncated |= children.len() > MAX_CHILDREN;
            children.into_iter().take(MAX_CHILDREN).for_each(&mut add);
        }
        let branches = active().filter(|link| link.kind == LinkKind::Branch);
        Evidence {
            generated_at: Some(self.records.read_at),
            sessions,
            of_branches: Vec::new(),
            branch_checkouts: branches
                .filter_map(|link| {
                    Some(BranchCheckout {
                        key: link.key.clone(),
                        path: self.directories.get(&link.key)?.clone(),
                    })
                })
                .collect(),
            is_truncated,
        }
    }

    fn detail(&self, id: &str) -> Result<Option<Detail>, StoreFailure> {
        let Some(task) = self.task(id) else {
            return Ok(None);
        };
        self.records.detail(self.given(task), self.records.read_at)
    }

    fn list(&self, query: &PageQuery) -> Result<List, Box<dyn Error + Send + Sync>> {
        let is_done = |task: &Stored| task.thread.follow_state == FollowState::Done;
        let mut tasks: Vec<&Stored> = self
            .tasks
            .iter()
            .filter(|task| self.kept_for(&task.thread.id).is_none() && self.is_found(task, query))
            .collect();
        let done = tasks.iter().filter(|task| is_done(task)).count();
        let counts = Counts {
            done: done as u64,
            open: (tasks.len() - done) as u64,
        };
        tasks.retain(|task| is_done(task) == (query.tab == ThreadTab::Done));

        let name = name_of(query)?;
        let skipped = match &query.cursor {
            Some(cursor) => {
                let (at, of) = cursor.split_once(':').ok_or(OfAnotherList)?;
                at.parse().ok().filter(|_| of == name).ok_or(OfAnotherList)?
            }
            None => 0,
        };
        let now = self.records.read_at;
        let given = tasks.iter().map(|task| self.given(task)).collect();
        let (rows, sources) = self.records.page(given, (skipped, query.limit), now)?;
        let next = skipped.saturating_add(query.limit);
        Ok(List {
            generated_at: now,
            machine_id: self.records.machine_id.clone(),
            rows,
            next_cursor: (next < tasks.len()).then(|| format!("{next}:{name}")),
            counts,
            projects: self.projects(),
            sources,
            skipped_events: 0,
            intake: self.known(self.intake(), |assigned| &assigned.key),
            suggestions: self.known(self.suggestions(), |suggestion| &suggestion.ticket_key),
        })
    }

    fn is_found(&self, task: &Stored, query: &PageQuery) -> bool {
        if query.project.is_some() && task.thread.project != query.project {
            return false;
        }
        let Some(search) = &query.search else {
            return true;
        };
        let links = self.active_links_of(task);
        let title_of = |link: &ThreadLink| {
            let session = self.sessions.iter().find(|session| session.key() == link.key);
            session.map(|session| session.title.clone()).unwrap_or_default()
        };
        let mut texts = vec![
            task.thread.title.clone(),
            task.thread.objective.clone().unwrap_or_default(),
        ];
        texts.extend(links.iter().map(|link| link.key.clone()));
        texts.extend(links.iter().map(title_of));
        texts.join(" ").to_lowercase().contains(&trimmed(search).to_lowercase())
    }

    fn projects(&self) -> Vec<String> {
        let mut projects: Vec<String> = self
            .tasks
            .iter()
            .filter_map(|task| task.thread.project.clone())
            .collect();
        projects.sort_by(|left, right| utf16_order(left, right));
        projects.dedup();
        projects.truncate(MAX_PROJECTS);
        projects
    }

    /// What is known of the ticket that each item names.
    fn known<T>(&self, items: Vec<T>, key_of: impl Fn(&T) -> &str) -> Known<T> {
        let issue_of = |key: &str| {
            let key = JiraIssueKey::parse(key).filter(JiraIssueKey::is_of_default_site)?;
            let issue = self
                .records
                .jira_issues
                .iter()
                .find(|look| look.last.key == key.issue)?;
            Some(issue.last.clone())
        };
        let items = items.into_iter().map(|item| {
            let issue = issue_of(key_of(&item));
            (item, issue)
        });
        Known {
            items: items.collect(),
            is_truncated: false,
        }
    }

    /// The assigned tickets that no open task follows.
    fn intake(&self) -> Vec<Assigned> {
        let open = self.tasks.iter().filter(|task| task.is_open());
        let followed: HashSet<String> = open
            .flat_map(|task| self.active_links_of(task))
            .map(|link| link.key)
            .collect();
        let is_left =
            |assigned: &&Assigned| !followed.contains(&assigned.key) && !self.dismissed.contains(&assigned.key);
        self.assigned.iter().filter(is_left).cloned().collect()
    }

    /// The open tasks that follow each ticket by a link of their own.
    fn followers(&self) -> Vec<(String, Vec<&Stored>)> {
        let mut followers: Vec<(String, Vec<&Stored>)> = Vec::new();
        for task in self.tasks.iter().filter(|task| task.is_open()) {
            for ticket in task.keys(LinkKind::JiraIssue) {
                match followers.iter_mut().find(|(known, _)| known == ticket) {
                    Some((_, tasks)) if tasks.last().is_some_and(|last| last.thread.id == task.thread.id) => {}
                    Some((_, tasks)) => tasks.push(task),
                    None => followers.push((ticket.to_owned(), vec![task])),
                }
            }
        }
        followers
    }

    fn suggestions(&self) -> Vec<Suggestion> {
        let answering = |task: &&Stored| {
            let kept = self.kept_for(&task.thread.id).unwrap_or(task);
            kept.thread.id.clone()
        };
        let several = self
            .followers()
            .into_iter()
            .filter(|(_, tasks)| tasks.iter().map(answering).collect::<HashSet<_>>().len() > 1);
        let suggestion_of = |(ticket_key, tasks): (String, Vec<&Stored>)| {
            // The one that was made from the ticket, if there is one: no other task of a demo is as old.
            let kept = tasks.iter().min_by_key(|task| task.thread.created_at)?;
            Some(Suggestion {
                kept_id: kept.thread.id.clone(),
                blockers: self.blockers_of(&tasks),
                participants: tasks.iter().map(|task| task.participant()).collect(),
                ticket_key,
            })
        };
        several.filter_map(suggestion_of).collect()
    }

    /// What keeps these open tasks from being combined, as sentences.
    fn blockers_of(&self, tasks: &[&Stored]) -> Vec<String> {
        let mut blockers = Vec::new();
        for Stored { thread, .. } in tasks {
            let title = cut(&thread.title, MAX_TITLE_IN_SENTENCE);
            let is_combined = self
                .combined
                .iter()
                .any(|(member, kept)| *member == thread.id || *kept == thread.id);
            let reasons = [
                (
                    thread.follow_state != FollowState::Following,
                    "is Waiting; resume following it first.",
                ),
                (
                    thread.intent == Some(TaskIntent::Review),
                    "is a review; a review stays its own task.",
                ),
                (thread.note.is_some(), "has a note; move or clear it first."),
                (is_combined, "is already part of a combination."),
            ];
            let holding = reasons.into_iter().filter(|(holds, _)| *holds);
            blockers.extend(holding.map(|(_, reason)| format!("“{title}” {reason}")));
        }
        blockers
    }
}

impl Stored {
    fn is_open(&self) -> bool {
        self.thread.follow_state != FollowState::Done
    }

    /// What its own links of this kind lead to, those that hold.
    fn keys(&self, kind: LinkKind) -> impl Iterator<Item = &str> {
        let links = self
            .links
            .iter()
            .filter(move |link| link.kind == kind && link.is_active());
        links.map(|link| link.key.as_str())
    }

    fn participant(&self) -> Participant {
        Participant {
            thread: self.thread.clone(),
            pull_request_keys: self.keys(LinkKind::PullRequest).map(str::to_owned).collect(),
            session_count: self.keys(LinkKind::Session).count() as u64,
        }
    }
}

fn reference_to(task: &Stored) -> Reference {
    Reference {
        id: task.thread.id.clone(),
        title: task.thread.title.clone(),
    }
}

fn is_started_by(session: &LinkedSession, root: &LinkedSession) -> bool {
    let is_declared = session.harness == root.harness && session.parent_id.as_ref() == Some(&root.id);
    let is_delegated = root.harness == "claude" && session.harness == "codex" && root.delegated.contains(&session.id);
    session.machine_id == root.machine_id && (is_declared || is_delegated)
}

/// The name of a list in its cursors, as `encodeURIComponent` writes it.
fn name_of(query: &PageQuery) -> Result<String, serde_json::Error> {
    let name = json_output::to_string(&(&query.project, &query.search, query.tab))?;
    let encoded = name.bytes().map(|byte| match byte {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' => char::from(byte).to_string(),
        b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => char::from(byte).to_string(),
        _ => format!("%{byte:02X}"),
    });
    Ok(encoded.collect())
}
