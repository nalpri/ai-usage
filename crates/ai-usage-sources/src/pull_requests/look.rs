//! The looks at pull requests, one after the other.

use ai_usage_domain::json_input;
use ai_usage_domain::pull_request::{
    GITHUB, MAX_LINKS, MAX_MESSAGE, PullRequest, PullRequestLink, PullRequestLook, Role, Unseen,
};
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::ProcessError;
use ai_usage_platform::process::environment::Environment;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::answers::{DETAIL_QUERY, Detail, FIELDS, View};
use super::{Gh, SIGNED_OUT, TOKEN, trouble};

/// Looks at these pull requests with a login of `gh`, or with the active one: at each one once, and at no more than the
/// first [`MAX_LINKS`]. A link that can name none has no look.
///
/// Whatever is wrong with one of them is what the look at it found. When something is wrong that the next ones would meet
/// too, they are not asked about, and their looks say so: a machine without a network waits once. `None` when it was
/// stopped.
pub async fn look_at(
    links: &[(PullRequestLink, Option<Role>)],
    login: Option<&str>,
    environment: &Environment,
    machine_id: &str,
    clock: &Clock,
    cancellation: &CancellationToken,
) -> Option<Vec<PullRequestLook>> {
    let look = |(link, role): (PullRequestLink, Option<Role>)| PullRequestLook {
        machine_id: machine_id.to_owned(),
        link,
        role,
        login: login.map(str::to_owned),
        looked_at: clock.now().into(),
        found: Err(Unseen::Disabled),
        message: Some("host not supported in this version".to_owned()),
    };
    let (known, others): (Vec<_>, Vec<_>) = each_once(links)
        .into_iter()
        .take(MAX_LINKS)
        .partition(|(link, _)| link.host == GITHUB);
    let mut looks: Vec<PullRequestLook> = others.into_iter().map(look).collect();
    if known.is_empty() {
        return Some(looks);
    }
    let gh = Gh::new(environment, cancellation);
    let mut signed_in = token(&gh, login).await.map(|token| gh.with(TOKEN, &token));
    for named in known {
        let mut look = look(named);
        let seen = match &signed_in {
            Ok(gh) => see(gh, &look.link).await,
            Err(failure) => Err(Failure {
                message: format!("not attempted: {}", failure.message),
                ..failure.clone()
            }),
        };
        if cancellation.is_cancelled() {
            return None;
        }
        (look.found, look.message) = match seen {
            Ok((pull_request, message)) => (Ok(pull_request), message),
            Err(failure) => {
                let message = cut(&failure.message, MAX_MESSAGE).into_owned();
                let unseen = failure.unseen;
                if failure.is_for_all && signed_in.is_ok() {
                    signed_in = Err(failure);
                }
                (Err(unseen), Some(message))
            }
        };
        looks.push(look);
    }
    Some(looks)
}

/// With the first role that one of its links has.
fn each_once(links: &[(PullRequestLink, Option<Role>)]) -> Vec<(PullRequestLink, Option<Role>)> {
    let mut each: Vec<(PullRequestLink, Option<Role>)> = Vec::new();
    for (link, role) in links.iter().filter(|(link, _)| link.is_sound()) {
        let is_same = |(known, _): &&mut (PullRequestLink, _)| known.identity() == link.identity();
        match each.iter_mut().find(is_same) {
            Some((_, known)) => *known = known.or(*role),
            None => each.push((link.clone(), *role)),
        }
    }
    each
}

#[derive(Clone)]
struct Failure {
    unseen: Unseen,
    message: String,
    /// Whether the next ones would meet it too.
    is_for_all: bool,
}

impl Failure {
    fn of_one(unseen: Unseen, message: impl Into<String>) -> Self {
        Self {
            unseen,
            message: message.into(),
            is_for_all: false,
        }
    }

    fn of_all(unseen: Unseen, message: impl Into<String>) -> Self {
        Self {
            is_for_all: true,
            ..Self::of_one(unseen, message)
        }
    }
}

async fn token(gh: &Gh<'_>, login: Option<&str>) -> Result<String, Failure> {
    match gh.token(login).await {
        Ok(answer) if answer.exit_code == 0 && !answer.output.is_empty() => Ok(answer.output),
        Err(ProcessError::TimedOut) => Err(Failure::of_all(
            Unseen::Timeout,
            "gh timed out while reading the account token",
        )),
        Err(ProcessError::Unavailable | ProcessError::Refused) => Err(not_installed()),
        Ok(_) | Err(_) => {
            let login = login.unwrap_or("the active account");
            let message = format!("gh has no stored token for {login} on {GITHUB}");
            Err(Failure::of_all(Unseen::Unauthenticated, message))
        }
    }
}

