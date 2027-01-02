//! The same changes of the settings, asked of both engines.

use std::fmt::Debug;
use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt as _;

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::projects::{
    FAILED, SETTINGS, STALE, aliased, ask, at, group, is_collected, labelled, projects, replaced, revision, saved,
    works_in,
};
use crate::support::{Engine, Machine};
use crate::{serve, stop_with_a_whole_log, story};

const BEANS: &str = "/work/beans";
const LEEKS: &str = "/work/leeks";
const PEAS: &str = "/work/peas";

/// Written by hand or by a later version: it has an order of its own, and more than this version knows. Its groups do not:
/// the TypeScript engine makes no report of one with a member that it does not know.
const BY_HAND: &str = r#"{"later":{"b":[1e3,1.50,-0.0,1e21,"\u00e9\u2028<"],"12":{},"a":[]},
  "campaignLabelOverrides":[{"label":"Old","campaignKey":"one"},{"label":"Other","campaignKey":"other"}],
  "projectGroups":[
    {"sources":[{"sourcePath":"/work/peas","project":"PEAS"}],"name":"Peas","id":"peas"},
    {"sources":[{"sourcePath":"/work/gone"}],"id":"gone","name":"Gone"}],
  "last":null}"#;

const DAMAGE: &str = r#"UPDATE served_report_support SET support_json = replace(support_json, '"projectGroups":[', '"projectGroups":{')"#;
const REPAIR: &str = r#"UPDATE served_report_support SET support_json = replace(support_json, '"projectGroups":{', '"projectGroups":[')"#;
/// Every publication fails.
const NO_REPORT: &str =
    "CREATE TRIGGER refusal BEFORE INSERT ON served_report_rows BEGIN SELECT RAISE(ABORT, 'no report'); END";

/// The command is none that an engine takes.
const NO_COMMAND: &str = r#"400 Bad Request: {"error":{"code":"command-rejected","message":"Usage engine command is invalid."},"ok":false,"protocolVersion":5}"#;

/// An engine that is asked for one change after the other.
struct Asked {
    machine: Machine,
    engine: Engine,
    /// Each command with the file and the projects of the report after it.
    told: Vec<Value>,
}

impl Asked {
    async fn on(settings: &str, is_reference: bool) -> Self {
        let machine = Machine::new("exit 3");
        works_in(&machine, &[BEANS, PEAS, LEEKS]);
        fs::write(machine.path(SETTINGS), settings).unwrap();
        let engine = serve(&machine, is_reference).await;
        is_collected(&machine).await;
        Self {
            machine,
            engine,
            told: Vec::new(),
        }
    }

    async fn does(&mut self, command: Value, end: Result<(), &str>) {
        let ended = ask(&self.machine, &command).await;
        assert_eq!(ended, end.map_err(str::to_owned), "{}: {command}", self.told.len());
        let file = self.machine.path(SETTINGS);
        let mode = fs::metadata(&file).ok().map(|file| file.permissions().mode() & 0o777);
        let text = fs::read(&file).ok().map(|bytes| String::from_utf8(bytes).unwrap());
        let projects = projects(&self.machine);
        self.told.push(json!([command["command"], mode, text, projects]));
    }

    /// The page that shows what is served saves these groups.
    async fn saves(&mut self, groups: &[Value], end: Result<(), &str>) {
        let served = revision(&self.machine).await;
        self.does(saved(&served, groups), end).await;
    }

    fn writes(&self, settings: &str) {
        fs::write(self.machine.path(SETTINGS), settings).unwrap();
    }

    fn alters(&self, statement: &str) {
        let store = Connection::open(self.machine.path(self.machine.database)).unwrap();
        store.execute_batch(statement).unwrap();
    }

    /// What it told of all that, and how each command ended for its log.
    async fn ends(self) -> (Vec<Value>, Vec<String>) {
        stop_with_a_whole_log(self.engine).await;
        let events = story::events(&self.machine).into_iter();
        let events = events.filter(|event| event["boundary"] == "engine.command");
        (self.told, events.map(|event| story::summary(&event)).collect())
    }
}

