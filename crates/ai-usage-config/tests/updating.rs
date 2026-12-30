//! Changes of the home file, which the operator edits too: each one leaves the rest of the file as it was.
//!
//! One test starts the TypeScript application beside this one. It needs `bun` and the installed packages, so it only runs
//! when it is asked for:
//!
//! ```text
//! cargo test -p ai-usage-config --test updating -- --ignored
//! ```
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

use std::convert::Infallible;
use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::config::Config;
use ai_usage_config::error::ConfigFault;
use ai_usage_config::sections::campaign_labels::InvalidCampaignKey;
use ai_usage_config::update::{HomeDraft, Section, UpdateError};
use serde_json::{Value, json};
use support::{Writers, clock, files, private_names, turn};
use tempfile::TempDir;

mod support;

fn home_with(config: &str) -> TempDir {
    let home = TempDir::new().unwrap();
    let file = files(home.path()).home_config();
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, config).unwrap();
    home
}

fn update(home: &Path, change: impl FnOnce(&mut HomeDraft)) -> Result<Config, UpdateError<Infallible>> {
    files(home).update_home(&clock(), |draft| {
        change(draft);
        Ok(())
    })
}

fn text(home: &Path) -> String {
    fs::read_to_string(files(home).home_config()).unwrap()
}

fn document(home: &Path) -> Value {
    serde_json::from_str(&text(home)).unwrap()
}

#[test]
fn a_section_is_replaced_and_the_rest_stays_as_it_was() {
    let home = home_with(
        r#"{"later":{"b":1e3,"a":[]},"projectAliases":[],"cursor":{"clusterGapMs":5.0,"later":true},"sync":{"9":0,"1":0}}"#,
    );
    let aliases = json!([{ "match": ["/work/alpha"], "name": "alpha" }]);
    let written = update(home.path(), |draft| {
        assert_eq!(draft.current().cursor.as_ref().unwrap().cluster_gap_ms, Some(5));
        draft.replace(Section::ProjectAliases, aliases.clone());
    });
    // What `JSON.stringify(value, null, 2)` makes of it.
    let expected = r#"{
  "later": {
    "b": 1000,
    "a": []
  },
  "projectAliases": [
    {
      "match": [
        "/work/alpha"
      ],
      "name": "alpha"
    }
  ],
  "cursor": {
    "clusterGapMs": 5,
    "later": true
  },
  "sync": {
    "1": 0,
    "9": 0
  }
}
"#;
    assert_eq!(text(home.path()), expected);
    let read = files(home.path()).read_home().unwrap();
    assert_eq!(read.project_aliases, written.unwrap().project_aliases);
    assert_eq!(read.project_aliases[0].name, "alpha");
    assert_eq!(private_names(home.path()), ["config.json"]);
    let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let file = files(home.path()).home_config();
    assert_eq!((mode(&file), mode(file.parent().unwrap())), (0o600, 0o700));
}

#[test]
fn a_first_change_makes_the_file() {
    let home = TempDir::new().unwrap();
    let group = json!([{ "id": "g", "name": "G", "sources": [{ "project": "p" }] }]);
    update(home.path(), |draft| {
        draft.replace(Section::ProjectGroups, group.clone());
        draft.replace(Section::Skills, json!({ "projectPaths": ["/work"] }));
        draft.replace(Section::Routing, json!({ "executors": [] }));
        draft.replace(Section::Delegation, json!({ "rules": [] }));
    })
    .unwrap();
    let expected = json!({
        "projectGroups": group,
        "skills": { "projectPaths": ["/work"] },
        "routing": { "executors": [] },
        "delegation": { "rules": [] },
    });
    assert_eq!(document(home.path()), expected);
}

