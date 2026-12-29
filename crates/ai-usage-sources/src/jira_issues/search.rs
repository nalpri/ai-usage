//! The issues that a login has, and those that changed.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::IssueKey;
use ai_usage_domain::jira_sync::MAX_ASKED;
use ai_usage_domain::json_input::down_to;
use ai_usage_platform::process::environment::Environment;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::{ACLI, Acli, NOT_INSTALLED};
use crate::client_answers::{SearchFailure, SearchOutcome, whole_number};
use crate::http_status::{body_of, http_status};

/// The most that one search gives.
const MAX_RESULTS: usize = 50;
/// How deep an answer is read: down to the key of each issue in the list of it.
const LEVELS: usize = 3;
/// The issues that the login has and that are not done.
const ASSIGNED: &str = "assignee = currentUser() AND statusCategory != Done";
const MS_PER_MINUTE: i64 = 60_000;

/// What a search found, each one once.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Found {
    pub keys: Vec<IssueKey>,
    /// Whether there may be more.
    pub is_truncated: bool,
}

/// The issues that the login of `acli` has. `None` when it was stopped.
pub async fn assigned(
    environment: &Environment,
    cancellation: &CancellationToken,
) -> Option<Result<Found, SearchFailure>> {
    let found = search(&Acli::new(environment, cancellation), ASSIGNED).await;
    (!cancellation.is_cancelled()).then_some(found)
}

/// Which of these issues changed since then. [`MAX_ASKED`] of them are asked about at once, so that an answer about all
/// of them never looks cut. The first question without a whole answer is the last one: what was found until then comes
/// with it. `None` when it was stopped.
pub async fn changed_since(
    since: Instant,
    now: Instant,
    keys: &[IssueKey],
    environment: &Environment,
    cancellation: &CancellationToken,
) -> Option<(Vec<IssueKey>, Option<ChangesUnknown>)> {
    let acli = Acli::new(environment, cancellation);
    let mut changed = Vec::new();
    for asked in keys.chunks(MAX_ASKED) {
        let found = search(&acli, &question(asked, minutes_since(since, now))).await;
        if cancellation.is_cancelled() {
            return None;
        }
        match found
            .map_err(ChangesUnknown::Failed)
            .and_then(|found| of_these(found, asked))
        {
            Ok(found) => changed.extend(found),
            Err(unknown) => return Some((changed, Some(unknown))),
        }
    }
    Some((changed, None))
}

/// Why it is not known what changed.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChangesUnknown {
    Failed(SearchFailure),
    /// More changed than one answer has.
    Truncated,
}

fn of_these(found: Found, asked: &[IssueKey]) -> Result<Vec<IssueKey>, ChangesUnknown> {
    if found.keys.iter().any(|key| !asked.contains(key)) {
        return Err(ChangesUnknown::Failed(SearchFailure {
            outcome: SearchOutcome::Invalid,
            message: "Jira change search scope or response is invalid".to_owned(),
        }));
    }
    if found.is_truncated {
        return Err(ChangesUnknown::Truncated);
    }
    Ok(found.keys)
}

/// Whole minutes from now, since nobody knows the zone in which Jira reads a time. Two more than it takes, for what Jira
/// finds late.
fn minutes_since(since: Instant, now: Instant) -> i64 {
    let minutes = (now.ms() - since.ms() + MS_PER_MINUTE - 1).div_euclid(MS_PER_MINUTE);
    (minutes + 2).max(2)
}

fn question(keys: &[IssueKey], minutes: i64) -> String {
    let keys: Vec<&str> = keys.iter().map(IssueKey::as_str).collect();
    let keys = keys.join(",");
    format!(r#"key IN ({keys}) AND updated >= "-{minutes}m" ORDER BY updated ASC"#)
}

async fn search(acli: &Acli<'_>, question: &str) -> Result<Found, SearchFailure> {
    let limit = MAX_RESULTS.to_string();
    let arguments = [
        "jira", "workitem", "search", "--jql", question, "--json", "--limit", &limit,
    ];
    let answer = acli.ask(&arguments).await.map_err(|error| {
        let failure = SearchFailure::of_call(ACLI, error);
        if failure.outcome == SearchOutcome::Unavailable {
            return SearchFailure {
                message: NOT_INSTALLED.to_owned(),
                ..failure
            };
        }
        failure
    })?;
    if answer.exit_code != 0 {
        return Err(why_none(answer.exit_code, &answer.output));
    }
    found_in(&answer.output).ok_or_else(|| SearchFailure {
        outcome: SearchOutcome::Invalid,
        message: "acli returned an unexpected issue search shape".to_owned(),
    })
}

/// Why a search that `acli` ended with a failure found nothing.
pub(super) fn why_none(exit_code: i32, answer: &str) -> SearchFailure {
    let outcome = match body_of(answer).as_ref().and_then(http_status) {
        Some(401 | 403) => SearchOutcome::Unauthenticated,
        Some(404) => SearchOutcome::NotFound,
        _ => SearchOutcome::Network,
    };
    SearchFailure::of_status(ACLI, outcome, exit_code)
}

/// Reads a list of issues, or an object with the list and the number of all that there are. `None` when one of it is not
/// what was asked for.
pub(super) fn found_in(answer: &str) -> Option<Found> {
    // What nobody reads of an issue may be nested as deep as it likes.
    let answer = down_to(answer, LEVELS).ok()?;
    let (rows, total) = match &answer {
        Value::Array(rows) => (rows, None),
        Value::Object(members) => {
            let rows = members.get("issues")?.as_array()?;
            let total = match members.get("total") {
                None => None,
                Some(total) => Some(
                    usize::try_from(whole_number(total)?)
                        .ok()
                        .filter(|total| *total >= rows.len())?,
                ),
            };
            (rows, total)
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => return None,
    };
    let keys = rows.iter().map(|row| IssueKey::new(row.get("key")?.as_str()?));
    let keys = keys.collect::<Option<Vec<_>>>()?;
    let is_truncated = keys.len() >= MAX_RESULTS || total.is_some_and(|total| total > keys.len());
    let mut seen = HashSet::new();
    let keys = keys
        .into_iter()
        .take(MAX_RESULTS)
        .filter(|key| seen.insert(key.clone()));
    Some(Found {
        keys: keys.collect(),
        is_truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_time_since_the_last_answer_is_told_in_minutes() {
        let since = Instant::from_ms(1_800_000_000_000).unwrap();
        for (ms, expected) in [
            (0, 2),
            (1, 3),
            (60_000, 3),
            (60_001, 4),
            (19_620_000, 329),
            (-1, 2),
            (-600_000, 2),
        ] {
            let now = Instant::from_ms(since.ms() + ms).unwrap();
            assert_eq!(minutes_since(since, now), expected, "{ms}");
        }
        let keys = ["KEY-2", "KEY-1"].map(|key| IssueKey::new(key).unwrap());
        let expected = r#"key IN (KEY-2,KEY-1) AND updated >= "-3m" ORDER BY updated ASC"#;
        assert_eq!(question(&keys, 3), expected);
    }
}
