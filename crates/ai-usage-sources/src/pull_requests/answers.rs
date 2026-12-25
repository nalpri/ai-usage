//! What `gh` prints of one pull request. The dates in it are the ISO 8601 texts that GitHub writes. The TypeScript reader
//! also takes numbers, lists and other spellings for a date, which no `gh` prints, and which are none here.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::pull_request::{
    Checks, History, LARGEST_INTEGER, MAX_ADDRESS, MAX_NAME, Milestone, MilestoneKind, PullRequest, PullRequestLink,
    State,
};
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{cut, is_longer};
use ai_usage_domain::usage_row::exact_count;
use ai_usage_platform::time_zone;
use serde_json::Value;

/// The members that are asked for.
pub(super) const FIELDS: &str = "state,isDraft,reviewDecision,createdAt,closedAt,mergedAt,mergeable,mergeStateStatus,\
                                 updatedAt,title,url,headRefName,baseRefName,isCrossRepository,statusCheckRollup";
/// One question for the threads of the reviews and for what happened. Comments are not asked for, so that they take no
/// room from the rest, and the latest are given when there are more.
pub(super) const DETAIL_QUERY: &str = "query($owner: String!, $name: String!, $number: Int!) { \
    repository(owner: $owner, name: $name) { pullRequest(number: $number) { \
    reviewThreads(first: 100) { totalCount nodes { isResolved } } \
    reviews(last: 50, states: [APPROVED, CHANGES_REQUESTED]) { totalCount \
    nodes { state submittedAt author { login } } } \
    timelineItems(last: 30, itemTypes: [READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, CLOSED_EVENT, REOPENED_EVENT]) \
    { totalCount nodes { __typename ... on ReadyForReviewEvent { createdAt actor { login } } \
    ... on ConvertToDraftEvent { createdAt actor { login } } ... on ClosedEvent { createdAt actor { login } } \
    ... on ReopenedEvent { createdAt actor { login } } } } } } }";
/// As many as the question asks for.
const MAX_THREADS: u64 = 100;

/// What `gh pr view --json` prints.
pub(super) struct View {
    /// Without what only the detail tells.
    pull_request: PullRequest,
    /// The dates that are none.
    wrong_dates: Vec<&'static str>,
}

impl View {
    /// `None` when it is not what was asked for.
    pub(super) fn of_answer(answer: &str, link: &PullRequestLink) -> Option<Self> {
        let view: Value = json_input::from_str(answer).ok()?;
        let of = |name: &str| view.get(name).filter(|value| !value.is_null());
        let text = |name: &str| of(name)?.as_str();
        let short = |text: &str| cut(text, MAX_NAME).into_owned();
        // One that is there and is no text spoils the answer.
        let maybe = |name: &str| match of(name) {
            None => Some(None),
            Some(value) => value.as_str().map(|text| Some(short(text))),
        };
        let address = text("url").filter(|url| !is_longer(url, MAX_ADDRESS) && link.is_at(url))?;
        let mergeable = maybe("mergeable")?;
        if !matches!(
            mergeable.as_deref(),
            None | Some("MERGEABLE" | "CONFLICTING" | "UNKNOWN")
        ) {
            return None;
        }
        let checks = match of("statusCheckRollup") {
            None => Checks::Unknown,
            Some(items) => checks_of(items.as_array()?),
        };
        let mut wrong = Vec::new();
        let mut when = |name: &'static str| {
            maybe_instant(of(name)).unwrap_or_else(|| {
                wrong.push(name);
                None
            })
        };
        let pull_request = PullRequest {
            address: address.to_owned(),
            title: short(text("title")?),
            state: match text("state")? {
                "OPEN" => State::Open,
                "MERGED" => State::Merged,
                "CLOSED" => State::Closed,
                _ => return None,
            },
            is_draft: of("isDraft")?.as_bool()?,
            head: short(text("headRefName")?),
            base: short(text("baseRefName")?),
            is_from_fork: of("isCrossRepository").and_then(Value::as_bool),
            created_at: when("createdAt"),
            closed_at: when("closedAt"),
            updated_at: instant_of(of("updatedAt")?)?,
            merged_at: maybe_instant(of("mergedAt"))?,
            checks,
            review_decision: maybe("reviewDecision")?.filter(|decision| !decision.is_empty()),
            mergeable,
            merge_state: maybe("mergeStateStatus")?,
            unresolved_threads: None,
            history: None,
        };
        Some(Self {
            pull_request,
            wrong_dates: wrong,
        })
    }

    /// The pull request with its detail, and what could not be read of it.
    pub(super) fn with(self, detail: Detail) -> (PullRequest, Option<String>) {
        let Self {
            mut pull_request,
            wrong_dates,
        } = self;
        let mut untold = Vec::new();
        // On one that is not open no thread waits for anything.
        if pull_request.state == State::Open {
            match detail.unresolved_threads {
                Ok(count) => pull_request.unresolved_threads = Some(count),
                Err(reason) => untold.push(format!("Review threads unavailable: {reason}")),
            }
        }
        match detail.history {
            Ok(history) => pull_request.history = Some(history),
            Err(reason) => untold.push(format!("Status history unavailable: {reason}")),
        }
        if !wrong_dates.is_empty() {
            untold.push(format!("Invalid lifecycle dates: {}", wrong_dates.join(", ")));
        }
        (pull_request, (!untold.is_empty()).then(|| untold.join("; ")))
    }
}