/// What an engine makes of commands that change the settings, one after the other, whatever becomes of the file between
/// them.
async fn story_of(is_reference: bool) -> (Vec<Value>, Vec<String>) {
    let mut asked = Asked::on(BY_HAND, is_reference).await;
    let first = revision(&asked.machine).await;
    // As the file has them.
    let peas = json!({ "project": "PEAS", "sourcePath": PEAS });
    let gone = json!({ "sourcePath": "/work/gone" });
    let beans = [group("Beans", &[at(BEANS)])];
    asked.does(aliased(LEEKS, "Onions"), Ok(())).await;
    let moved = [
        group("Beans", &[at(BEANS), gone]),
        group("Peas and more", &[peas.clone(), at(LEEKS)]),
    ];
    asked.does(saved(&first, &moved), Ok(())).await;
    asked.does(saved(&first, &beans), Err(STALE)).await;
    // The report has this place too, by itself.
    asked.saves(&[group("Peas", &[at(PEAS), peas.clone()])], Ok(())).await;
    asked
        .saves(&[group("Nowhere", &[at("/work/nowhere")])], Err(STALE))
        .await;
    asked.does(saved("revision-1", &[]), Err(STALE)).await;
    asked.saves(&[], Ok(())).await;
    let everything = json!({ "project": "Soup", "gitRemote": "github.example/garden/soup", "machineId": "another" });
    let soup = [group("Soup", &[everything]), group("Peas", &[peas])];
    asked.does(replaced(&soup), Ok(())).await;
    let common = [group("One", &[at(BEANS)]), group("Two", &[at(BEANS)])];
    asked.does(replaced(&common), Err(NO_COMMAND)).await;
    asked.saves(&common, Err(FAILED)).await;
    let no_aliases = json!({ "command": "replace-project-aliases", "projectAliases": [] });
    asked.does(no_aliases, Ok(())).await;

    for (campaign_key, label) in [
        ("two", Some("\u{feff} Second \"\u{e9}\u{2028}<\u{1f680}\u{7f} \n")),
        ("one", Some("First")),
        ("absent", None),
        ("other", None),
        ("one", None),
        ("two", None),
        ("two", None),
        (" ", Some("\u{85}")),
    ] {
        asked.does(labelled(campaign_key, label), Ok(())).await;
    }

    let every_command = [
        aliased(BEANS, "Runners"),
        replaced(&beans),
        labelled("one", Some("One")),
    ];
    for unusable in [
        "{",
        "[]",
        r#"{"projectAliases":[{"name":1}]}"#,
        r#"{"campaignLabelOverrides":[{"campaignKey":"one","label":"One","later":1}]}"#,
        r#"{"projectGroups":[{"id":"one"}]}"#,
    ] {
        asked.writes(unusable);
        for command in &every_command {
            asked.does(command.clone(), Err(FAILED)).await;
        }
        asked.saves(&beans, Err(FAILED)).await;
    }

    asked.writes("{}");
    asked.does(replaced(&[]), Ok(())).await;
    // A page that shows no groups replaces none that somebody wrote since.
    asked.writes(&json!({ "projectGroups": [group("Peas", &[at(PEAS)])] }).to_string());
    asked.saves(&beans, Err(STALE)).await;
    asked.writes("{}");
    asked.saves(&beans, Ok(())).await;
    // What nobody knows of a group makes it no other one, and is gone with it.
    let mut known = beans.clone();
    known[0]["later"] = json!(1);
    known[0]["sources"][0]["later"] = json!({ "b": 1, "2": [] });
    asked.writes(&json!({ "projectGroups": known, "later": 2 }).to_string());
    asked.saves(&[group("Beans", &[at(BEANS), at(LEEKS)])], Ok(())).await;

    let file = asked.machine.path(SETTINGS);
    fs::set_permissions(&file, Permissions::from_mode(0o000)).unwrap();
    for command in &every_command {
        asked.does(command.clone(), Err(FAILED)).await;
    }
    fs::set_permissions(&file, Permissions::from_mode(0o600)).unwrap();
    fs::remove_file(&file).unwrap();
    asked.saves(&beans, Err(STALE)).await;
    asked.does(labelled("one", Some("One")), Ok(())).await;
    asked.does(replaced(&beans), Ok(())).await;

    let shown = saved(&revision(&asked.machine).await, &beans);
    asked.alters(DAMAGE);
    assert_eq!(ask(&asked.machine, &shown).await, Err(FAILED.to_owned()));
    asked.alters(REPAIR);
    asked.alters(NO_REPORT);
    for command in every_command {
        let is_published = command["command"] != "set-campaign-label-override";
        asked
            .does(command, if is_published { Err(FAILED) } else { Ok(()) })
            .await;
    }
    asked.saves(&[group("Leeks", &[at(LEEKS)])], Err(FAILED)).await;
    let publish = json!({ "command": "publish" });
    asked.does(publish.clone(), Err(FAILED)).await;
    asked.alters("DROP TRIGGER refusal");
    asked.does(publish, Ok(())).await;
    asked.ends().await
}

/// Each thing that is not as expected, with its place.
fn others<T: Debug + PartialEq>(found: &[T], expected: &[T]) -> Vec<String> {
    let both = found.iter().zip(expected).enumerate();
    both.filter(|(_, (found, expected))| found != expected)
        .map(|(index, (found, expected))| format!("{index}: {found:?} and not {expected:?}"))
        .collect()
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_leave_the_same_settings() {
    let (expected, expected_events) = story_of(true).await;
    let (told, events) = story_of(false).await;
    assert_eq!(others(&told, &expected), Vec::<String>::new());
    assert_eq!(others(&events, &expected_events), Vec::<String>::new());
    assert_eq!((told.len(), events.len()), (expected.len(), expected_events.len()));
}

/// The report that a page shows was made by the engine of before.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn a_page_of_one_engine_is_saved_by_the_other() {
    for is_reference in [true, false] {
        let Asked { machine, engine, .. } = Asked::on(BY_HAND, is_reference).await;
        let read = revision(&machine).await;
        stop_with_a_whole_log(engine).await;
        let engine = serve(&machine, !is_reference).await;
        let peas = json!({ "project": "PEAS", "sourcePath": PEAS });
        let groups = [group("Peas", &[peas, at(LEEKS)]), group("Beans", &[at(BEANS)])];
        assert_eq!(ask(&machine, &saved(&read, &groups)).await, Ok(()));
        assert_eq!(projects(&machine), ["Peas", "Beans"]);
        assert_eq!(ask(&machine, &saved(&read, &groups)).await, Err(STALE.to_owned()));
        stop_with_a_whole_log(engine).await;
    }
}
