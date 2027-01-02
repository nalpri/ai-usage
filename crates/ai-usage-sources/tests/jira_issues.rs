//! How `acli` is asked, and what is told of each way in which a call can end. What its answers say is read beside the
//! TypeScript application in the tests of the crate itself.
//!
//! The real one is never started: the environment of these tests has the directory of a stand-in as its whole path.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

mod clients;
#[path = "clients/machine.rs"]
mod machine;

use std::path::PathBuf;
use std::time::{Duration, Instant};

use ai_usage_domain::instant::Instant as Moment;
use ai_usage_domain::jira_issue::{IssueKey, IssueLook};
use ai_usage_platform::clock::Clock;
use ai_usage_sources::client_answers::{SearchFailure, SearchOutcome};
use ai_usage_sources::jira_issues::{ChangesUnknown, Found, assigned, changed_since, look_at};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use self::machine::{Machine, Way};

/// So much of an answer is read, and not a byte more.
const READ: usize = 512 * 1024;
const SITE: &str = "garden.atlassian.net";
/// Where Jira answers programs, and nobody else.
const SERVICE: &str = "https://api.atl-paas.net/rest/api/3/issue/1";

fn key(number: u64) -> IssueKey {
    IssueKey::new(&format!("KEY-{number}")).unwrap()
}

fn keys(numbers: impl IntoIterator<Item = u64>) -> Vec<IssueKey> {
    numbers.into_iter().map(key).collect()
}

fn installed() -> Machine {
    Machine::with("acli", READ)
}

/// Issues of which nothing but this can be told.
fn having(numbers: impl IntoIterator<Item = u64>) -> Machine {
    let machine = installed();
    for number in numbers {
        has(
            &machine,
            number,
            &json!({ "fields": { "summary": format!("Plot {number}") } }),
        );
    }
    machine
}

fn has(machine: &Machine, number: u64, view: &Value) {
    machine.answers(key(number).as_str(), 0, &view.to_string());
}

async fn looks(machine: &Machine, numbers: impl IntoIterator<Item = u64>) -> Vec<IssueLook> {
    let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
    let environment = machine.environment();
    let looks = look_at(&keys(numbers), &environment, "desk", &clock, &CancellationToken::new()).await;
    looks.unwrap()
}

/// The outcome and the message of a look at each of these.
async fn endings(machine: &Machine, numbers: &[u64]) -> Vec<(&'static str, Option<String>)> {
    let looks = looks(machine, numbers.iter().copied()).await;
    looks.into_iter().map(|look| (look.outcome(), look.message)).collect()
}

/// Several are asked at once, in no order.
fn sorted_calls(machine: &Machine) -> Vec<String> {
    let mut calls = machine.calls();
    calls.sort();
    calls
}

async fn find(machine: &Machine) -> Result<Found, SearchFailure> {
    let found = assigned(&machine.environment(), &CancellationToken::new()).await;
    found.unwrap()
}

async fn changes(machine: &Machine, asked: &[IssueKey]) -> (Vec<IssueKey>, Option<ChangesUnknown>) {
    let at = |ms: i64| Moment::from_ms(1_800_000_000_000 + ms).unwrap();
    let environment = machine.environment();
    let changes = changed_since(at(0), at(300_000), asked, &environment, &CancellationToken::new()).await;
    changes.unwrap()
}

fn rows(numbers: impl IntoIterator<Item = u64>) -> Value {
    let rows = numbers.into_iter().map(|number| json!({ "key": key(number).as_str() }));
    rows.collect()
}

fn failure(outcome: SearchOutcome, message: &str) -> SearchFailure {
    SearchFailure {
        outcome,
        message: message.to_owned(),
    }
}

#[tokio::test]
async fn an_issue_is_asked_for_by_its_key_and_acli_asks_nobody() {
    let mut machine = having([7]);
    machine
        .more
        .push(("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nowhere/bus".to_owned()));
    let look = looks(&machine, [7]).await.remove(0);
    assert_eq!(look.found.unwrap().summary.as_deref(), Some("Plot 7"));
    assert_eq!((look.key, &*look.machine_id, look.message), (key(7), "desk", None));
    assert_eq!(look.looked_at.to_string(), "2026-07-15T10:00:00.000Z");
    let fields = "key,summary,status,assignee,updated,parent,comment";
    assert_eq!(
        machine.text("asked"),
        format!("KEY-7\tjira\tworkitem\tview\tKEY-7\t--fields\t{fields}\t--json\n")
    );
    let variables = machine.text("variables-KEY-7");
    for variable in ["CI=1", "HOME=/nowhere", "NO_COLOR=1", "PAGER=cat"] {
        assert!(
            variables.lines().any(|line| line == variable),
            "{variable} in {variables}"
        );
    }
    // Unlike `gh`, it is not told where a keyring could be.
    for other in ["/secret", "/nowhere/bus"] {
        assert!(!variables.contains(other), "{other} in {variables}");
    }
}

