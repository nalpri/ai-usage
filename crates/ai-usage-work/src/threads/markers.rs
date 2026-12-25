//! What a task is linked to outside of its Sessions: pull requests, issues, and the directories in which somebody works.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_fact::{JiraIssueObservation, PullRequestObservation};
use ai_usage_domain::work_link::{JiraIssueKey, PullRequestKey, jira_issues_in};
use ai_usage_domain::work_reading::CheckoutVia;
use ai_usage_domain::work_thread::{LinkKind, MAX_LINKS, ThreadLink};
use ai_usage_store::work::sessions::Evidence;

use super::gathering::{Facts, issue_of_default_site};
use super::{Checkout, Fact};

/// The directories that the evidence of a task names, each once.
pub(super) struct Uses<'task>(pub(super) Vec<Use<'task>>);

/// One directory, and the Sessions that worked there, however it was found.
pub(super) struct Use<'task> {
    pub(super) machine_id: &'task str,
    pub(super) path: &'task str,
    /// The key of the branch or of the Session that names it first.
    key: String,
    via: CheckoutVia,
    /// Whether it was made for this work, and is no directory that others share.
    is_dedicated: bool,
    /// The key of each Session, with the branch it names.
    sessions: Vec<(String, Option<&'task str>)>,
    last_session_activity_at: Option<Instant>,
}

impl<'task> Uses<'task> {
    pub(super) fn of(evidence: &'task Evidence, machine_id: &'task str) -> Self {
        let of_branches = evidence.branch_checkouts.iter().map(|checkout| Use {
            machine_id,
            path: &checkout.path,
            key: checkout.key.clone(),
            via: CheckoutVia::Branch,
            is_dedicated: true,
            sessions: Vec::new(),
            last_session_activity_at: None,
        });
        let of_sessions = evidence.sessions.iter().filter_map(|session| {
            let desktop = session.desktop.as_ref();
            let path = desktop.map(|desktop| desktop.worktree.as_ref().unwrap_or(&desktop.cwd));
            let branch = match desktop {
                Some(desktop) => desktop.branch.as_deref(),
                None => session.branch.as_deref(),
            };
            Some(Use {
                machine_id: &session.machine_id,
                path: path.or(session.checkout.as_ref())?,
                key: session.key(),
                via: CheckoutVia::Session,
                is_dedicated: desktop.is_some_and(|desktop| desktop.worktree.is_some()),
                sessions: vec![(session.key(), branch)],
                last_session_activity_at: super::history::active_at(session),
            })
        });
        let mut uses: Vec<Use<'task>> = Vec::new();
        let mut places = HashMap::new();
        for found in of_branches.chain(of_sessions) {
            let place = *places.entry((found.machine_id, found.path)).or_insert(uses.len());
            match uses.get_mut(place) {
                Some(known) => {
                    known.sessions.extend(found.sessions);
                    known.last_session_activity_at = known.last_session_activity_at.max(found.last_session_activity_at);
                }
                None => uses.push(found),
            }
        }
        Self(uses)
    }
}

pub(super) fn pull_requests_of<'task>(
    links: impl Iterator<Item = &'task ThreadLink>,
    machine_id: &str,
    facts: &Facts,
) -> Vec<Fact<PullRequestObservation>> {
    links
        .filter(|link| link.kind == LinkKind::PullRequest)
        .filter_map(|link| {
            let name = PullRequestKey::parse(&link.key)?.name();
            Some(facts.pull_requests.fact(machine_id, &name, &link.key))
        })
        .collect()
}

/// The issues of the links, then those that the branches of the pull requests name, but for the ones that the operator
/// detached. And whether one is of another site than the one that is read: nothing is ever known of that.
pub(super) fn jira_issues_of(
    links: &[ThreadLink],
    pull_requests: &[Fact<PullRequestObservation>],
    machine_id: &str,
    facts: &Facts,
) -> (Vec<Fact<JiraIssueObservation>>, bool) {
    let mut issues: Vec<Fact<JiraIssueObservation>> = Vec::new();
    let mut has_other_site = false;
    let of_jira = links.iter().filter(|link| link.kind == LinkKind::JiraIssue);
    for link in of_jira.clone().filter(|link| link.is_active()) {
        let issue = issue_of_default_site(&link.key);
        has_other_site |= issue.is_none();
        issues.push(match issue {
            Some(issue) => facts.jira_issues.fact(machine_id, issue, &link.key),
            None => Fact {
                key: link.key.clone(),
                known: None,
            },
        });
    }
    for pull_request in pull_requests {
        let head = pull_request.observed().and_then(|observed| observed.head.as_deref());
        for issue in jira_issues_in(head.unwrap_or_default()) {
            let key = JiraIssueKey::of_default_site(issue).to_string();
            let is_known = issues.iter().any(|known| known.key == key);
            let is_detached = of_jira.clone().any(|link| link.key == key && !link.is_active());
            if !is_known && !is_detached {
                issues.push(facts.jira_issues.fact(machine_id, issue, &key));
            }
        }
    }
    (issues, has_other_site)
}

/// The directories that hold the work of the task. One that others share counts only while it is on a branch of the task.
pub(super) fn checkouts_of(
    uses: &Uses<'_>,
    pull_requests: &[Fact<PullRequestObservation>],
    facts: &Facts,
) -> Vec<Checkout> {
    let heads: HashSet<&str> = pull_requests
        .iter()
        .filter_map(|fact| branch_of(fact.observed()?.head.as_deref()))
        .collect();
    let is_of_task = |branch: Option<&str>| branch_of(branch).is_some_and(|branch| heads.contains(branch));
    let uses = uses.0.iter().take(MAX_LINKS);
    uses.filter_map(|found| {
        let fact = facts.checkouts.fact(found.machine_id, found.path, &found.key);
        let branch = fact
            .observed()
            .and_then(|observed| branch_of(observed.branch.as_deref()));
        let key = match (found.via, branch) {
            (CheckoutVia::Branch, _) => Some(&found.key),
            (CheckoutVia::Session, None) => {
                let mut branches = found.sessions.iter().map(|(_, branch)| *branch);
                let is_shown =
                    found.is_dedicated && branches.any(|branch| pull_requests.is_empty() || is_of_task(branch));
                is_shown.then_some(&found.key)
            }
            (CheckoutVia::Session, Some(branch)) if pull_requests.is_empty() => {
                let mut sessions = found.sessions.iter();
                let on_it = sessions.find(|(_, of_session)| branch_of(*of_session) == Some(branch));
                on_it.map(|(key, _)| key)
            }
            (CheckoutVia::Session, Some(branch)) => heads.contains(branch).then_some(&found.key),
        };
        Some(Checkout {
            fact: Fact {
                key: key?.clone(),
                known: fact.known,
            },
            path: (!found.path.is_empty()).then(|| found.path.to_owned()),
            last_session_activity_at: found.last_session_activity_at,
            via: found.via,
        })
    })
    .collect()
}

/// The name of a branch, however it is written.
fn branch_of(name: Option<&str>) -> Option<&str> {
    let name = name?;
    Some(name.strip_prefix("refs/heads/").unwrap_or(name)).filter(|name| !name.is_empty())
}