/// The state of a commit, or what a check that is done concluded, for each of them.
fn checks_of(items: &[Value]) -> Checks {
    if items.is_empty() {
        return Checks::Unknown;
    }
    let of_item = |item: &Value| {
        let text = |name: &str| item.get(name).and_then(Value::as_str);
        let status = text("status");
        let concluded = text("conclusion").filter(|_| status == Some("COMPLETED"));
        match text("state").or(concluded).or(status) {
            Some("SUCCESS" | "SKIPPED" | "NEUTRAL") => Checks::Success,
            Some("FAILURE" | "ERROR" | "CANCELLED" | "TIMED_OUT") => Checks::Failure,
            Some("PENDING" | "IN_PROGRESS" | "QUEUED" | "EXPECTED" | "WAITING") => Checks::Pending,
            _ => Checks::Unknown,
        }
    };
    let found: Vec<Checks> = items.iter().map(of_item).collect();
    [Checks::Failure, Checks::Pending, Checks::Unknown]
        .into_iter()
        .find(|checks| found.contains(checks))
        .unwrap_or(Checks::Success)
}

/// What the question for the details is answered with. Each part is read by itself, and a text says why there is none.
pub(super) struct Detail {
    pub(super) unresolved_threads: Result<u64, String>,
    pub(super) history: Result<History, String>,
}

impl Detail {
    pub(super) fn untold(reason: &str) -> Self {
        Self {
            unresolved_threads: Err(reason.to_owned()),
            history: Err(reason.to_owned()),
        }
    }

    /// Beside an error GitHub may give a part of the answer, which is no answer here.
    pub(super) fn of_answer(answer: &str) -> Self {
        let Ok(body) = json_input::from_str::<Value>(answer) else {
            return Self::untold("invalid GraphQL response");
        };
        let has_errors = |errors: &Value| errors.as_array().is_none_or(|errors| !errors.is_empty());
        if !body.is_object() || body.get("errors").is_some_and(has_errors) {
            return Self::untold("GraphQL response contains errors");
        }
        let node = body.pointer("/data/repository/pullRequest");
        let Some(node) = node.filter(|node| node.is_object()) else {
            return Self::untold("invalid pull request node");
        };
        Self {
            unresolved_threads: unresolved_threads(node.get("reviewThreads")).map_err(str::to_owned),
            history: history_of(node).map_err(str::to_owned),
        }
    }
}