#[tokio::test]
async fn the_first_twenty_are_looked_at_three_at_once_and_told_in_their_order() {
    let numbers: Vec<u64> = (1..=21).rev().collect();
    let machine = having(1..=21);
    let looks = looks(&machine, numbers.clone()).await;
    let told: Vec<_> = looks.iter().map(|look| look.key.clone()).collect();
    assert_eq!(told, keys(numbers[..20].to_vec()));
    assert!(looks.iter().all(|look| look.outcome() == "observed"));
    assert_eq!(machine.calls().len(), 20);

    let machine = having(1..=5);
    for silent in ["KEY-1", "KEY-2", "KEY-3"] {
        machine.fails(silent, Way::Silent);
    }
    let endings = machine.without_waiting(3, endings(&machine, &[1, 2, 3, 4, 5])).await;
    let of_its_own = ("timeout", Some("acli timed out".to_owned()));
    let passed_on = ("timeout", Some("not attempted: acli timed out".to_owned()));
    assert_eq!(endings[..3], [of_its_own.clone(), of_its_own.clone(), of_its_own]);
    assert_eq!(endings[3..], [passed_on.clone(), passed_on]);
    assert_eq!(sorted_calls(&machine), ["KEY-1", "KEY-2", "KEY-3"]);
}

#[tokio::test]
async fn what_is_wrong_with_one_issue_stops_no_other() {
    for (code, text, outcome, message) in [
        (0, "[]", "invalid", "acli returned an unexpected issue shape"),
        (0, "", "invalid", "acli returned an unexpected issue shape"),
        (1, "sorry", "invalid", "acli exited 1 with an unreadable body"),
        (
            3,
            "{}",
            "network",
            "acli exited 3 with an error body without an HTTP status",
        ),
        (
            1,
            r#"{"status":404}"#,
            "not-found",
            "Jira returned HTTP 404 (not found or not visible to this account)",
        ),
        (1, r#" {"error":{"code":"500"}} "#, "network", "Jira returned HTTP 500"),
        (1, r#"{"status":400}"#, "network", "Jira returned HTTP 400"),
        // The first number counts, also when it is no status. The issue is not gone.
        (
            1,
            r#"{"status":500.5,"code":404}"#,
            "network",
            "Jira returned HTTP 500.5",
        ),
    ] {
        let machine = having([2, 3, 4, 5]);
        machine.answers("KEY-1", code, text);
        let endings = endings(&machine, &[1, 2, 3, 4, 5]).await;
        assert_eq!(endings[0], (outcome, Some(message.to_owned())), "{text}");
        assert!(
            endings[1..].iter().all(|ending| *ending == ("observed", None)),
            "{text}"
        );
    }
}

#[tokio::test]
async fn what_the_next_ones_would_meet_too_ends_the_questions() {
    for (code, text, outcome, message) in [
        (
            1,
            "",
            "network",
            "acli exited 1 without output (network failure or not signed in)",
        ),
        (
            2,
            "\u{feff} \n\u{a0}",
            "network",
            "acli exited 2 without output (network failure or not signed in)",
        ),
        (
            1,
            r#"{"status":401}"#,
            "unauthenticated",
            "Jira rejected the credentials (HTTP 401); sign in to Jira (acli jira auth login)",
        ),
        (
            1,
            r#"{"response":{"statusCode":"403"}}"#,
            "unauthenticated",
            "Jira rejected the credentials (HTTP 403); sign in to Jira (acli jira auth login)",
        ),
    ] {
        let machine = having([4, 5]);
        // The first three are asked at once, and the next ones when one of these has an end.
        for name in ["KEY-1", "KEY-2", "KEY-3"] {
            machine.answers(name, code, text);
        }
        let endings = endings(&machine, &[1, 2, 3, 4, 5]).await;
        let of_its_own = (outcome, Some(message.to_owned()));
        let passed_on = (outcome, Some(format!("not attempted: {message}")));
        assert_eq!(endings, [vec![of_its_own; 3], vec![passed_on; 2]].concat());
        assert_eq!(sorted_calls(&machine), ["KEY-1", "KEY-2", "KEY-3"]);
    }
}

#[tokio::test]
async fn nobody_is_asked_without_the_program() {
    let machine = having([1, 2]);
    std::fs::rename(machine.path("acli"), machine.path("another")).unwrap();
    let missing = |message: &str| ("disabled", Some(message.to_owned()));
    assert_eq!(
        endings(&machine, &[1, 2]).await,
        [
            missing("acli not installed"),
            missing("not attempted: acli not installed")
        ]
    );
    let not_there = failure(SearchOutcome::Unavailable, "acli not installed");
    assert_eq!(find(&machine).await, Err(not_there.clone()));
    let unknown = Some(ChangesUnknown::Failed(not_there));
    assert_eq!(changes(&machine, &keys([1])).await, (Vec::new(), unknown));
    assert_eq!(machine.text("asked"), "");
}

#[tokio::test]
async fn a_look_that_fails_in_the_process_itself_is_told_as_that() {
    for (way, message) in [
        (Way::Endless, "acli output exceeded the size ceiling"),
        (Way::Killed, "acli output could not be read"),
    ] {
        let machine = having([1, 2]);
        machine.fails("KEY-1", way);
        let expected = [("invalid", Some(message.to_owned())), ("observed", None)];
        assert_eq!(endings(&machine, &[1, 2]).await, expected, "{way:?}");
    }
}

#[tokio::test]
async fn the_site_is_asked_for_once_and_only_when_an_address_needs_it() {
    let machine = having([5]);
    has(
        &machine,
        4,
        &json!({ "self": format!("https://{SITE}/rest/api/3/issue/4") }),
    );
    let addresses = |looks: Vec<IssueLook>| -> Vec<Option<String>> {
        let address = |look: IssueLook| look.found.unwrap().address;
        looks.into_iter().map(address).collect()
    };
    let page = |number: u64| Some(format!("https://{SITE}/browse/KEY-{number}"));
    assert_eq!(addresses(looks(&machine, [4, 5]).await), [page(4), None]);
    assert_eq!(sorted_calls(&machine), ["KEY-4", "KEY-5"]);
    for number in 1..=3 {
        has(&machine, number, &json!({ "self": SERVICE }));
    }
    machine.answers("status", 0, &format!("Signed in\n  Site: {SITE}\n"));
    assert_eq!(
        addresses(looks(&machine, 1..=5).await),
        [page(1), page(2), page(3), page(4), None]
    );
    let asked = machine.text("asked");
    let of_the_site: Vec<&str> = asked.lines().filter(|call| call.starts_with("status")).collect();
    assert_eq!(of_the_site, ["status\tjira\tauth\tstatus"]);

    // An address that nobody can tell is no reason to know nothing of the issue.
    machine.answers("status", 1, &format!("Site: {SITE}"));
    assert_eq!(addresses(looks(&machine, [1]).await), [None]);
    for way in [Way::Endless, Way::Killed, Way::Silent] {
        machine.answers("status", 0, &format!("Site: {SITE}"));
        machine.fails("status", way);
        let looks = machine.without_waiting(way.silent(), looks(&machine, [1])).await;
        assert_eq!(addresses(looks), [None], "{way:?}");
    }
}

#[tokio::test]
async fn a_look_that_is_stopped_ends_the_program_and_tells_nothing() {
    let machine = having([1]);
    machine.fails("KEY-1", Way::Silent);
    let stop = CancellationToken::new();
    let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
    let environment = machine.environment();
    let asked = keys([1]);
    let stopping = async {
        clients::silence(machine.directory.path(), 1).await;
        stop.cancel();
        Instant::now()
    };
    let (looks, stopped) = tokio::join!(look_at(&asked, &environment, "desk", &clock, &stop), stopping);
    assert_eq!(looks, None);
    assert!(stopped.elapsed() < Duration::from_secs(8));
    assert!(!PathBuf::from("/proc").join(machine.text("stays").trim()).exists());
    assert_eq!(assigned(&environment, &stop).await, None);
    let now = Moment::from_ms(1_800_000_000_000).unwrap();
    assert_eq!(changed_since(now, now, &asked, &environment, &stop).await, None);
    assert_eq!(machine.calls(), ["KEY-1"]);
}

#[tokio::test]
async fn the_issues_of_a_login_are_found_and_more_than_fifty_are_not() {
    let machine = installed();
    machine.answers("assigned", 0, &rows([3, 1, 3]).to_string());
    let found = Found {
        keys: keys([3, 1]),
        is_truncated: false,
    };
    assert_eq!(find(&machine).await, Ok(found));
    let question = "assignee = currentUser() AND statusCategory != Done";
    assert_eq!(
        machine.text("asked"),
        format!("assigned\tjira\tworkitem\tsearch\t--jql\t{question}\t--json\t--limit\t50\n")
    );
    let variables = machine.text("variables-assigned");
    assert!(
        variables.contains("CI=1\n") && variables.contains("PAGER=cat\n"),
        "{variables}"
    );
    for (answer, count, is_truncated) in [
        (rows(1..=49), 49, false),
        (rows(1..=50), 50, true),
        (rows(1..=51), 50, true),
        (json!({ "issues": rows([1]), "total": 1 }), 1, false),
        (json!({ "issues": rows([1]), "total": 2 }), 1, true),
    ] {
        machine.answers("assigned", 0, &answer.to_string());
        let found = find(&machine).await.unwrap();
        assert_eq!((found.keys.len(), found.is_truncated), (count, is_truncated));
    }
}

#[tokio::test]
async fn a_search_that_finds_nothing_out_says_why() {
    use SearchOutcome::{Invalid, Network, NotFound, Timeout, Unauthenticated};
    for (code, text, outcome, message) in [
        (1, "", Network, "acli discovery network (exit 1)"),
        (4, "sorry", Network, "acli discovery network (exit 4)"),
        (1, r#"{"status":500}"#, Network, "acli discovery network (exit 1)"),
        (
            1,
            r#"{"status":401}"#,
            Unauthenticated,
            "acli discovery unauthenticated (exit 1)",
        ),
        (
            2,
            r#"{"status":403}"#,
            Unauthenticated,
            "acli discovery unauthenticated (exit 2)",
        ),
        (1, r#"{"status":404}"#, NotFound, "acli discovery not-found (exit 1)"),
        (
            1,
            r#"{"status":500.5,"code":404}"#,
            Network,
            "acli discovery network (exit 1)",
        ),
        (0, "", Invalid, "acli returned an unexpected issue search shape"),
        (
            0,
            r#"[{"key":"KEY-1"},{}]"#,
            Invalid,
            "acli returned an unexpected issue search shape",
        ),
    ] {
        let machine = installed();
        machine.answers("assigned", code, text);
        assert_eq!(find(&machine).await, Err(failure(outcome, message)), "{text}");
    }
    for (way, outcome, message) in [
        (Way::Silent, Timeout, "acli discovery timed-out"),
        (Way::Endless, Invalid, "acli discovery output-limit"),
        (Way::Killed, Invalid, "acli discovery failed"),
    ] {
        let machine = installed();
        machine.answers("assigned", 0, "[]");
        machine.fails("assigned", way);
        let found = machine.without_waiting(way.silent(), find(&machine)).await;
        assert_eq!(found, Err(failure(outcome, message)), "{way:?}");
    }
}

#[tokio::test]
async fn forty_are_asked_about_at_once_until_one_answer_is_not_whole() {
    let asked = keys(1..=81);
    let machine = installed();
    for (first, changed) in [(1, vec![40, 2]), (41, vec![]), (81, vec![81])] {
        machine.answers(&format!("changed-KEY-{first}"), 0, &rows(changed).to_string());
    }
    assert_eq!(changes(&machine, &asked).await, (keys([40, 2, 81]), None));
    let named = |numbers: std::ops::RangeInclusive<u64>| {
        let named: Vec<String> = numbers.map(|number| format!("KEY-{number}")).collect();
        named.join(",")
    };
    let question = |first: u64, last: u64| {
        let named = named(first..=last);
        format!(
            "changed-KEY-{first}\tjira\tworkitem\tsearch\t--jql\tkey IN ({named}) AND updated >= \"-7m\" \
             ORDER BY updated ASC\t--json\t--limit\t50"
        )
    };
    let expected = [question(1, 40), question(41, 80), question(81, 81)];
    assert_eq!(machine.text("asked").lines().collect::<Vec<_>>(), expected);

    for (code, answer, unknown) in [
        (
            1,
            json!({ "status": 401 }),
            ChangesUnknown::Failed(failure(
                SearchOutcome::Unauthenticated,
                "acli discovery unauthenticated (exit 1)",
            )),
        ),
        (
            0,
            json!({ "issues": rows([41]), "total": 2 }),
            ChangesUnknown::Truncated,
        ),
        // One that nobody asked about says more than that there are others.
        (
            0,
            json!({ "issues": rows([41, 1]), "total": 3 }),
            ChangesUnknown::Failed(failure(
                SearchOutcome::Invalid,
                "Jira change search scope or response is invalid",
            )),
        ),
    ] {
        let machine = installed();
        machine.answers("changed-KEY-1", 0, &rows([3]).to_string());
        machine.answers("changed-KEY-41", code, &answer.to_string());
        assert_eq!(changes(&machine, &asked).await, (keys([3]), Some(unknown)));
        assert_eq!(machine.calls(), ["changed-KEY-1", "changed-KEY-41"]);
    }
    let machine = installed();
    assert_eq!(changes(&machine, &[]).await, (Vec::new(), None));
    assert_eq!(machine.text("asked"), "");
}
