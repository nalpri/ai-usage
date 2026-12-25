//! How `gh` is asked about pull requests, with a program in its place that says how it was asked: `clients/gh`. What it
//! answers is read in `../src/pull_requests/answers.rs`.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ai_usage_domain::pull_request::{GITHUB, PullRequestLink, PullRequestLook, Role};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::pull_requests::{Found, SearchOutcome, look_at, search};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

/// The token that it gives, which is one of no account.
const TOKEN: &str = "a-word-that-opens-nothing";

/// So much of an answer is read, and not a byte more.
const READ: usize = 1024 * 1024;

/// How a call fails in the process itself.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Way {
    Silent,
    Endless,
    Killed,
}

struct Machine {
    directory: TempDir,
    /// What a run is given beside the variables of every process.
    more: Vec<(&'static str, String)>,
}

impl Machine {
    /// One where a login is signed in.
    fn new() -> Self {
        let machine = Self::signed_out();
        machine.answers("token", 0, &format!("{TOKEN}\n"));
        machine
    }

    fn signed_out() -> Self {
        let machine = Self {
            directory: TempDir::new().unwrap(),
            more: Vec::new(),
        };
        let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/clients/gh");
        symlink(program, machine.path("gh")).unwrap();
        let tools = std::env::var("PATH").unwrap();
        fs::write(machine.path("tools"), format!("PATH='{tools}'\n")).unwrap();
        machine
    }

    fn path(&self, name: &str) -> PathBuf {
        self.directory.path().join(name)
    }

    fn answers(&self, name: &str, code: i32, text: &str) {
        fs::write(self.path(name), text).unwrap();
        fs::write(self.path(&format!("{name}.code")), code.to_string()).unwrap();
    }

    /// This call has no end of its own that anybody could read.
    fn fails(&self, name: &str, way: Way) {
        match way {
            Way::Silent => fs::write(self.path(&format!("{name}.stays")), "").unwrap(),
            Way::Endless => self.answers(name, 0, &" ".repeat(READ + 1)),
            Way::Killed => fs::write(self.path(&format!("{name}.dies")), "").unwrap(),
        }
    }

    /// Does this without waiting for a silent program: once it does nothing any more, the clock leaps to the next deadline.
    async fn without_waiting<Told>(&self, way: Way, run: impl Future<Output = Told>) -> Told {
        if way != Way::Silent {
            return run.await;
        }
        let started = tokio::time::Instant::now();
        let (told, ()) = tokio::join!(run, async {
            while self.text("stays").is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            tokio::time::pause();
        });
        tokio::time::resume();
        let seconds = started.elapsed().as_secs();
        assert!((10..12).contains(&seconds), "{seconds}");
        told
    }

    /// A pull request that is open, with nothing to tell of it.
    fn has(&self, number: u64) {
        let view = json!({
            "baseRefName": "main", "headRefName": "feat/plot", "isDraft": false, "state": "OPEN", "title": "Add a plot",
            "updatedAt": "2026-07-15T08:30:00Z", "url": format!("https://github.com/example/garden/pull/{number}"),
        });
        self.answers(&format!("view-{number}"), 0, &view.to_string());
        let none = json!({ "nodes": [], "totalCount": 0 });
        let node = json!({ "reviews": none, "reviewThreads": none, "timelineItems": none });
        let detail = json!({ "data": { "repository": { "pullRequest": node } } });
        self.answers(&format!("detail-{number}"), 0, &detail.to_string());
    }

    /// It finds no program of the machine that runs the tests, which may have a `gh` of its own.
    fn environment(&self) -> Environment {
        let own = [
            ("PATH", self.directory.path().display().to_string()),
            ("HOME", "/nowhere".to_owned()),
            ("GH_TOKEN", "of-another-program".to_owned()),
            ("GITHUB_TOKEN", "of-another-program".to_owned()),
            ("SSH_AUTH_SOCK", "/secret".to_owned()),
        ];
        own.into_iter().chain(self.more.clone()).collect()
    }

    async fn look_at(&self, links: &[(PullRequestLink, Option<Role>)], login: Option<&str>) -> Vec<PullRequestLook> {
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let stop = CancellationToken::new();
        let looks = look_at(links, login, &self.environment(), "desk", &clock, &stop).await;
        looks.unwrap()
    }

