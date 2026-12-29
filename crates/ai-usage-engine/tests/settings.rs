//! What commands change in the settings of the operator: the project aliases, the project groups and the names of
//! Campaigns. Whatever becomes of the engine or of its report, the file is one that somebody asked for.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

mod projects;
mod story;
mod support;

use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::slice::from_ref;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use ai_usage_config::files::ConfigFiles;
use ai_usage_config::update::Section;
use ai_usage_platform::clock::Clock;
use projects::{
    FAILED, SETTINGS, STALE, aliased, ask, at, group, is_collected, labelled, projects, replaced, revision, saved,
    settings, works_in, written,
};
use rusqlite::Connection;
use rustix::process::Signal;
use serde_json::{Value, json};
use support::Machine;
use tokio::sync::oneshot;

const BEANS: &str = "/work/beans";
const PEAS: &str = "/work/peas";

/// A machine whose Codex answers nothing, with a Session of each project and these settings.
fn garden(settings: &str) -> Machine {
    let machine = Machine::new("exit 3");
    works_in(&machine, &[BEANS, PEAS]);
    fs::write(machine.path(SETTINGS), settings).unwrap();
    machine
}

fn store(machine: &Machine) -> Connection {
    Connection::open(machine.path(machine.database)).unwrap()
}

/// How each command ended, for the log of events.
fn told(machine: &Machine) -> Vec<Value> {
    let mut events = story::events(machine);
    events.retain(|event| event["boundary"] == "engine.command");
    let of = |event: &Value| json!([event["annotations"]["command"], event["outcome"], event["error"]]);
    events.iter().map(of).collect()
}

/// Somebody wrote the file by hand, or a later version did: it has an order of its own, and more than this version knows.
#[tokio::test]
async fn each_command_changes_its_own_part_of_the_settings() {
    let by_hand = r#"{"later":{"b":1e3,"a":[]},"projectGroups":[],"campaignLabelOverrides":[{"label":"Old","campaignKey":"one"}],"cursor":{"user":"gardener","later":true},"last":null}"#;
    let machine = garden(by_hand);
    let engine = machine.serve().await;
    is_collected(&machine).await;
    assert_eq!(projects(&machine), ["beans — Machine one", "peas — Machine one"]);
    assert_eq!(settings(&machine), by_hand);
    let mut expected: Value = serde_json::from_str(by_hand).unwrap();
    expected["later"]["b"] = json!(1000);

    let mut read = revision(&machine).await;
    let mut publishes = async |command: Value, expected: &Value, names: &[&str]| {
        assert_eq!(ask(&machine, &command).await, Ok(()));
        assert_eq!(settings(&machine), written(expected));
        let next = revision(&machine).await;
        assert_ne!(next, read);
        assert_eq!(projects(&machine), names);
        read.clone_from(&next);
        next
    };
    let alias = aliased(BEANS, "Runners");
    expected["projectAliases"] = alias["projectAliases"].clone();
    publishes(alias, &expected, &["Runners", "peas — Machine one"]).await;
    let by_name = json!({ "project": "PEAS", "sourcePath": PEAS });
    let legumes = [group("Legumes", &[at(BEANS), by_name.clone()])];
    expected["projectGroups"] = json!(legumes);
    let read = publishes(replaced(&legumes), &expected, &["Legumes"]).await;
    let apart = [group("Peas", &[by_name]), group("Beans", &[at(BEANS)])];
    expected["projectGroups"] = json!(apart);
    let read = publishes(saved(&read, &apart), &expected, &["Peas", "Beans"]).await;

    let mut names = async |campaign_key, label, labels: Value| {
        assert_eq!(ask(&machine, &labelled(campaign_key, label)).await, Ok(()));
        if labels.is_null() {
            expected.as_object_mut().unwrap().shift_remove("campaignLabelOverrides");
        } else {
            expected["campaignLabelOverrides"] = labels;
        }
        assert_eq!(settings(&machine), written(&expected));
    };
    let named = |campaign_key, label| json!({ "campaignKey": campaign_key, "label": label });
    names(
        "two",
        Some("\u{feff} Second \n"),
        json!([named("one", "Old"), named("two", "Second")]),
    )
    .await;
    names(
        "one",
        Some("First"),
        json!([named("one", "First"), named("two", "Second")]),
    )
    .await;
    names("absent", None, json!([named("one", "First"), named("two", "Second")])).await;
    names("one", None, json!([named("two", "Second")])).await;
    names("two", None, Value::Null).await;
    names("two", None, Value::Null).await;
    assert_eq!(revision(&machine).await, read, "no report has the names of Campaigns");
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    let done = |command: &str| json!([command, "success", null]);
    let mut expected = vec![
        done("publish"),
        done("replace-project-aliases"),
        done("replace-project-groups"),
        done("replace-project-groups-by-reference"),
    ];
    expected.resize(10, done("set-campaign-label-override"));
    assert_eq!(told(&machine), expected);
}

