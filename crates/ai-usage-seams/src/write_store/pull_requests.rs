//! Looks at pull requests that found one, with the members of `PullRequestObservation` in `packages/report-core`.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pull_request::{Checks, PullRequest, PullRequestLink, PullRequestLook, Role, State};
use serde::Deserialize;

use crate::SeamError;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Observation {
    account_label: Option<String>,
    base_ref: String,
    checks_rollup: String,
    closed_at: Option<Instant>,
    created_at: Option<Instant>,
    discovery_role: Option<String>,
    draft: bool,
    head_ref: String,
    host: String,
    machine_id: String,
    mergeable: Option<String>,
    merged_at: Option<Instant>,
    merge_state_status: Option<String>,
    number: u64,
    observed_at: Instant,
    outcome: Found,
    outcome_message: Option<String>,
    repository: String,
    review_decision: Option<String>,
    state: String,
    title: String,
    unresolved_review_threads: Option<u64>,
    updated_at: Instant,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Found {
    Observed,
}

/// The one of `all` that is written as `word`.
fn known<T: Copy>(word: &str, all: &[T], written: impl Fn(T) -> &'static str) -> Result<T, SeamError> {
    let found = all.iter().copied().find(|one| written(*one) == word);
    found.ok_or_else(|| SeamError::Step(format!("nothing of a pull request is called {word}")))
}

impl TryFrom<Observation> for PullRequestLook {
    type Error = SeamError;

    fn try_from(given: Observation) -> Result<Self, SeamError> {
        let Found::Observed = given.outcome;
        let roles = [Role::Author, Role::Reviewer, Role::TeamReviewer];
        let states = [State::Open, State::Merged, State::Closed];
        let checks = [Checks::Success, Checks::Failure, Checks::Pending, Checks::Unknown];
        let role = given
            .discovery_role
            .map(|role| known(&role, &roles, Role::as_str))
            .transpose()?;
        let link = PullRequestLink::new(&given.host, &given.repository, given.number)
            .ok_or_else(|| SeamError::Step("there is no such pull request".to_owned()))?;
        Ok(Self {
            machine_id: given.machine_id,
            link,
            role,
            login: given.account_label,
            looked_at: given.observed_at,
            found: Ok(PullRequest {
                address: given.url,
                title: given.title,
                state: known(&given.state, &states, State::as_str)?,
                is_draft: given.draft,
                head: given.head_ref,
                base: given.base_ref,
                is_from_fork: None,
                created_at: given.created_at,
                updated_at: given.updated_at,
                merged_at: given.merged_at,
                closed_at: given.closed_at,
                checks: known(&given.checks_rollup, &checks, Checks::as_str)?,
                review_decision: given.review_decision,
                mergeable: given.mergeable,
                merge_state: given.merge_state_status,
                unresolved_threads: given.unresolved_review_threads,
                history: None,
            }),
            message: given.outcome_message,
        })
    }
}