/// Only a whole list says how many there are.
fn unresolved_threads(connection: Option<&Value>) -> Result<u64, &'static str> {
    let total = connection.and_then(|connection| whole_number(connection.get("totalCount")?));
    let total = total.ok_or("invalid review thread connection")?;
    if total > MAX_THREADS {
        return Err("more than 100 threads; count is incomplete");
    }
    let nodes = connection.and_then(|connection| connection.get("nodes")?.as_array());
    let nodes = nodes
        .filter(|nodes| u64::try_from(nodes.len()) == Ok(total))
        .ok_or("incomplete review thread connection")?;
    let mut unresolved = 0;
    for node in nodes {
        let is_resolved = node.get("isResolved").and_then(Value::as_bool);
        unresolved += u64::from(!is_resolved.ok_or("invalid review thread node")?);
    }
    Ok(unresolved)
}

fn history_of(node: &Value) -> Result<History, &'static str> {
    let reviews = milestones(
        node.get("reviews"),
        ["state", "author", "submittedAt"],
        |state| match state {
            "APPROVED" => Some(MilestoneKind::Approved),
            "CHANGES_REQUESTED" => Some(MilestoneKind::ChangesRequested),
            _ => None,
        },
    );
    let (mut items, has_all_reviews) = reviews.ok_or("invalid review connection")?;
    let events = milestones(
        node.get("timelineItems"),
        ["__typename", "actor", "createdAt"],
        |kind| match kind {
            "ReadyForReviewEvent" => Some(MilestoneKind::ReadyForReview),
            "ConvertToDraftEvent" => Some(MilestoneKind::ConvertedToDraft),
            "ClosedEvent" => Some(MilestoneKind::Closed),
            "ReopenedEvent" => Some(MilestoneKind::Reopened),
            _ => None,
        },
    );
    let (events, has_all_events) = events.ok_or("invalid timeline connection")?;
    items.extend(events);
    items.sort_by_key(|milestone| (milestone.at, milestone.kind));
    Ok(History {
        is_complete: has_all_reviews && has_all_events,
        items,
    })
}

/// What one list says happened, and whether the list has all of it. The names are those of the members that say what it
/// was, who did it and when. `None` when one of them does not.
fn milestones(
    connection: Option<&Value>,
    [kind, actor, at]: [&str; 3],
    kind_of: impl Fn(&str) -> Option<MilestoneKind>,
) -> Option<(Vec<Milestone>, bool)> {
    let connection = connection?;
    let total = whole_number(connection.get("totalCount")?)?;
    let nodes = connection.get("nodes")?.as_array()?;
    let given = u64::try_from(nodes.len()).ok()?;
    let items = nodes.iter().map(|node| {
        let actor = match node.get(actor).filter(|actor| !actor.is_null()) {
            None => None,
            Some(actor) => Some(actor.get("login")?.as_str().filter(|login| !login.is_empty())?),
        };
        Some(Milestone {
            actor: actor.map(|login| cut(login, MAX_NAME).into_owned()),
            at: instant_of(node.get(at)?)?,
            kind: kind_of(node.get(kind)?.as_str()?)?,
        })
    });
    let items = items.collect::<Option<Vec<_>>>()?;
    (given <= total).then_some((items, given == total))
}

/// `None` for a date that is none, and nothing for one that is not there.
#[expect(
    clippy::option_option,
    reason = "a date that is missing is another thing than one that is wrong"
)]
fn maybe_instant(value: Option<&Value>) -> Option<Option<Instant>> {
    match value {
        None => Some(None),
        Some(Value::String(text)) if text.is_empty() => Some(None),
        Some(value) => instant_of(value).map(Some),
    }
}

pub(super) fn instant_of(value: &Value) -> Option<Instant> {
    instant_ms_in(value.as_str()?, &time_zone::of_host()).and_then(Instant::from_ms)
}

