//! The open pull requests that a login wrote or is asked to review.

use std::collections::HashSet;

use ai_usage_domain::json_input;
use ai_usage_domain::pull_request::{GITHUB, PullRequestLink, Role};
use ai_usage_platform::process::ProcessError;
use ai_usage_platform::process::bounded::Completed;
use ai_usage_platform::process::environment::Environment;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::answers::{instant_of, whole_number};
use super::{Gh, SIGNED_OUT, TOKEN, trouble};
use crate::http_status::http_status;

/// The most that one search gives.
const MAX_RESULTS: usize = 50;
/// The first search that finds a pull request says why. `--review-requested` also finds what a team of the login is asked
/// for, so what only that one finds is asked of the team.
const SEARCHES: [(Role, &str); 3] = [
    (Role::Author, "--author=@me"),
    (Role::Reviewer, "user-review-requested:@me"),
    (Role::TeamReviewer, "--review-requested=@me"),
];

/// What the searches of one login found.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Found {
    pub links: Vec<(PullRequestLink, Role)>,
    /// Whether a search gave as many as it can, so that there may be more.
    pub is_truncated: bool,
    /// Why the searches ended early. What was found until then counts.
    pub failure: Option<SearchFailure>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SearchFailure {
    pub outcome: SearchOutcome,
    pub message: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SearchOutcome {
    Invalid,
    Network,
    NotFound,
    Timeout,
    Unauthenticated,
    /// `gh` is not there.
    Unavailable,
}

impl SearchOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Network => "network",
            Self::NotFound => "not-found",
            Self::Timeout => "timeout",
            Self::Unauthenticated => "unauthenticated",
            Self::Unavailable => "unavailable",
        }
    }
}

/// Searches with a login of `gh`, or with the active one, in the repositories of these owners, or in all without any.
/// `None` when it was stopped.
pub async fn search(
    login: Option<&str>,
    owners: &[String],
    environment: &Environment,
    cancellation: &CancellationToken,
) -> Option<Found> {
    let gh = Gh::new(environment, cancellation).with("GH_HOST", GITHUB);
    let mut found = Found::default();
    found.failure = find(gh, login, owners, &mut found).await.err();
    (!cancellation.is_cancelled()).then_some(found)
}

async fn find(gh: Gh<'_>, login: Option<&str>, owners: &[String], found: &mut Found) -> Result<(), SearchFailure> {
    let token = output_of(gh.token(login).await).map_err(|failure| {
        if failure.outcome == SearchOutcome::Network {
            return no_token();
        }
        failure
    })?;
    if token.is_empty() {
        return Err(no_token());
    }
    let gh = gh.with(TOKEN, &token);
    let mut seen = HashSet::new();
    let limit = MAX_RESULTS.to_string();
    for (role, question) in SEARCHES {
        let mut arguments = vec!["search", "prs", question, "--state=open"];
        arguments.extend(["--json", "number,repository,title,url,updatedAt,isDraft"]);
        arguments.extend(["--limit", &limit]);
        arguments.extend(owners.iter().flat_map(|owner| ["--owner", owner]));
        let answer = output_of(gh.ask(&arguments).await)?;
        let links = links_of(&answer).ok_or_else(|| SearchFailure {
            outcome: SearchOutcome::Invalid,
            message: "gh returned an unexpected pull request search shape".to_owned(),
        })?;
        found.is_truncated |= links.len() >= MAX_RESULTS;
        for link in links.into_iter().take(MAX_RESULTS) {
            if is_owned(&link, owners) && seen.insert(link.identity()) {
                found.links.push((link, role));
            }
        }
    }
    Ok(())
}

fn no_token() -> SearchFailure {
    SearchFailure {
        outcome: SearchOutcome::Unauthenticated,
        message: "gh has no stored account token".to_owned(),
    }
}

fn is_owned(link: &PullRequestLink, owners: &[String]) -> bool {
    let owner = link.repository.split('/').next().unwrap_or_default();
    owners.is_empty() || owners.iter().any(|wanted| wanted.eq_ignore_ascii_case(owner))
}

/// What a call printed that went well.
fn output_of(answer: Result<Completed<()>, ProcessError>) -> Result<String, SearchFailure> {
    let answer = answer.map_err(|error| {
        let (outcome, trouble) = match error {
            ProcessError::Unavailable | ProcessError::Refused => (SearchOutcome::Unavailable, trouble(error)),
            ProcessError::TimedOut => (SearchOutcome::Timeout, "timed-out"),
            ProcessError::OutputLimit
            | ProcessError::Signalled
            | ProcessError::OutputHeld
            | ProcessError::Undecodable
            | ProcessError::Closed
            | ProcessError::Cancelled => (SearchOutcome::Invalid, trouble(error)),
        };
        SearchFailure {
            outcome,
            message: format!("gh discovery {trouble}"),
        }
    })?;
    if answer.exit_code == 0 {
        return Ok(answer.output);
    }
    let body = json_input::from_str::<Value>(&answer.output).ok();
    let outcome = match body.as_ref().and_then(http_status) {
        _ if answer.exit_code == SIGNED_OUT => SearchOutcome::Unauthenticated,
        Some(401) => SearchOutcome::Unauthenticated,
        Some(404) => SearchOutcome::NotFound,
        _ => SearchOutcome::Network,
    };
    Err(SearchFailure {
        outcome,
        message: format!("gh discovery {} (exit {})", outcome.as_str(), answer.exit_code),
    })
}

/// Reads the list that `gh search prs --json` prints. `None` when one of it is not what was asked for.
pub(super) fn links_of(answer: &str) -> Option<Vec<PullRequestLink>> {
    let rows: Value = json_input::from_str(answer).ok()?;
    rows.as_array()?.iter().map(link_of).collect()
}

fn link_of(row: &Value) -> Option<PullRequestLink> {
    let repository = row.get("repository")?.get("nameWithOwner")?.as_str()?;
    let number = whole_number(row.get("number")?)?;
    let link = PullRequestLink::new(GITHUB, repository, number)?;
    let owner = repository.split('/').next().unwrap_or_default();
    // A name of an account has no other marks.
    let is_owner = owner.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    let is_whole = row.get("isDraft")?.is_boolean() && row.get("title")?.is_string();
    let address = row.get("url")?.as_str()?;
    let is_same = address == format!("https://{GITHUB}/{repository}/pull/{number}");
    instant_of(row.get("updatedAt")?)?;
    (is_owner && is_whole && is_same).then_some(link)
}