#[tokio::test]
async fn a_first_command_makes_the_file() {
    let machine = garden("");
    fs::remove_file(machine.path(SETTINGS)).unwrap();
    let engine = machine.serve().await;
    assert_eq!(ask(&machine, &labelled("one", Some("One"))).await, Ok(()));
    let labels = json!([{ "campaignKey": "one", "label": "One" }]);
    assert_eq!(
        settings(&machine),
        written(&json!({ "campaignLabelOverrides": labels }))
    );
    let mode = fs::metadata(machine.path(SETTINGS)).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// A page shows what it read, and may be saved long after that. Whoever saves it means to replace what it shows.
#[tokio::test]
async fn a_page_replaces_no_groups_but_the_ones_that_it_read() {
    let machine = garden(r#"{"later":1}"#);
    let engine = machine.serve().await;
    is_collected(&machine).await;
    let (beans, peas) = ([group("Beans", &[at(BEANS)])], [group("Peas", &[at(PEAS)])]);
    let both = [&beans[..], &peas].concat();
    let refuses = async |what: &str, command: Value| {
        let before = settings(&machine);
        assert_eq!(ask(&machine, &command).await, Err(STALE.to_owned()), "{what}");
        assert_eq!(settings(&machine), before, "{what}");
    };
    let writes = |groups: &[Value]| fs::write(machine.path(SETTINGS), json!({ "projectGroups": groups }).to_string());

    let read = revision(&machine).await;
    ask(&machine, &saved(&read, &beans)).await.unwrap();
    refuses("another page saved first", saved(&read, &peas)).await;

    let read = revision(&machine).await;
    ask(&machine, &replaced(&both)).await.unwrap();
    refuses("a program replaced them", saved(&read, &peas)).await;

    // None of these is in a report.
    let read = revision(&machine).await;
    let mut renamed = both.clone();
    renamed[1]["name"] = json!("Sweet peas");
    let mut moved = both.clone();
    moved[1]["sources"][0]["sourcePath"] = json!("/work/elsewhere");
    let mut longer = both.clone();
    longer[0]["sources"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "sourcePath": "/work/more" }));
    for (what, groups) in [
        ("one has another name", &renamed[..]),
        ("one is of another place", &moved),
        ("one has another place too", &longer),
        ("they are in another order", &[&peas[..], &beans].concat()),
        ("one is gone", &beans),
        ("all are gone", &[]),
    ] {
        writes(groups).unwrap();
        refuses(what, saved(&read, &peas)).await;
    }
    writes(&both).unwrap();
    refuses("nobody knows the revision", saved("revision-1", &both)).await;
    let unknown = [group("Peas", &[at("/work/elsewhere")])];
    refuses("nobody knows the place", saved(&read, &[&beans[..], &unknown].concat())).await;

    ask(&machine, &aliased(PEAS, "Sugar snaps")).await.unwrap();
    assert_ne!(revision(&machine).await, read);
    let expire = "UPDATE served_report_revisions SET expires_at = published_at WHERE revision = ?";
    assert_eq!(store(&machine).execute(expire, [&read]).unwrap(), 1);
    refuses("the revision has expired", saved(&read, &peas)).await;

    let read = revision(&machine).await;
    assert_eq!(ask(&machine, &saved(&read, &peas)).await, Ok(()));
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    let refused = json!({ "tag": "UsageEngineCommandError", "code": "project-groups-stale" });
    let refused = json!(["replace-project-groups-by-reference", "failure", refused]);
    assert_eq!(told(&machine).iter().filter(|told| **told == refused).count(), 11);
}