#[test]
fn a_campaign_gets_a_name_another_one_and_none() {
    let home = home_with(r#"{"cursor":{"user":"u"}}"#);
    let set = |key: &str, label: Option<&str>| {
        update(home.path(), |draft| draft.set_campaign_label(key, label).unwrap()).unwrap();
        document(home.path())
    };
    set("one", Some("\u{feff} First \n"));
    set("two", Some("Second"));
    let named = |key: &str, label: &str| json!({ "campaignKey": key, "label": label });
    assert_eq!(
        set("one", Some("Again"))["campaignLabelOverrides"],
        json!([named("one", "Again"), named("two", "Second")])
    );
    assert_eq!(
        set("absent", None)["campaignLabelOverrides"].as_array().unwrap().len(),
        2
    );
    assert_eq!(
        set("one", None)["campaignLabelOverrides"],
        json!([named("two", "Second")])
    );
    assert_eq!(set("two", None), json!({ "cursor": { "user": "u" } }));

    let refused = update(home.path(), |draft| draft.set_campaign_label("one", Some(" ")).unwrap());
    assert!(
        refused
            .unwrap_err()
            .to_string()
            .ends_with(" at campaignLabelOverrides[0].label")
    );
    let longest = "k".repeat(64 * 1024);
    for (key, expected) in [
        (String::new(), Err(InvalidCampaignKey::Empty)),
        (format!("{longest}k"), Err(InvalidCampaignKey::TooLong)),
        (longest, Ok(())),
    ] {
        for label in [None, Some("One")] {
            let told = files(home.path()).update_home(&clock(), |draft| draft.set_campaign_label(&key, label));
            let told = told.map(drop).map_err(|error| match error {
                UpdateError::Refused(refused) => refused,
                UpdateError::Config(error) => unreachable!("{error}"),
            });
            assert_eq!(told, expected);
        }
    }
}

/// As the TypeScript application writes them, also for a change that finds nothing to take back.
#[test]
fn a_name_that_somebody_wrote_by_hand_gets_its_key_first() {
    let home = home_with(
        r#"{"campaignLabelOverrides":[{"label":"One","campaignKey":"one"},{"label":"\udc00 cut","campaignKey":"two"}],"later":1}"#,
    );
    update(home.path(), |draft| draft.set_campaign_label("absent", None).unwrap()).unwrap();
    let expected = [
        "{",
        r#"  "campaignLabelOverrides": ["#,
        "    {",
        r#"      "campaignKey": "one","#,
        r#"      "label": "One""#,
        "    },",
        "    {",
        r#"      "campaignKey": "two","#,
        r#"      "label": "\udc00 cut""#,
        "    }",
        "  ],",
        r#"  "later": 1"#,
        "}",
        "",
    ];
    assert_eq!(text(home.path()), expected.join("\n"));
}

#[test]
fn a_cut_text_that_a_change_leaves_alone_is_written_as_it_was() {
    let home = home_with(
        r#"{"future":{"\ud800":1,"\udc00":2},"campaignLabelOverrides":[
            {"campaignKey":"a \ud83d","label":"Old"},{"campaignKey":"b","label":"\udc00 cut"}]}"#,
    );
    let source = SourceId::ALL[0];
    let is_paused = !source.definition().is_enabled_by_default;
    let written = update(home.path(), |draft| {
        draft.set_source_enabled(source, is_paused);
        // A cut text has U+FFFD wherever it is shown.
        let key = draft.current().campaign_labels[0].campaign_key.clone();
        assert_eq!(key, "a \u{fffd}");
        draft.set_campaign_label(&key, Some("New")).unwrap();
    })
    .unwrap();
    assert_eq!(written, files(home.path()).read_home().unwrap());
    // What `JSON.stringify` makes of the same change in Bun, without its spaces.
    let expected = format!(
        r#"{{"future":{{"\ud800":1,"\udc00":2}},"campaignLabelOverrides":[{{"campaignKey":"a\ud83d","label":"New"}},{{"campaignKey":"b","label":"\udc00cut"}}],"sourcePolicies":{{"{source}":{{"enabled":{is_paused}}}}}}}"#,
        source = source.as_str(),
    );
    assert_eq!(text(home.path()).replace([' ', '\n'], ""), expected);

    update(home.path(), |draft| {
        draft.set_campaign_label("a \u{fffd}", None).unwrap();
    })
    .unwrap();
    assert!(!text(home.path()).contains("ud83d"));
}