/// A number that JavaScript tells from the next one, however it is written.
pub(super) fn whole_number(value: &Value) -> Option<u64> {
    value
        .as_number()
        .and_then(exact_count)
        .filter(|number| *number <= LARGEST_INTEGER)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde::Deserialize;
    use serde_json::json;

    use super::super::search::links_of;
    use super::*;

    /// Answers of `gh`, each with what the TypeScript reader makes of it.
    #[derive(Deserialize)]
    struct Answers {
        views: Vec<(String, Value)>,
        details: Vec<(String, Value)>,
        searches: Vec<(String, Value)>,
    }

    const VIEW: &str = r#"{"baseRefName":"main","headRefName":"feat/plot","isDraft":false,"state":"OPEN","title":"Add a plot",
        "createdAt":"2026-07-14T08:00:00Z","updatedAt":"2026-07-15T08:30:00Z",
        "url":"https://github.com/example/garden/pull/7"}"#;
    const DETAIL: &str = r#"{"data":{"repository":{"pullRequest":{
        "reviews":{"nodes":[{"author":{"login":"gardener"},"state":"APPROVED","submittedAt":"2026-07-14T10:00:00Z"}],
            "totalCount":1},
        "reviewThreads":{"nodes":[{"isResolved":false},{"isResolved":true}],"totalCount":2},
        "timelineItems":{"nodes":[{"__typename":"ReadyForReviewEvent","actor":{"login":"planter"},
            "createdAt":"2026-07-14T09:00:00Z"}],"totalCount":1}}}}}"#;

    fn link() -> PullRequestLink {
        PullRequestLink::new("github.com", "example/garden", 7).unwrap()
    }

    fn read(view: &str, detail: &str) -> Option<Value> {
        let (found, message) = View::of_answer(view, &link())?.with(Detail::of_answer(detail));
        let mut told = json!({
            "baseRef": found.base, "checksRollup": found.checks.as_str(), "closedAt": found.closed_at,
            "createdAt": found.created_at, "draft": found.is_draft, "headRef": found.head,
            "mergeable": found.mergeable, "mergedAt": found.merged_at, "mergeStateStatus": found.merge_state,
            "outcome": "observed", "outcomeMessage": message, "reviewDecision": found.review_decision,
            "state": found.state.as_str(), "title": found.title, "unresolvedReviewThreads": found.unresolved_threads,
            "updatedAt": found.updated_at, "url": found.address,
        });
        // One of these that is not known is left out, and is no `null`.
        if let Some(is_from_fork) = found.is_from_fork {
            told["crossRepository"] = is_from_fork.into();
        }
        if let Some(history) = found.history {
            told["history"] = serde_json::to_value(history).unwrap();
        }
        Some(told)
    }

    fn compare(answers: &str) {
        let Answers {
            views,
            details,
            searches,
        } = json_input::from_str(answers).unwrap();
        for (view, expected) in views {
            assert_eq!(read(&view, DETAIL).unwrap_or_default(), expected, "{view}");
        }
        for (detail, expected) in details {
            let told = read(VIEW, &detail).unwrap();
            for name in ["history", "outcomeMessage", "unresolvedReviewThreads"] {
                assert_eq!(told.get(name), expected.get(name), "{name} of {detail}");
            }
        }
        for (search, expected) in searches {
            let found = links_of(&search).map(|links| {
                let link = |link: PullRequestLink| json!({ "host": link.host, "number": link.number, "repository": link.repository });
                links.into_iter().map(link).collect::<Value>()
            });
            assert_eq!(found.unwrap_or_default(), expected, "{search}");
        }
    }

    #[test]
    fn an_answer_of_gh_is_read_as_the_typescript_reader_reads_it() {
        compare(include_str!("../../tests/golden/pull-request-answers.json"));
    }

    #[test]
    #[ignore = "needs the dependencies of the TypeScript application"]
    fn other_answers_are_read_alike() {
        let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
        eprintln!("SEED={seed}");
        let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-pull-request-answers.js");
        let home = tempfile::TempDir::new().unwrap();
        let made = std::process::Command::new("bun")
            .arg(generator)
            .args([&seed, "3000"])
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        compare(std::str::from_utf8(&made.stdout).unwrap());
    }

    #[test]
    fn only_a_text_is_a_date() {
        for date in ["1784067600000", "[\"2026-07-14T09:00:00Z\"]"] {
            let view = VIEW.replace("\"2026-07-14T08:00:00Z\"", date);
            let told = read(&view, DETAIL).unwrap();
            assert_eq!(told["outcomeMessage"], "Invalid lifecycle dates: createdAt");
            assert_eq!(read(&VIEW.replace("\"2026-07-15T08:30:00Z\"", date), DETAIL), None);
        }
    }
}
