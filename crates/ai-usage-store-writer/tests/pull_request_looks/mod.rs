//! Looks at pull requests in the words of the TypeScript application. Shared by the tests of this crate.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]
#![allow(unreachable_pub, reason = "it is a part of each test program")]

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pull_request::{
    Checks, History, Milestone, MilestoneKind, PullRequest, PullRequestLink, PullRequestLook, Role, State,
};
use ai_usage_domain::unseen::Unseen;
use serde::Deserialize;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Observation {
    account_label: Option<String>,
    base_ref: Option<String>,
    checks_rollup: Option<String>,
    closed_at: Option<Instant>,
    created_at: Option<Instant>,
    cross_repository: Option<bool>,
    discovery_role: Option<String>,
    draft: Option<bool>,
    head_ref: Option<String>,
    history: Option<Milestones>,
    host: String,
    machine_id: String,
    mergeable: Option<String>,
    merged_at: Option<Instant>,
    merge_state_status: Option<String>,
    number: u64,
    observed_at: Instant,
    outcome: String,
    outcome_message: Option<String>,
    repository: String,
    review_decision: Option<String>,
    state: Option<String>,
    title: Option<String>,
    unresolved_review_threads: Option<u64>,
    updated_at: Option<Instant>,
    url: Option<String>,
}

#[derive(Clone, Deserialize)]
struct Milestones {
    complete: bool,
    items: Vec<Event>,
}

#[derive(Clone, Deserialize)]
struct Event {
    actor: Option<String>,
    at: Instant,
    kind: String,
}

fn one_of<T: Copy>(name: &str, all: &[(&str, T)]) -> T {
    let found = all.iter().find(|(known, _)| *known == name);
    found.unwrap_or_else(|| unreachable!("{name}")).1
}

impl From<Milestones> for History {
    fn from(given: Milestones) -> Self {
        let kinds = [("approved", MilestoneKind::Approved), ("closed", MilestoneKind::Closed)];
        let item = |event: Event| Milestone {
            actor: event.actor,
            at: event.at,
            kind: one_of(&event.kind, &kinds),
        };
        Self {
            is_complete: given.complete,
            items: given.items.into_iter().map(item).collect(),
        }
    }
}

impl From<Observation> for PullRequestLook {
    fn from(given: Observation) -> Self {
        let roles = [Role::Author, Role::Reviewer, Role::TeamReviewer].map(|role| (role.as_str(), role));
        let states = [State::Open, State::Merged, State::Closed].map(|state| (state.as_str(), state));
        let checks = [Checks::Success, Checks::Failure, Checks::Pending, Checks::Unknown];
        let unseen = [
            Unseen::Disabled,
            Unseen::Invalid,
            Unseen::Network,
            Unseen::NotFound,
            Unseen::Timeout,
            Unseen::Unauthenticated,
        ];
        let found = if given.outcome == "observed" {
            Ok(PullRequest {
                address: given.url.unwrap(),
                title: given.title.unwrap(),
                state: one_of(&given.state.unwrap(), &states),
                is_draft: given.draft.unwrap(),
                head: given.head_ref.unwrap(),
                base: given.base_ref.unwrap(),
                is_from_fork: given.cross_repository,
                created_at: given.created_at,
                updated_at: given.updated_at.unwrap(),
                merged_at: given.merged_at,
                closed_at: given.closed_at,
                checks: one_of(
                    &given.checks_rollup.unwrap(),
                    &checks.map(|checks| (checks.as_str(), checks)),
                ),
                review_decision: given.review_decision,
                mergeable: given.mergeable,
                merge_state: given.merge_state_status,
                unresolved_threads: given.unresolved_review_threads,
                history: given.history.map(Into::into),
            })
        } else {
            Err(one_of(&given.outcome, &unseen.map(|unseen| (unseen.as_str(), unseen))))
        };
        Self {
            machine_id: given.machine_id,
            link: PullRequestLink::new(&given.host, &given.repository, given.number).unwrap(),
            role: given.discovery_role.map(|role| one_of(&role, &roles)),
            login: given.account_label,
            looked_at: given.observed_at,
            found,
            message: given.outcome_message,
        }
    }
}