/// A collection publishes while a page is open, and a later version knows more of a place.
#[tokio::test]
async fn a_page_is_saved_after_reports_that_left_the_groups_alone() {
    let by_name = json!({ "later": [1], "project": "PEAS", "sourcePath": PEAS });
    let mut exact = at(BEANS);
    exact["later"] = json!(1);
    let mut before = [group("Peas", from_ref(&by_name)), group("Beans", &[exact])];
    before[0]["later"] = json!(1);
    let machine = garden(&json!({ "projectGroups": before, "later": 1 }).to_string());
    let engine = machine.serve().await;
    is_collected(&machine).await;
    let read = revision(&machine).await;
    ask(&machine, &aliased(PEAS, "Sugar snaps")).await.unwrap();
    works_in(&machine, &[BEANS, PEAS, "/work/leeks"]);
    let run = json!({ "command": "run-source", "sourceId": "codex.sessions" });
    ask(&machine, &run).await.unwrap();
    assert_ne!(revision(&machine).await, read);

    let mut after = [group("Beans", &[at(BEANS)]), group("Peas", &[by_name])];
    assert_eq!(ask(&machine, &saved(&read, &after)).await, Ok(()));
    let of_the_file = |settings: &str| serde_json::from_str::<Value>(settings).unwrap()["projectGroups"].to_string();
    // A place that a report names too is written as it is there.
    assert_eq!(of_the_file(&settings(&machine)), json!(after).to_string());
    assert_eq!(projects(&machine), ["Beans", "Peas", "leeks — Machine one"]);

    // Two groups cannot have a place in common, and what the page asks for is no reason to read it again.
    let read = revision(&machine).await;
    after[0]["sources"].as_array_mut().unwrap().push(at(PEAS));
    let unchanged = settings(&machine);
    assert_eq!(ask(&machine, &saved(&read, &after)).await, Err(FAILED.to_owned()));
    assert_eq!(settings(&machine), unchanged);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    let failed = json!(["replace-project-groups-by-reference", "failure", { "tag": "Error" }]);
    assert_eq!(told(&machine).pop(), Some(failed));
}

