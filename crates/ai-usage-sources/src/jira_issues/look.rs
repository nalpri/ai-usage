//! The looks at issues, a few at once.

use ai_usage_domain::jira_issue::{Issue, IssueKey, IssueLook, MAX_LOOKS, MAX_MESSAGE};
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_domain::unseen::Unseen;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::ProcessError;
use ai_usage_platform::process::environment::Environment;
use futures_util::{StreamExt as _, stream};
use serde_json::Value;
use tokio::sync::{Mutex, OnceCell};
use tokio_util::sync::CancellationToken;

use super::answers::{View, site_of};
use super::{Acli, NOT_INSTALLED};
use crate::client_answers::Failure;
use crate::http_status::{http_status, stated_status};

/// The looks that are taken at once.
const AT_ONCE: usize = 3;
const FIELDS: &str = "key,summary,status,assignee,updated,parent,comment";
const TO_SIGN_IN: &str = "sign in to Jira (acli jira auth login)";

/// Looks at these issues, each named once, and at no more than the first [`MAX_LOOKS`]. The looks are in the order of the
/// issues.
///
/// Whatever is wrong with one of them is what the look at it found. When something is wrong that the next ones would meet
/// too, they are not asked about, and their looks say so. `None` when it was stopped.
pub async fn look_at(
    keys: &[IssueKey],
    environment: &Environment,
    machine_id: &str,
    clock: &Clock,
    cancellation: &CancellationToken,
) -> Option<Vec<IssueLook>> {
    let acli = Acli::new(environment, cancellation);
    // What the looks at once share: the site, which is asked for when one needs it, and what stops them all.
    let (site, stopped) = (OnceCell::new(), Mutex::new(None));
    let (acli, site, stopped) = (&acli, &site, &stopped);
    let look = |(at, key): (usize, &IssueKey)| {
        let key = key.clone();
        async move {
            let looked_at = clock.now().into();
            let known: Option<Failure> = stopped.lock().await.clone();
            let seen = match known {
                Some(failure) => Err(failure.passed_on()),
                None => {
                    let seen = see(acli, &key, site).await;
                    if let Err(failure) = &seen
                        && failure.is_for_all
                    {
                        *stopped.lock().await = Some(failure.clone());
                    }
                    seen
                }
            };
            let message = seen.as_ref().err();
            let message = message.map(|failure| cut(&failure.message, MAX_MESSAGE).into_owned());
            let look = IssueLook {
                machine_id: machine_id.to_owned(),
                key,
                looked_at,
                found: seen.map_err(|failure| failure.unseen),
                message,
            };
            (at, look)
        }
    };
    let looks = stream::iter(keys.iter().take(MAX_LOOKS).enumerate()).map(look);
    let mut looks: Vec<(usize, IssueLook)> = looks.buffer_unordered(AT_ONCE).collect().await;
    looks.sort_by_key(|(at, _)| *at);
    (!cancellation.is_cancelled()).then(|| looks.into_iter().map(|(_, look)| look).collect())
}

async fn see(acli: &Acli<'_>, key: &IssueKey, site: &OnceCell<Option<String>>) -> Result<Issue, Failure> {
    let view = ["jira", "workitem", "view", key.as_str(), "--fields", FIELDS, "--json"];
    let view = acli.ask(&view).await.map_err(|error| match error {
        ProcessError::TimedOut => Failure::of_all(Unseen::Timeout, "acli timed out"),
        ProcessError::Unavailable | ProcessError::Refused => Failure::of_all(Unseen::Disabled, NOT_INSTALLED),
        ProcessError::OutputLimit => Failure::of_one(Unseen::Invalid, "acli output exceeded the size ceiling"),
        ProcessError::Signalled
        | ProcessError::OutputHeld
        | ProcessError::Undecodable
        | ProcessError::Closed
        | ProcessError::Cancelled => Failure::of_one(Unseen::Invalid, "acli output could not be read"),
    })?;
    if view.exit_code != 0 {
        return Err(why_unseen(view.exit_code, &view.output));
    }
    let View { mut issue, needs_site } = View::of_answer(&view.output, key)
        .ok_or_else(|| Failure::of_one(Unseen::Invalid, "acli returned an unexpected issue shape"))?;
    if needs_site {
        let site = site.get_or_init(async || {
            let status = acli.ask(&["jira", "auth", "status"]).await.ok()?;
            (status.exit_code == 0).then(|| site_of(&status.output)).flatten()
        });
        issue.address = site.await.as_ref().map(|site| format!("{site}/browse/{key}"));
    }
    Ok(issue)
}

/// Only what `acli` prints as its answer tells: a status of Jira, or nothing at all.
pub(super) fn why_unseen(exit_code: i32, answer: &str) -> Failure {
    let answer = trimmed(answer);
    if answer.is_empty() {
        let message = format!("acli exited {exit_code} without output (network failure or not signed in)");
        return Failure::of_all(Unseen::Network, message);
    }
    let Ok(body) = json_input::from_str::<Value>(answer) else {
        let message = format!("acli exited {exit_code} with an unreadable body");
        return Failure::of_one(Unseen::Invalid, message);
    };
    match http_status(&body) {
        Some(status @ (401 | 403)) => {
            let message = format!("Jira rejected the credentials (HTTP {status}); {TO_SIGN_IN}");
            Failure::of_all(Unseen::Unauthenticated, message)
        }
        Some(404) => {
            let message = "Jira returned HTTP 404 (not found or not visible to this account)";
            Failure::of_one(Unseen::NotFound, message)
        }
        _ => {
            let message = match stated_status(&body) {
                Some(status) => format!("Jira returned HTTP {}", stringify(&status.into())),
                None => format!("acli exited {exit_code} with an error body without an HTTP status"),
            };
            Failure::of_one(Unseen::Network, message)
        }
    }
}