#[test]
fn both_sections_restore_names_from_the_file_before_either_change() {
    let home = home_with(r#"{"routing":{"executors":[{"\ud83d":1}]},"delegation":{"routes":[{"label":"\udfff"}]}}"#);
    update(home.path(), |draft| {
        draft.set_routing(Some(vec![json!({"accountScope":"\u{e7ff}"})]), None);
        // Only the name of the member that was just replaced held this half.
        draft.replace(Section::Delegation, json!({"routes":[{"\u{e03d}":"\u{e03d}\u{e03e}"}]}));
        draft.set_campaign_label("one", Some("\u{e03d}")).unwrap();
    })
    .unwrap();
    let written = text(home.path());
    assert!(written.contains(r#""accountScope": "\udfff""#));
    assert!(written.contains("\"\\ud83d\": \"\\ud83d\u{e03e}\""));
    assert!(written.contains("\"label\": \"\u{e03d}\""));
}

#[test]
fn what_is_new_beside_a_cut_text_is_written_as_it_is() {
    let home = home_with(r#"{"cursor":{"user":"cut \ud83d"}}"#);
    // The characters that tell a cut text apart, with and without what follows one there.
    let marks: String = ('\u{fdd0}'..='\u{fdef}').collect();
    let (key, label) = (format!("{marks}d83d"), format!("New \u{fdd0}d83d {marks}"));
    let aliases = json!([{ "match": [label.clone()], "name": key.clone(), label.clone(): 1 }]);
    update(home.path(), |draft| {
        draft.set_campaign_label(&key, Some("Old")).unwrap();
        // The same campaign, found again in what this change wrote.
        draft.set_campaign_label(&key, Some(&label)).unwrap();
        draft.replace(Section::ProjectAliases, aliases.clone());
    })
    .unwrap();
    assert!(text(home.path()).contains(r#""cut \ud83d""#));
    let without_the_cut = text(home.path()).replace("\\ud83d", "");
    let written: Value = serde_json::from_str(&without_the_cut).unwrap();
    assert_eq!(
        written["campaignLabelOverrides"],
        json!([{ "campaignKey": key, "label": label }])
    );
    assert_eq!(written["projectAliases"], aliases);
}

#[test]
fn a_cut_text_that_cannot_be_kept_refuses_the_change() {
    let marks: String = ('\u{fdd0}'..='\u{fdef}').collect();
    let config = format!(r#"{{"{marks}":1,"later":"cut \ud83d"}}"#);
    let home = home_with(&config);
    assert!(update(home.path(), |draft| draft.set_source_enabled(SourceId::ALL[0], false)).is_err());
    assert_eq!(text(home.path()), config);
}

#[test]
fn skills_are_written_without_what_this_version_does_not_know() {
    let home = home_with(r#"{"skills":{"later":1}}"#);
    let given = json!({ "later": 1, "projectPaths": ["/work"], "projectsRootPath": "/work" });
    update(home.path(), |draft| draft.replace(Section::Skills, given)).unwrap();
    let expected = r#"{"skills":{"projectsRootPath":"/work","projectPaths":["/work"]}}"#;
    assert_eq!(text(home.path()).replace([' ', '\n'], ""), expected);
    let refused = update(home.path(), |draft| {
        draft.replace(Section::Skills, json!({ "projectPaths": [" "] }));
    });
    assert!(refused.unwrap_err().to_string().ends_with(" at skills.projectPaths"));
}

#[test]
fn a_source_has_a_policy_only_where_it_differs_from_its_default() {
    let retired = json!({ "enabled": true });
    let home = home_with(&json!({ "sourcePolicies": { "cursor.commit-attribution": retired } }).to_string());
    for source in SourceId::ALL {
        let default = source.definition().is_enabled_by_default;
        let set = |is_enabled| {
            let written = update(home.path(), |draft| draft.set_source_enabled(source, is_enabled)).unwrap();
            assert_eq!(written.source_policies.is_enabled(source), is_enabled);
            document(home.path())["sourcePolicies"].clone()
        };
        let expected = json!({ "cursor.commit-attribution": retired, source.as_str(): { "enabled": !default } });
        assert_eq!(set(!default), expected);
        assert_eq!(set(default), json!({ "cursor.commit-attribution": retired }));
    }

    let home = TempDir::new().unwrap();
    let source = SourceId::ALL[0];
    let default = source.definition().is_enabled_by_default;
    update(home.path(), |draft| draft.set_source_enabled(source, !default)).unwrap();
    update(home.path(), |draft| draft.set_source_enabled(source, default)).unwrap();
    assert_eq!(text(home.path()), "{}\n");
}

#[test]
fn what_cannot_be_used_is_never_written_nor_replaced() {
    let before = r#"{"cursor":{"user":"private"}}"#;
    let home = home_with(before);
    let refused = update(home.path(), |draft| {
        draft.replace(Section::ProjectAliases, json!([{ "name": "private" }]));
    });
    let path = files(home.path()).home_config();
    let expected = format!(
        "updateAiUsageConfig {0}: Invalid ai-usage config: {0} at projectAliases[0].match",
        path.display()
    );
    assert_eq!(refused.unwrap_err().to_string(), expected);

    // The caller compares what it read earlier with what is there now.
    let refused = files(home.path()).update_home(&clock(), |draft| {
        draft.replace(Section::ProjectAliases, json!([]));
        Err(draft.current().project_aliases.len())
    });
    assert!(matches!(refused, Err(UpdateError::Refused(0))));
    assert_eq!(text(home.path()), before);
    assert_eq!(private_names(home.path()), ["config.json"]);

    for (text_there, expected) in [
        ("{ private", "ai-usage config is not valid JSON"),
        (r#"{"cursor":{"user":7,"private":1}}"#, "Invalid ai-usage config: "),
    ] {
        let home = home_with(text_there);
        let error = update(home.path(), |draft| draft.set_campaign_label("one", None).unwrap())
            .unwrap_err()
            .to_string();
        assert!(error.contains(expected) && !error.contains("private"), "{error}");
        assert_eq!(text(home.path()), text_there);
        assert_eq!(private_names(home.path()), ["config.json"]);
    }

    let home = home_with("{}");
    let path = files(home.path()).home_config();
    fs::hard_link(&path, home.path().join("second.json")).unwrap();
    let Err(UpdateError::Config(refused)) = update(home.path(), |_| {}) else {
        unreachable!("a file with a second name was changed");
    };
    assert!(matches!(refused.fault(), ConfigFault::UnsafeFile(_)));
}

#[test]
fn a_writer_that_was_held_up_does_not_undo_the_change_of_the_one_that_took_over() {
    let home = home_with("{}");
    let refused = update(home.path(), |draft| {
        let lock = files(home.path()).home_config().with_extension("json.lock");
        let lock = fs::File::options().write(true).open(lock).unwrap();
        let written = lock.metadata().unwrap().modified().unwrap();
        lock.set_modified(written - Duration::from_secs(61)).unwrap();
        update(home.path(), |draft| {
            draft.set_campaign_label("one", Some("One")).unwrap();
        })
        .unwrap();
        draft.set_campaign_label("two", Some("Two")).unwrap();
    });
    let Err(UpdateError::Config(refused)) = refused else {
        unreachable!("a writer without its lock wrote");
    };
    assert!(matches!(refused.fault(), ConfigFault::LockLost(_)), "{refused}");
    let expected = json!({ "campaignLabelOverrides": [{ "campaignKey": "one", "label": "One" }] });
    assert_eq!(document(home.path()), expected);
    assert_eq!(private_names(home.path()), ["config.json"]);
}

fn add_group(home: &Path, id: &str) {
    update(home, |draft| {
        let mut groups = serde_json::to_value(&draft.current().project_groups).unwrap();
        // Long enough for the others to come.
        std::thread::sleep(Duration::from_millis(100));
        let sources = json!([{ "machineId": "fixture-machine", "sourcePath": format!("/work/{id}") }]);
        let added = json!({ "id": id, "name": id, "sources": sources });
        groups.as_array_mut().unwrap().push(added);
        draft.replace(Section::ProjectGroups, groups);
    })
    .unwrap();
}

fn has_groups(home: &Path, count: usize) {
    let config = files(home).read_home().unwrap();
    let mut ids: Vec<String> = config.project_groups.into_iter().map(|group| group.id).collect();
    ids.sort();
    let expected: Vec<String> = (0..count).map(|index| format!("group-{index}")).collect();
    assert_eq!(ids, expected);
    assert_eq!(private_names(home), ["config.json"]);
}

#[test]
fn threads_that_change_the_file_together_lose_nothing() {
    let home = home_with(r#"{"cursor":{"clusterGapMs":1234}}"#);
    std::thread::scope(|scope| {
        for source in [SourceId::ALL[0], SourceId::ALL[1]] {
            let default = source.definition().is_enabled_by_default;
            let home = home.path();
            scope.spawn(move || update(home, |draft| draft.set_source_enabled(source, !default)).unwrap());
        }
        for index in 0..3 {
            let home = home.path();
            scope.spawn(move || add_group(home, &format!("group-{index}")));
        }
    });
    has_groups(home.path(), 3);
    let written = document(home.path());
    assert_eq!(written["sourcePolicies"].as_object().unwrap().len(), 2);
    assert_eq!(written["cursor"], json!({ "clusterGapMs": 1234 }));
}

const TOGETHER: &str = "processes_that_change_the_file_together_lose_nothing";

#[test]
fn processes_that_change_the_file_together_lose_nothing() {
    if let Some((home, index)) = turn() {
        add_group(&home, &format!("group-{index}"));
        return;
    }
    let home = TempDir::new().unwrap();
    let mut writers = Writers::new(home.path());
    for _ in 0..6 {
        writers.start(TOGETHER);
    }
    writers.finish();
    has_groups(home.path(), 6);
}

/// The two applications share a home while one replaces the other.
#[test]
#[ignore = "runs the TypeScript application, which needs bun and the installed packages"]
fn both_applications_change_the_file_together_and_lose_nothing() {
    for _ in 0..3 {
        let home = TempDir::new().unwrap();
        let mut writers = Writers::new(home.path());
        for _ in 0..4 {
            writers.start(TOGETHER);
            writers.start_typescript("machine-config-subprocess.ts", |index, ready, go| {
                vec![format!("group-{index}").into(), ready.to_path_buf(), go.to_path_buf()]
            });
        }
        writers.finish();
        has_groups(home.path(), 8);
    }
}