#[tokio::test]
async fn of_two_pages_that_are_saved_together_one_is_refused() {
    let machine = garden("{}");
    let engine = machine.serve().await;
    is_collected(&machine).await;
    for round in 0..5 {
        let read = revision(&machine).await;
        let pages = [BEANS, PEAS].map(|place| [group(&format!("Round {round} of {place}"), &[at(place)])]);
        let [first, second] = pages.each_ref().map(|groups| saved(&read, groups));
        let (first, second) = tokio::join!(ask(&machine, &first), ask(&machine, &second));
        let winner = usize::from(first.is_err());
        let refused = if winner == 0 { second } else { first };
        assert_eq!(refused, Err(STALE.to_owned()));
        assert_eq!(settings(&machine), written(&json!({ "projectGroups": pages[winner] })));
    }
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// Most of them wait for each other. The one that pauses a source overtakes them, and writes while they do.
#[tokio::test]
async fn changes_that_are_asked_for_at_once_are_all_made() {
    let machine = garden(r#"{"later":1}"#);
    let engine = machine.serve().await;
    is_collected(&machine).await;
    let alias = aliased(BEANS, "Runners");
    let groups = [group("Peas", &[at(PEAS)])];
    let paused = json!({ "command": "set-source-enabled", "enabled": false, "sourceId": "claude.sessions" });
    let (replaced, named) = (replaced(&groups), labelled("one", Some("One")));
    let ended = tokio::join!(
        ask(&machine, &alias),
        ask(&machine, &paused),
        ask(&machine, &replaced),
        ask(&machine, &named),
    );
    assert_eq!(ended, (Ok(()), Ok(()), Ok(()), Ok(())));
    let expected = json!({
        "later": 1,
        "projectAliases": alias["projectAliases"],
        "projectGroups": groups,
        "campaignLabelOverrides": [{ "campaignKey": "one", "label": "One" }],
        "sourcePolicies": { "claude.sessions": { "enabled": false } },
    });
    // Nobody knows which one came first.
    assert_eq!(serde_json::from_str::<Value>(&settings(&machine)).unwrap(), expected);
    assert_eq!(projects(&machine), ["Peas", "Runners"]);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// The engine may know what a page asks for long before the settings are its own to write, and another program writes them
/// in between.
#[tokio::test]
async fn groups_are_compared_with_the_ones_that_they_would_replace() {
    let machine = garden("{}");
    let engine = machine.serve().await;
    is_collected(&machine).await;
    let page = saved(&revision(&machine).await, &[group("Beans", &[at(BEANS)])]);
    let groups = json!([group("Peas", &[at(PEAS)])]);
    let files = ConfigFiles::new(&machine.path("home"), &machine.path("installation"));
    let (is_writing, writes) = oneshot::channel();
    let (end, ended) = mpsc::channel();
    let others = groups.clone();
    let writing = tokio::task::spawn_blocking(move || {
        let clock = Clock::from_environment().unwrap();
        files.update_home(&clock, |home| {
            is_writing.send(()).unwrap();
            home.replace(Section::ProjectGroups, others);
            ended.recv()
        })
    });
    writes.await.unwrap();
    let ending = async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        end.send(()).unwrap();
    };
    let (asked, ()) = tokio::join!(ask(&machine, &page), ending);
    assert_eq!(asked, Err(STALE.to_owned()));
    writing.await.unwrap().unwrap();
    assert_eq!(settings(&machine), written(&json!({ "projectGroups": groups })));
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// What went wrong is no reason to read the page again.
#[tokio::test]
async fn whatever_else_fails_stays_a_failure_and_writes_nothing() {
    let machine = garden("{}");
    let engine = machine.serve().await;
    is_collected(&machine).await;
    let read = revision(&machine).await;
    let page = saved(&read, &[group("Beans", &[at(BEANS)])]);
    let every_command = [
        aliased(BEANS, "Runners"),
        replaced(&[group("Beans", &[at(BEANS)])]),
        page.clone(),
        labelled("one", Some("One")),
    ];
    for unusable in ["{", r#"{"projectGroups":[{"id":"one"}]}"#] {
        fs::write(machine.path(SETTINGS), unusable).unwrap();
        for command in &every_command {
            assert_eq!(ask(&machine, command).await, Err(FAILED.to_owned()), "{command}");
            assert_eq!(settings(&machine), unusable, "{command}");
        }
    }
    fs::write(machine.path(SETTINGS), "{}").unwrap();
    let damage = r#"UPDATE served_report_support SET support_json = replace(support_json, '"projectGroups":[', '"projectGroups":{')"#;
    store(&machine).execute(damage, []).unwrap();
    assert_eq!(ask(&machine, &page).await, Err(FAILED.to_owned()));
    assert_eq!(settings(&machine), "{}");
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    let told = told(&machine).split_off(1);
    let unwritten = json!({ "tag": "LocalHistoryError", "operation": "updateAiUsageConfig" });
    assert!(told[..8].iter().all(|told| told[2] == unwritten), "{told:?}");
    let damaged = json!({ "tag": "UsageStoreError", "code": "corrupt", "operation": "readServedReportRevision" });
    assert_eq!(
        told[8..],
        [json!(["replace-project-groups-by-reference", "failure", damaged])]
    );
}

#[tokio::test]
async fn what_was_written_stays_when_the_report_that_follows_fails() {
    const NO_REPORT: &str = "CREATE TRIGGER refusal BEFORE INSERT ON served_report_rows
                             BEGIN SELECT RAISE(ABORT, 'no report'); END";
    let machine = garden("{}");
    let engine = machine.serve().await;
    is_collected(&machine).await;
    let read = revision(&machine).await;
    store(&machine).execute_batch(NO_REPORT).unwrap();
    let (alias, beans) = (aliased(BEANS, "Runners"), [group("Beans", &[at(BEANS)])]);
    let peas = [group("Peas", &[at(PEAS)])];
    for (command, groups) in [
        (alias.clone(), None),
        (saved(&read, &beans), Some(&beans)),
        (replaced(&peas), Some(&peas)),
    ] {
        assert_eq!(ask(&machine, &command).await, Err(FAILED.to_owned()), "{command}");
        let mut expected = json!({ "projectAliases": alias["projectAliases"] });
        if let Some(groups) = groups {
            expected["projectGroups"] = json!(groups);
        }
        assert_eq!(settings(&machine), written(&expected), "{command}");
    }
    assert_eq!(revision(&machine).await, read);
    // The page still shows the report of before, and what it would replace is there no more.
    assert_eq!(ask(&machine, &saved(&read, &beans)).await, Err(STALE.to_owned()));
    assert_eq!(ask(&machine, &labelled("one", Some("One"))).await, Ok(()));

    store(&machine).execute_batch("DROP TRIGGER refusal").unwrap();
    ask(&machine, &json!({ "command": "publish" })).await.unwrap();
    assert_eq!(projects(&machine), ["Peas", "Runners"]);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// Whatever it was doing at that moment. The next engine finds the file whole, and writes it again.
#[tokio::test]
async fn an_engine_that_ends_while_it_writes_leaves_one_file_or_the_other() {
    const ENDS: u32 = 16;
    let machine = garden("{}");
    let of_pass = |pass: u32| [group("Beans", &[json!({ "project": format!("beans {pass}") })])];
    let text = |pass| written(&json!({ "projectGroups": of_pass(pass) }));
    let engine = machine.serve().await;
    is_collected(&machine).await;
    let mut took = Duration::ZERO;
    for pass in [1, 2] {
        let begun = Instant::now();
        ask(&machine, &replaced(&of_pass(pass))).await.unwrap();
        took = begun.elapsed();
    }
    assert_eq!(engine.stop().await.0, Some(0));
    let mut there = 2;
    // The file is written early in that time, and the report after it.
    let after = |end: u32| took * (end * end) / ((ENDS - 2) * (ENDS - 2));
    let (mut written_before, mut lost) = (0, 0);
    for end in 0..ENDS {
        let engine = machine.serve().await;
        let next = there + 1;
        let command = replaced(&of_pass(next));
        let ending = async {
            tokio::time::sleep(after(end)).await;
            engine.signal(if end % 3 == 0 { Signal::TERM } else { Signal::KILL });
            engine.ended().await
        };
        let (asked, _) = tokio::join!(ask(&machine, &command), ending);
        let found = settings(&machine);
        if found == text(next) {
            (there, written_before) = (next, written_before + 1);
        } else {
            assert_eq!(found, text(there), "end {end}");
            assert!(asked.is_err(), "end {end}");
            lost += 1;
        }
    }
    assert!(
        written_before > 0 && lost > 0,
        "{written_before} were written, {lost} were not"
    );
    let engine = machine.serve().await;
    let begun = Instant::now();
    ask(&machine, &replaced(&of_pass(there + 1))).await.unwrap();
    assert!(
        begun.elapsed() < Duration::from_secs(10),
        "a lock was left that nobody holds"
    );
    assert_eq!(settings(&machine), text(there + 1));
    assert_eq!(engine.stop().await.0, Some(0));
}