    /// The outcome and the message of a look at each of these numbers.
    async fn endings(&self, numbers: &[u64]) -> Vec<(&'static str, Option<String>)> {
        let links: Vec<_> = numbers.iter().map(|number| (link(*number), None)).collect();
        let looks = self.look_at(&links, None).await;
        looks.into_iter().map(|look| (look.outcome(), look.message)).collect()
    }

    async fn search(&self, login: Option<&str>, owners: &[String]) -> Found {
        let found = search(login, owners, &self.environment(), &CancellationToken::new()).await;
        found.unwrap()
    }

    fn text(&self, name: &str) -> String {
        fs::read_to_string(self.path(name)).unwrap_or_default()
    }

    /// The names of the calls.
    fn calls(&self) -> Vec<String> {
        let asked = self.text("asked");
        asked
            .lines()
            .map(|call| call.split('\t').next().unwrap().to_owned())
            .collect()
    }
}

fn link(number: u64) -> PullRequestLink {
    PullRequestLink::new("github.com", "example/garden", number).unwrap()
}

fn found_row(repository: &str, number: u64) -> Value {
    json!({
        "isDraft": false, "number": number, "repository": { "nameWithOwner": repository }, "title": "Add a plot",
        "updatedAt": "2026-07-15T08:30:00Z", "url": format!("https://github.com/{repository}/pull/{number}"),
    })
}

/// The searches, by what they are for.
const AUTHOR: &str = "search---author=@me";
const REVIEWER: &str = "search-user-review-requested:@me";
const TEAM: &str = "search---review-requested=@me";

#[tokio::test]
async fn one_token_answers_for_a_login_and_only_gh_sees_it() {
    let mut machine = Machine::new();
    machine
        .more
        .push(("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nowhere/bus".to_owned()));
    machine.has(7);
    machine.has(8);
    let links = [(link(7), Some(Role::Author)), (link(8), None)];
    let looks = machine.look_at(&links, Some("planter")).await;
    let told: Vec<_> = looks
        .iter()
        .map(|look| {
            (
                look.link.number,
                look.role,
                look.login.as_deref(),
                look.outcome(),
                look.message.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        told,
        [
            (7, Some(Role::Author), Some("planter"), "observed", None),
            (8, None, Some("planter"), "observed", None),
        ]
    );
    let asked = machine.text("asked");
    let calls: Vec<&str> = asked.lines().collect();
    assert_eq!(machine.calls(), ["token", "view-7", "detail-7", "view-8", "detail-8"]);
    assert_eq!(calls[0], "token\tauth\ttoken\t--user\tplanter\t--hostname\tgithub.com");
    let fields = "state,isDraft,reviewDecision,createdAt,closedAt,mergedAt,mergeable,mergeStateStatus,updatedAt,title,url,\
                  headRefName,baseRefName,isCrossRepository,statusCheckRollup";
    assert_eq!(
        calls[1],
        format!("view-7\tpr\tview\t7\t--repo\texample/garden\t--json\t{fields}")
    );
    assert!(
        calls[2]
            .starts_with("detail-7\tapi\tgraphql\t-f\tquery=query($owner: String!, $name: String!, $number: Int!) { ")
    );
    assert!(calls[2].ends_with(" } } } } } } }\t-f\towner=example\t-f\tname=garden\t-F\tnumber=7"));
    assert!(!asked.contains(TOKEN));
    assert!(!format!("{looks:?}").contains(TOKEN));

    let variables = machine.text("variables");
    let calls: Vec<&str> = variables.split("of ").skip(1).collect();
    assert_eq!(calls.len(), 5);
    for (index, call) in calls.iter().enumerate() {
        let has = |variable: &str| call.lines().any(|line| line == variable);
        for variable in [
            "CLICOLOR=0",
            "DBUS_SESSION_BUS_ADDRESS=unix:path=/nowhere/bus",
            "GH_NO_UPDATE_NOTIFIER=1",
            "GH_PAGER=cat",
            "GH_PROMPT_DISABLED=1",
            "HOME=/nowhere",
            "NO_COLOR=1",
        ] {
            assert!(has(variable), "{variable} in {call}");
        }
        assert_eq!(has(&format!("GH_TOKEN={TOKEN}")), index > 0, "{call}");
        assert!(!call.contains("another-program") && !call.contains("/secret"), "{call}");
    }
}

#[tokio::test]
async fn the_active_login_is_asked_for_by_no_name_and_an_empty_address_is_none() {
    let mut machine = Machine::new();
    machine.more.push(("DBUS_SESSION_BUS_ADDRESS", String::new()));
    machine.has(7);
    assert_eq!(machine.endings(&[7]).await, [("observed", None)]);
    let asked = machine.text("asked");
    assert_eq!(asked.lines().next(), Some("token\tauth\ttoken\t--hostname\tgithub.com"));
    assert!(!machine.text("variables").contains("DBUS_SESSION_BUS_ADDRESS"));
}

#[tokio::test]
async fn another_host_comes_first_and_needs_no_program() {
    let machine = Machine::new();
    machine.has(7);
    let other = PullRequestLink::new("git.example.com", "example/garden", 3).unwrap();
    let not_supported = Some("host not supported in this version".to_owned());
    let looks = machine.look_at(&[(other.clone(), None)], None).await;
    assert_eq!((looks[0].outcome(), &looks[0].message), ("disabled", &not_supported));
    assert_eq!(machine.text("asked"), "");
    let looks = machine.look_at(&[(link(7), None), (other.clone(), None)], None).await;
    assert_eq!((looks[0].outcome(), &looks[0].link), ("disabled", &other));
    assert_eq!((looks[1].outcome(), &looks[1].link), ("observed", &link(7)));
}

#[tokio::test]
async fn each_one_is_looked_at_once_and_no_more_than_forty() {
    let machine = Machine::new();
    machine.has(7);
    let other = |number| PullRequestLink::new("git.example.com", "example/garden", number).unwrap();
    let mut links: Vec<_> = (1..=39).map(|number| (other(number), None)).collect();
    // One that can name no pull request takes no place, and neither does one that was named before.
    let unnamed = (PullRequestLink::listed(GITHUB, "garden", 1), None);
    links.insert(0, unnamed.clone());
    let again = PullRequestLink::new("git.example.com", "Example/Garden", 1).unwrap();
    links.extend([(again.clone(), Some(Role::Reviewer)), (again, Some(Role::Author))]);
    links.push((link(7), None));
    let looks = machine.look_at(&links, None).await;
    let first = (&looks[0].link, looks[0].role);
    assert_eq!(first, (&other(1), Some(Role::Reviewer)));
    assert_eq!((looks.len(), &looks[39].link), (40, &link(7)));
    links.push((link(8), None));
    assert_eq!(machine.look_at(&links, None).await, looks);
    assert_eq!(machine.calls(), ["token", "view-7", "detail-7"].repeat(2));
    let machine = Machine::new();
    assert_eq!(machine.look_at(&[unnamed], None).await, []);
    links.insert(0, (other(40), None));
    let looks = machine.look_at(&links, None).await;
    assert!(looks.len() == 40 && looks.iter().all(|look| look.outcome() == "disabled"));
    assert_eq!(machine.text("asked"), "");
}

#[tokio::test]
async fn what_is_wrong_with_one_pull_request_stops_no_other() {
    for (view, rest, outcome, message) in [
        (
            (0, "{}"),
            None,
            "invalid",
            "gh returned an unexpected pull request shape",
        ),
        ((2, "sorry"), None, "invalid", "gh exited 2 with unexpected output"),
        (
            (1, ""),
            Some((1, "no")),
            "invalid",
            "gh follow-up REST read returned an unreadable body",
        ),
        (
            (1, " \n"),
            Some((0, "{}")),
            "invalid",
            "gh pr view failed although the REST read of the same pull request succeeded",
        ),
        (
            (1, ""),
            Some((1, r#"{"status":"404"}"#)),
            "not-found",
            "GitHub returned HTTP 404 (not found or not visible to this account)",
        ),
        (
            (1, ""),
            Some((1, r#"{"status":"403"}"#)),
            "network",
            "GitHub returned HTTP 403 (forbidden or rate limited)",
        ),
        (
            (1, ""),
            Some((1, r#"{"status":"502"}"#)),
            "network",
            "GitHub returned HTTP 502",
        ),
        (
            (1, ""),
            Some((1, r#"{"status":502}"#)),
            "network",
            "GitHub returned an error without an HTTP status",
        ),
    ] {
        let machine = Machine::new();
        machine.has(8);
        machine.answers("view-7", view.0, view.1);
        if let Some((code, text)) = rest {
            machine.answers("rest-7", code, text);
        }
        let expected = [(outcome, Some(message.to_owned())), ("observed", None)];
        assert_eq!(machine.endings(&[7, 8]).await, expected);
        let asked: &[&str] = if rest.is_some() {
            &["view-7", "rest-7"]
        } else {
            &["view-7"]
        };
        assert_eq!(machine.calls(), [&["token"], asked, &["view-8", "detail-8"]].concat());
    }
}

#[tokio::test]
async fn what_the_next_ones_would_meet_too_ends_the_questions() {
    for (view, rest, outcome, message) in [
        (
            4,
            None,
            "unauthenticated",
            "gh reported that authentication is required (exit 4)",
        ),
        (
            1,
            Some(""),
            "network",
            "gh exited 1 without output (network failure or not found)",
        ),
        (
            1,
            Some(" \n"),
            "network",
            "gh exited 1 without output (network failure or not found)",
        ),
        (
            1,
            Some(r#"{"status":"401"}"#),
            "unauthenticated",
            "GitHub rejected the credentials (HTTP 401)",
        ),
        (
            1,
            Some("\u{a0}{\"status\":\"401\"}"),
            "unauthenticated",
            "GitHub rejected the credentials (HTTP 401)",
        ),
    ] {
        let machine = Machine::new();
        machine.answers("view-7", view, "");
        machine.answers("rest-7", 1, rest.unwrap_or_default());
        let skipped = (outcome, Some(format!("not attempted: {message}")));
        let expected = [(outcome, Some(message.to_owned())), skipped.clone(), skipped];
        assert_eq!(machine.endings(&[7, 8, 9]).await, expected);
        let asked: &[&str] = if rest.is_some() {
            &["token", "view-7", "rest-7"]
        } else {
            &["token", "view-7"]
        };
        assert_eq!(machine.calls(), asked);
    }
}

#[tokio::test]
async fn nobody_is_asked_without_a_token_or_without_the_program() {
    for (code, text) in [(1, ""), (0, ""), (0, " \n"), (1, TOKEN)] {
        let machine = Machine::signed_out();
        machine.answers("token", code, text);
        let message = |login| format!("not attempted: gh has no stored token for {login} on github.com");
        assert_eq!(
            machine.endings(&[7]).await,
            [("unauthenticated", Some(message("the active account")))]
        );
        let looks = machine.look_at(&[(link(7), None)], Some("planter")).await;
        assert_eq!(looks[0].message, Some(message("planter")));
        assert_eq!(machine.calls(), ["token", "token"]);
        let found = machine.search(None, &[]).await;
        let failure = found.failure.unwrap();
        assert_eq!(
            (failure.outcome, &*failure.message),
            (SearchOutcome::Unauthenticated, "gh has no stored account token")
        );
    }
    let machine = Machine::signed_out();
    fs::rename(machine.path("gh"), machine.path("another")).unwrap();
    let missing = Some("not attempted: gh is not installed".to_owned());
    assert_eq!(machine.endings(&[7]).await, [("disabled", missing)]);
    let failure = machine.search(None, &[]).await.failure.unwrap();
    assert_eq!(
        (failure.outcome, &*failure.message),
        (SearchOutcome::Unavailable, "gh discovery unavailable")
    );
}

#[tokio::test]
async fn details_beside_a_failure_are_none() {
    let machine = Machine::new();
    machine.has(7);
    machine.answers("detail-7", 1, &machine.text("detail-7"));
    let message = "Review threads unavailable: gh exited 1; Status history unavailable: gh exited 1";
    assert_eq!(machine.endings(&[7]).await, [("observed", Some(message.to_owned()))]);
}

#[tokio::test]
async fn a_call_that_fails_in_the_process_itself_is_told_as_that() {
    use Way::{Endless, Killed, Silent};
    let no_token = "not attempted: gh has no stored token for the active account on github.com";
    for (call, way, outcome, message, is_for_all) in [
        ("view-7", Silent, "timeout", "gh timed out", true),
        (
            "view-7",
            Endless,
            "invalid",
            "gh output exceeded the size ceiling",
            false,
        ),
        ("view-7", Killed, "invalid", "gh output could not be read", false),
        (
            "rest-7",
            Silent,
            "timeout",
            "gh timed out during the follow-up REST read",
            true,
        ),
        (
            "rest-7",
            Endless,
            "invalid",
            "gh follow-up REST read output-limit",
            false,
        ),
        ("rest-7", Killed, "invalid", "gh follow-up REST read failed", false),
        (
            "token",
            Silent,
            "timeout",
            "not attempted: gh timed out while reading the account token",
            true,
        ),
        ("token", Endless, "unauthenticated", no_token, true),
        ("token", Killed, "unauthenticated", no_token, true),
    ] {
        let machine = Machine::new();
        machine.has(8);
        if call == "rest-7" {
            machine.answers("view-7", 1, "");
        }
        machine.fails(call, way);
        let endings = machine.without_waiting(way, machine.endings(&[7, 8])).await;
        let next = match (is_for_all, message.strip_prefix("not attempted: ")) {
            (true, None) => (outcome, Some(format!("not attempted: {message}"))),
            (true, Some(_)) => (outcome, Some(message.to_owned())),
            (false, _) => ("observed", None),
        };
        assert_eq!(endings, [(outcome, Some(message.to_owned())), next], "{call} {way:?}");
    }
    for (way, trouble) in [(Silent, "timeout"), (Endless, "output-limit"), (Killed, "failed")] {
        let machine = Machine::new();
        machine.has(7);
        machine.fails("detail-7", way);
        let endings = machine.without_waiting(way, machine.endings(&[7])).await;
        let message = format!("Review threads unavailable: gh {trouble}; Status history unavailable: gh {trouble}");
        assert_eq!(endings, [("observed", Some(message))], "{way:?}");
    }
}

#[tokio::test]
async fn a_look_that_is_stopped_ends_the_program_and_tells_nothing() {
    let machine = Machine::new();
    fs::write(machine.path("view-7.stays"), "").unwrap();
    let stop = CancellationToken::new();
    let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
    let environment = machine.environment();
    let links = [(link(7), None), (link(8), None)];
    let started = Instant::now();
    let stopping = async {
        while machine.text("stays").is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        stop.cancel();
    };
    let (looks, ()) = tokio::join!(look_at(&links, None, &environment, "desk", &clock, &stop), stopping);
    assert_eq!(looks, None);
    assert!(started.elapsed() < Duration::from_secs(8));
    assert!(!PathBuf::from("/proc").join(machine.text("stays").trim()).exists());
    assert_eq!(search(None, &[], &environment, &stop).await, None);
    assert_eq!(machine.calls(), ["token", "view-7"]);
}

#[tokio::test]
async fn three_searches_say_what_a_login_has_to_do_with_a_pull_request() {
    let machine = Machine::new();
    let rows = |rows: &[(&str, u64)]| {
        let rows = rows.iter().map(|(repository, number)| found_row(repository, *number));
        rows.collect::<Value>().to_string()
    };
    machine.answers(AUTHOR, 0, &rows(&[("example/garden", 1), ("Elsewhere/shed", 2)]));
    let others = [("Example/Garden", 1), ("Orchard/wall", 1), ("example/garden", 3)];
    machine.answers(REVIEWER, 0, &rows(&others));
    machine.answers(TEAM, 0, &rows(&[("example/garden", 3), ("example/garden", 4)]));
    let owners = ["Example".to_owned(), "orchard".to_owned()];
    let found = machine.search(Some("planter"), &owners).await;
    // The number alone says nothing.
    let of_another = PullRequestLink::new("github.com", "Orchard/wall", 1).unwrap();
    let expected = [
        (link(1), Role::Author),
        (of_another, Role::Reviewer),
        (link(3), Role::Reviewer),
        (link(4), Role::TeamReviewer),
    ];
    assert_eq!(
        found,
        Found {
            links: expected.to_vec(),
            ..Found::default()
        }
    );
    let asked = machine.text("asked");
    let calls: Vec<&str> = asked.lines().collect();
    let search = |query: &str| {
        format!(
            "search-{query}\tsearch\tprs\t{query}\t--state=open\t--json\tnumber,repository,title,url,updatedAt,isDraft\
             \t--limit\t50\t--owner\tExample\t--owner\torchard"
        )
    };
    let searches = ["--author=@me", "user-review-requested:@me", "--review-requested=@me"].map(search);
    assert_eq!(calls[0], "token\tauth\ttoken\t--user\tplanter\t--hostname\tgithub.com");
    assert_eq!(calls[1..], searches);
    let variables = machine.text("variables");
    assert_eq!(variables.matches("GH_HOST=github.com\n").count(), 4);
    assert_eq!(variables.matches(&format!("GH_TOKEN={TOKEN}\n")).count(), 3);
    assert!(!asked.contains(TOKEN));

    // Without an owner all of them count.
    let all = machine.search(None, &[]).await;
    assert_eq!(all.links.len(), 5);
    assert!(!machine.text("asked").lines().last().unwrap().contains("--owner"));
}

#[tokio::test]
async fn as_many_as_a_search_can_give_may_not_be_all() {
    let machine = Machine::new();
    let rows = |count: u64| {
        (1..=count)
            .map(|number| found_row("example/garden", number))
            .collect::<Value>()
            .to_string()
    };
    machine.answers(AUTHOR, 0, &rows(49));
    machine.answers(REVIEWER, 0, "[]");
    machine.answers(TEAM, 0, "[]");
    let found = machine.search(None, &[]).await;
    assert_eq!((found.links.len(), found.is_truncated), (49, false));
    machine.answers(TEAM, 0, &rows(51));
    let found = machine.search(None, &[]).await;
    assert_eq!((found.links.len(), found.is_truncated), (50, true));
    // Those that no search was meant to find count for that too.
    let found = machine.search(None, &["orchard".to_owned()]).await;
    assert_eq!((found.links.len(), found.is_truncated), (0, true));
}

#[tokio::test]
async fn what_was_found_before_a_search_failed_counts() {
    use SearchOutcome::{Invalid, Network, NotFound, Unauthenticated};
    // No account has such a name.
    let of_nobody = Value::from(vec![found_row("gar_den/plot", 7)]).to_string();
    for (code, text, outcome, message) in [
        (4, "", Unauthenticated, "gh discovery unauthenticated (exit 4)"),
        (1, "", Network, "gh discovery network (exit 1)"),
        (
            1,
            r#"{"status":"401"}"#,
            Unauthenticated,
            "gh discovery unauthenticated (exit 1)",
        ),
        (
            1,
            r#"{"error":{"code":404}}"#,
            NotFound,
            "gh discovery not-found (exit 1)",
        ),
        (
            4,
            r#"{"status":404}"#,
            Unauthenticated,
            "gh discovery unauthenticated (exit 4)",
        ),
        (0, "{}", Invalid, "gh returned an unexpected pull request search shape"),
        (
            0,
            &of_nobody,
            Invalid,
            "gh returned an unexpected pull request search shape",
        ),
    ] {
        let machine = Machine::new();
        machine.answers(
            AUTHOR,
            0,
            &Value::from(vec![found_row("example/garden", 7)]).to_string(),
        );
        machine.answers(REVIEWER, code, text);
        let found = machine.search(None, &[]).await;
        assert_eq!(found.links, [(link(7), Role::Author)]);
        let failure = found.failure.unwrap();
        assert_eq!((failure.outcome, &*failure.message), (outcome, message));
        assert_eq!(machine.calls(), ["token", AUTHOR, REVIEWER]);
    }
}

#[tokio::test]
async fn a_search_that_fails_in_the_process_itself_is_told_as_that() {
    use SearchOutcome::{Invalid, Timeout};
    for (way, outcome, message) in [
        (Way::Silent, Timeout, "gh discovery timed-out"),
        (Way::Endless, Invalid, "gh discovery output-limit"),
        (Way::Killed, Invalid, "gh discovery failed"),
    ] {
        for (call, count) in [(REVIEWER, 1), ("token", 0)] {
            let machine = Machine::new();
            let row = found_row("example/garden", 7);
            machine.answers(AUTHOR, 0, &Value::from(vec![row]).to_string());
            machine.fails(call, way);
            let found = machine.without_waiting(way, machine.search(None, &[])).await;
            assert_eq!(found.links.len(), count);
            let failure = found.failure.unwrap();
            assert_eq!(
                (failure.outcome, &*failure.message),
                (outcome, message),
                "{call} {way:?}"
            );
        }
    }
}
