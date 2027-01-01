//! Reads everything that the tasks of a page need, each thing once, and puts each task together from it.

use std::collections::{BTreeSet, HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_fact::{CheckoutObservation, JiraIssueObservation, Observation, PullRequestObservation};
use ai_usage_domain::work_link::{JiraIssueKey, LinkKey, jira_issues_in};
use ai_usage_domain::work_reading::TaskSource;
use ai_usage_domain::work_thread::{LinkKind, MAX_EVENTS, MAX_LINKS, ThreadEvent, ThreadLink, WorkThread};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::work::MAX_PAGE;
use ai_usage_store::work::facts::{self, Latest};
use ai_usage_store::work::sessions::{self, Evidence, Scope};
use ai_usage_store::work::threads;
use ai_usage_store::{StoreError, StoreFailure, StoreSnapshot};

use super::given::Given;
use super::history::{StepOf, after, dates, last_activity, marks, steps_of};
use super::markers::{Uses, checkouts_of, jira_issues_of, pull_requests_of};
use super::requests::{self, Asked};
use super::tree::{Tree, began_at};
use super::volume::Volume;
use super::{Fact, Reference, Task};

/// The tasks that are read together, before anything is said of them.
pub(super) struct Gathered {
    pub(super) tasks: Vec<Gathering>,
    pub(super) facts: Facts,
    pub(super) skipped_events: u64,
}

/// One task, with the links and the history of those that are combined into it.
pub(super) struct Gathering {
    thread: WorkThread,
    /// `None` when it is still to be read from the dates of the task.
    last_activity_at: Option<Instant>,
    combined: Vec<Reference>,
    /// The task that this one is combined into.
    pub(super) combined_into: Option<Reference>,
    /// Those that hold, and those that were detached.
    pub(super) links: Vec<ThreadLink>,
    pub(super) events: Vec<ThreadEvent>,
    pub(super) evidence: Evidence,
}

/// What the sources say, each thing by its machine and its name.
pub(super) struct Facts {
    pub(super) pull_requests: Known<PullRequestObservation>,
    pub(super) jira_issues: Known<JiraIssueObservation>,
    pub(super) checkouts: Known<CheckoutObservation>,
    /// What each Session asked, by its key.
    asked: HashMap<String, Asked>,
    /// The sources of which something could not be read.
    truncated: HashSet<TaskSource>,
}

pub(super) struct Known<T>(HashMap<String, HashMap<String, Latest<T>>>);

impl<T: Clone + Observation> Known<T> {
    fn of(looks: Vec<Latest<T>>, name_of: impl Fn(&T) -> (String, String)) -> Self {
        let mut known: HashMap<String, HashMap<String, Latest<T>>> = HashMap::new();
        for look in looks {
            let (machine, name) = name_of(&look.last);
            known.entry(machine).or_default().insert(name, look);
        }
        Self(known)
    }

    /// What is known of the thing with this name on a machine, under the key of the link to it.
    pub(super) fn fact(&self, machine_id: &str, name: &str, key: &str) -> Fact<T> {
        Fact {
            key: key.to_owned(),
            known: self.0.get(machine_id).and_then(|known| known.get(name)).cloned(),
        }
    }
}

/// A task that is put together, with what the sources of the page are judged by.
pub(super) struct Found {
    pub(super) task: Task,
    /// Which of its Sessions started which.
    pub(super) tree: Tree,
    pub(super) steps: Vec<StepOf>,
    /// The sources of which something is left out.
    pub(super) truncated: HashSet<TaskSource>,
    pub(super) served_at: Option<Instant>,
    /// When the registry of Claude Desktop was last read for one of its Sessions.
    pub(super) desktop_observed_at: Option<Instant>,
    pub(super) has_sessions: bool,
}

/// The name of an issue of the site that is read, from its key.
pub(super) fn issue_of_default_site(key: &str) -> Option<&str> {
    JiraIssueKey::parse(key)
        .filter(JiraIssueKey::is_of_default_site)
        .map(|key| key.issue)
}

/// The links and the history of some tasks, by their identities.
#[derive(Default)]
struct Histories {
    links: HashMap<String, Vec<ThreadLink>>,
    events: HashMap<String, Vec<ThreadEvent>>,
    skipped: u64,
}

impl Histories {
    fn read(snapshot: &StoreSnapshot, ids: &[&str]) -> Result<Self, StoreError> {
        let mut histories = Self::default();
        for batch in ids.chunks(MAX_PAGE) {
            for link in threads::links(snapshot, batch)? {
                histories.links.entry(link.thread_id.clone()).or_default().push(link);
            }
            let read = threads::events(snapshot, batch)?;
            histories.skipped += read.skipped;
            for event in read.events {
                histories.events.entry(event.thread_id.clone()).or_default().push(event);
            }
        }
        Ok(histories)
    }

    fn links_of(&self, id: &str) -> impl Iterator<Item = ThreadLink> {
        self.links.get(id).into_iter().flatten().cloned()
    }

    fn events_of(&self, id: &str) -> impl Iterator<Item = ThreadEvent> {
        self.events.get(id).into_iter().flatten().cloned()
    }
}

impl Gathered {
    /// Reads these tasks, each with its last activity where that is known already.
    pub(super) fn read(
        snapshot: &StoreSnapshot,
        threads: Vec<(WorkThread, Option<Instant>)>,
    ) -> Result<Self, StoreError> {
        let ids: Vec<&str> = threads.iter().map(|(thread, _)| thread.id.as_str()).collect();
        let mut members: HashMap<String, Vec<Reference>> = HashMap::new();
        let mut kept: HashMap<String, Reference> = HashMap::new();
        for combination in threads::combinations(snapshot, &ids)? {
            kept.insert(
                combination.member_id.clone(),
                Reference {
                    id: combination.kept_id.clone(),
                    title: combination.kept_title,
                },
            );
            let of_kept = members.entry(combination.kept_id).or_default();
            if !of_kept.iter().any(|member| member.id == combination.member_id) {
                of_kept.push(Reference {
                    id: combination.member_id,
                    title: combination.member_title,
                });
            }
        }
        // A task that is read by itself although it is combined into another one is among the members too. What cannot be
        // read of its history then counts twice, as it does in the TypeScript application.
        let member_ids: Vec<&str> = members.values().flatten().map(|member| member.id.as_str()).collect();
        let own = Histories::read(snapshot, &ids)?;
        let of_members = Histories::read(snapshot, &member_ids)?;
        let skipped_events = own.skipped + of_members.skipped;

        let histories: Vec<(Vec<ThreadLink>, Vec<ThreadEvent>)> = threads
            .iter()
            .map(|(thread, _)| {
                let combined = || members.get(&thread.id).into_iter().flatten();
                let links = combined().flat_map(|member| of_members.links_of(&member.id));
                let events = combined().flat_map(|member| of_members.events_of(&member.id));
                (
                    joined_links(&thread.id, own.links_of(&thread.id).chain(links)),
                    joined_events(own.events_of(&thread.id).chain(events).collect()),
                )
            })
            .collect();
        let active: Vec<Vec<ThreadLink>> = histories
            .iter()
            .map(|(links, _)| links.iter().filter(|link| link.is_active()).cloned().collect())
            .collect();
        let scopes: Vec<Scope<'_>> = threads
            .iter()
            .zip(&active)
            .map(|((thread, _), links)| Scope {
                thread_id: &thread.id,
                machine_id: &thread.machine_id,
                links,
            })
            .collect();
        let evidence = sessions::evidence(snapshot, &scopes)?;
        let tasks: Vec<Gathering> = threads
            .into_iter()
            .zip(histories)
            .zip(evidence)
            .map(|(((thread, last_activity_at), (links, events)), evidence)| Gathering {
                combined: members.remove(&thread.id).unwrap_or_default(),
                combined_into: kept.remove(&thread.id),
                thread,
                last_activity_at,
                links,
                events,
                evidence,
            })
            .collect();
        Ok(Self {
            facts: Facts::read(snapshot, &tasks)?,
            tasks,
            skipped_events,
        })
    }
}

/// The links of a task and of those combined into it, as if all were its own. Of two that hold and have one key, the first
/// one stays.
fn joined_links(id: &str, links: impl Iterator<Item = ThreadLink>) -> Vec<ThreadLink> {
    let mut known = HashSet::new();
    links
        .filter(|link| !link.is_active() || known.insert((link.kind, link.key.clone())))
        .map(|link| ThreadLink {
            thread_id: id.to_owned(),
            ..link
        })
        .collect()
}

/// The last entries of the history, the oldest one first.
fn joined_events(mut events: Vec<ThreadEvent>) -> Vec<ThreadEvent> {
    events.sort_by(|left, right| (left.at, &left.id).cmp(&(right.at, &right.id)));
    let first = events.len().saturating_sub(MAX_EVENTS);
    events.split_off(first)
}

impl Facts {
    /// Asks for what the tasks are linked to, for the issues that the branches of their pull requests name, and for the
    /// directories of their Sessions.
    fn read(snapshot: &StoreSnapshot, tasks: &[Gathering]) -> Result<Self, StoreError> {
        let (mut pull_requests, mut issues, mut paths) = (Vec::new(), BTreeSet::new(), BTreeSet::new());
        let mut asked_for = HashSet::new();
        let uses: Vec<Uses<'_>> = tasks
            .iter()
            .map(|task| Uses::of(&task.evidence, &task.thread.machine_id))
            .collect();
        for (task, uses) in tasks.iter().zip(&uses) {
            let machine_id = task.thread.machine_id.as_str();
            for link in task.active() {
                match LinkKey::parse(link.kind, &link.key) {
                    Some(LinkKey::PullRequest(key)) => {
                        if asked_for.insert((machine_id, key.name())) {
                            pull_requests.push((machine_id, key));
                        }
                    }
                    Some(LinkKey::JiraIssue(key)) if key.is_of_default_site() => {
                        issues.insert((machine_id, key.issue));
                    }
                    Some(LinkKey::JiraIssue(_) | LinkKey::Session(_) | LinkKey::Branch(_)) | None => {}
                }
            }
            let of_task = uses.0.iter().take(MAX_LINKS).filter(|place| !place.path.is_empty());
            paths.extend(of_task.map(|place| (place.machine_id, place.path)));
        }
        let pull_requests = facts::pull_requests(snapshot, &pull_requests)?;
        for looks in &pull_requests.items {
            let head = looks.observed.as_ref().and_then(|look| look.head.as_deref());
            let named = jira_issues_in(head.unwrap_or_default()).into_iter();
            issues.extend(named.map(|issue| (looks.last.machine_id.as_str(), issue)));
        }
        let jira_issues = facts::jira_issues(snapshot, &Vec::from_iter(issues))?;
        let checkouts = facts::checkouts(snapshot, &Vec::from_iter(paths))?;
        let truncated = [
            (TaskSource::Github, pull_requests.skipped),
            (TaskSource::Jira, jira_issues.skipped),
            (TaskSource::Checkouts, checkouts.skipped),
        ];
        Ok(Self {
            truncated: truncated
                .into_iter()
                .filter_map(|(source, skipped)| (skipped > 0).then_some(source))
                .collect(),
            ..Self::of(
                pull_requests.items,
                jira_issues.items,
                checkouts.items,
                requests::read(snapshot, tasks.iter().map(|task| &task.evidence))?,
            )
        })
    }

    /// From looks that could all be read.
    pub(super) fn of(
        pull_requests: Vec<Latest<PullRequestObservation>>,
        jira_issues: Vec<Latest<JiraIssueObservation>>,
        checkouts: Vec<Latest<CheckoutObservation>>,
        asked: HashMap<String, Asked>,
    ) -> Self {
        Self {
            truncated: HashSet::new(),
            asked,
            pull_requests: Known::of(pull_requests, |look| (look.machine_id.clone(), look.name())),
            jira_issues: Known::of(jira_issues, |look| (look.machine_id.clone(), look.key.clone())),
            checkouts: Known::of(checkouts, |look| (look.machine_id.clone(), look.path.clone())),
        }
    }
}

impl From<Given> for Gathering {
    fn from(given: Given) -> Self {
        Self {
            links: joined_links(&given.thread.id, given.links.into_iter()),
            events: joined_events(given.events),
            thread: given.thread,
            last_activity_at: None,
            combined: given.combined,
            combined_into: given.combined_into,
            evidence: given.evidence,
        }
    }
}

impl Gathering {
    fn active(&self) -> impl Iterator<Item = &ThreadLink> {
        self.links.iter().filter(|link| link.is_active())
    }

    pub(super) fn assemble(&self, facts: &Facts, now: Instant, order: &TextOrder) -> Result<Found, StoreFailure> {
        let Self { thread, evidence, .. } = self;
        let mut truncated = facts.truncated.clone();
        // The Sessions of a linked branch count as linked. The links of the task are the stored ones.
        let linked: HashSet<&str> = self
            .active()
            .filter(|link| link.kind == LinkKind::Session)
            .map(|link| link.key.as_str())
            .chain(evidence.of_branches.iter().map(String::as_str))
            .collect();
        let tree = Tree::of(evidence, &linked, order);
        if evidence.is_truncated || tree.is_cut {
            truncated.insert(TaskSource::Sessions);
        }
        let (requests, are_requests_whole) = requests::of_task(evidence, &facts.asked, tree.is_cut, now, order);

        let pull_requests = pull_requests_of(self.active(), &thread.machine_id, facts);
        let (jira_issues, has_other_site) = jira_issues_of(&self.links, &pull_requests, &thread.machine_id, facts);
        if has_other_site {
            truncated.insert(TaskSource::Jira);
        }
        let uses = Uses::of(evidence, &thread.machine_id);
        if uses.0.len() > MAX_LINKS {
            truncated.insert(TaskSource::Checkouts);
        }
        let checkouts = checkouts_of(&uses, &pull_requests, facts);

        let mut counted = HashSet::new();
        for root in &tree.roots {
            root.visit(&mut |session| {
                counted.insert(session);
            });
        }
        let is_linked = |at: &&usize| {
            let key = evidence.sessions.get(**at).map(sessions::LinkedSession::key);
            key.is_some_and(|key| linked.contains(key.as_str()) && !tree.delegated.contains(&key))
        };
        let session_count = counted.iter().filter(is_linked).count();

        let starts = evidence
            .sessions
            .iter()
            .filter(|session| linked.contains(session.key().as_str()))
            .filter_map(began_at);
        let steps = steps_of(&pull_requests, order);
        let dates = dates(&pull_requests, &jira_issues, &checkouts, evidence, &requests);
        let opened = pull_requests.iter().filter_map(|fact| fact.observed()?.created_at);
        let first_activity_at = starts.chain(opened).fold(thread.created_at, Instant::min);
        let desktops = evidence.sessions.iter().filter_map(|session| session.desktop.as_ref());
        Ok(Found {
            truncated,
            served_at: evidence.generated_at,
            desktop_observed_at: desktops.map(|desktop| desktop.observed_at).max(),
            has_sessions: !evidence.sessions.is_empty(),
            task: Task {
                combined: self.combined.clone(),
                links: self.active().cloned().collect(),
                marks: marks(&steps, &tree, evidence, &self.events, now, order),
                after_done: thread.done_at.and_then(|done_at| after(done_at, &dates)),
                first_activity_at,
                last_activity_at: self
                    .last_activity_at
                    .unwrap_or_else(|| last_activity(thread, &self.links, &self.events, &dates)),
                session_count: session_count as u64,
                delegated_count: (counted.len() - session_count) as u64,
                volume: Volume::of(evidence, &counted, tree.is_cut)?,
                thread: thread.clone(),
                pull_requests,
                jira_issues,
                checkouts,
                requests,
                are_requests_whole,
            },
            tree,
            steps,
        })
    }
}