fn not_installed() -> Failure {
    Failure::of_all(Unseen::Disabled, "gh is not installed")
}

/// What is there, and what could not be read of it.
async fn see(gh: &Gh<'_>, link: &PullRequestLink) -> Result<(PullRequest, Option<String>), Failure> {
    let number = link.number.to_string();
    let view = ["pr", "view", &number, "--repo", &link.repository, "--json", FIELDS];
    let view = gh.ask(&view).await.map_err(|error| match error {
        ProcessError::TimedOut => Failure::of_all(Unseen::Timeout, "gh timed out"),
        ProcessError::Unavailable | ProcessError::Refused => not_installed(),
        ProcessError::OutputLimit => Failure::of_one(Unseen::Invalid, "gh output exceeded the size ceiling"),
        ProcessError::Signalled
        | ProcessError::OutputHeld
        | ProcessError::Undecodable
        | ProcessError::Closed
        | ProcessError::Cancelled => Failure::of_one(Unseen::Invalid, "gh output could not be read"),
    })?;
    match view.exit_code {
        0 => {}
        SIGNED_OUT => {
            let message = "gh reported that authentication is required (exit 4)";
            return Err(Failure::of_all(Unseen::Unauthenticated, message));
        }
        _ if trimmed(&view.output).is_empty() => return Err(why_unseen(gh, link).await),
        code => {
            let message = format!("gh exited {code} with unexpected output");
            return Err(Failure::of_one(Unseen::Invalid, message));
        }
    }
    let view = View::of_answer(&view.output, link)
        .ok_or_else(|| Failure::of_one(Unseen::Invalid, "gh returned an unexpected pull request shape"))?;
    Ok(view.with(ask_for_detail(gh, link).await))
}

async fn ask_for_detail(gh: &Gh<'_>, link: &PullRequestLink) -> Detail {
    let (owner, name) = link.repository.split_once('/').unwrap_or_default();
    let [query, owner, name, number] = [
        format!("query={DETAIL_QUERY}"),
        format!("owner={owner}"),
        format!("name={name}"),
        format!("number={}", link.number),
    ];
    let question = ["api", "graphql", "-f", &query, "-f", &owner, "-f", &name, "-F", &number];
    match gh.ask(&question).await {
        Ok(answer) if answer.exit_code == 0 => Detail::of_answer(&answer.output),
        Ok(answer) => Detail::untold(&format!("gh exited {}", answer.exit_code)),
        Err(error) => Detail::untold(&format!("gh {}", trouble(error))),
    }
}

/// `gh pr view` tells people only why it failed. The same question to the API is answered with a status.
async fn why_unseen(gh: &Gh<'_>, link: &PullRequestLink) -> Failure {
    let path = format!("repos/{}/pulls/{}", link.repository, link.number);
    let answer = match gh.ask(&["api", &path]).await {
        Ok(answer) => answer,
        Err(ProcessError::TimedOut) => {
            return Failure::of_all(Unseen::Timeout, "gh timed out during the follow-up REST read");
        }
        Err(error) => {
            return Failure::of_one(Unseen::Invalid, format!("gh follow-up REST read {}", trouble(error)));
        }
    };
    let output = trimmed(&answer.output);
    if output.is_empty() {
        let message = "gh exited 1 without output (network failure or not found)";
        return Failure::of_all(Unseen::Network, message);
    }
    let Ok(body) = json_input::from_str::<Value>(output) else {
        return Failure::of_one(Unseen::Invalid, "gh follow-up REST read returned an unreadable body");
    };
    if answer.exit_code == 0 {
        let message = "gh pr view failed although the REST read of the same pull request succeeded";
        return Failure::of_one(Unseen::Invalid, message);
    }
    // `gh` prints the status as a text here.
    match body.get("status").and_then(Value::as_str) {
        Some("404") => Failure::of_one(
            Unseen::NotFound,
            "GitHub returned HTTP 404 (not found or not visible to this account)",
        ),
        Some("401") => Failure::of_all(Unseen::Unauthenticated, "GitHub rejected the credentials (HTTP 401)"),
        Some("403") => Failure::of_one(Unseen::Network, "GitHub returned HTTP 403 (forbidden or rate limited)"),
        Some(status) => Failure::of_one(Unseen::Network, format!("GitHub returned HTTP {status}")),
        None => Failure::of_one(Unseen::Network, "GitHub returned an error without an HTTP status"),
    }
}
