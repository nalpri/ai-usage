//! What this crate reads, against what the TypeScript code reads: `tests/golden/make.js` wrote the expected answers.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be read fails its test")]

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use ai_usage_config::catalogue::{SourceGroup, SourceId, SourceKind};
use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::harness_paths::{HarnessPaths, Platform};
use ai_usage_config::paths::{Environment, RuntimePaths};
use ai_usage_config::sections::skills;
use ai_usage_config::sections::source_policies::SourcePolicies;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tempfile::TempDir;

/// What was read, as text, or why it was refused.
#[derive(Debug, Deserialize)]
struct Answer {
    value: Option<String>,
    refusal: Option<String>,
}

fn golden<T: for<'a> Deserialize<'a>>(text: &str) -> T {
    serde_json::from_str(text).unwrap()
}

/// A home and an installation of their own, with the files that are given.
struct Places {
    home: TempDir,
    installation: TempDir,
}

impl Places {
    fn with(home: &[(&str, Option<&str>)], installation: Option<&str>) -> Self {
        let places = Self {
            home: TempDir::new().unwrap(),
            installation: TempDir::new().unwrap(),
        };
        let private = places.home.path().join(".config/ai-usage");
        std::fs::create_dir_all(&private).unwrap();
        for (name, text) in home {
            if let Some(text) = text {
                std::fs::write(private.join(name), text).unwrap();
            }
        }
        if let Some(text) = installation {
            std::fs::write(places.installation.path().join("ai-usage.config.json"), text).unwrap();
        }
        places
    }

    fn files(&self) -> ConfigFiles {
        ConfigFiles::new(self.home.path(), self.installation.path())
    }

    #[track_caller]
    fn assert_answer(&self, read: Result<Option<Value>, ConfigError>, expected: &Answer, input: &str) {
        match read {
            Ok(value) => {
                assert_eq!(expected.refusal, None, "{input}");
                let expected: Option<Value> = expected.value.as_deref().map(golden);
                // `null` is what the TypeScript code answers when nothing is there.
                let expected = expected.filter(|value| !value.is_null());
                assert_eq!(
                    value.as_ref().map(comparable),
                    expected.as_ref().map(comparable),
                    "{input}"
                );
            }
            Err(error) => {
                let told = error
                    .to_string()
                    .replace(&*self.home.path().to_string_lossy(), "<home>")
                    .replace(&*self.installation.path().to_string_lossy(), "<installation>");
                // The place of the value follows, which the TypeScript code does not tell.
                let expected = expected.refusal.as_deref().unwrap_or("accepted");
                let rest = told.strip_prefix(expected);
                assert!(
                    rest.is_some_and(|rest| rest.is_empty() || rest.starts_with(" at ")),
                    "{input}: {told} instead of {expected}"
                );
            }
        }
    }
}

/// The text of a value, its members in their order and its numbers as the doubles they are.
fn comparable(value: &Value) -> String {
    match value {
        Value::Number(number) => format!("{:e}", number.as_f64().unwrap()),
        Value::Array(items) => format!("[{}]", items.iter().map(comparable).collect::<Vec<_>>().join(",")),
        Value::Object(members) => {
            let members = members
                .iter()
                .map(|(name, value)| format!("{name:?}:{}", comparable(value)));
            format!("{{{}}}", members.collect::<Vec<_>>().join(","))
        }
        Value::Null | Value::Bool(_) | Value::String(_) => value.to_string(),
    }
}

#[test]
fn the_home_file_is_read_the_same() {
    #[derive(Deserialize)]
    struct Case {
        home: String,
        #[serde(flatten)]
        answer: Answer,
    }
    let cases: Vec<Case> = golden(include_str!("golden/home.json"));
    assert!(cases.len() > 100);
    for Case { home, answer } in cases {
        let places = Places::with(&[("config.json", Some(&home))], None);
        let read = places.files().read_home();
        places.assert_answer(
            read.map(|config| Some(Value::Object(config.document().clone()))),
            &answer,
            &home,
        );
    }
}

#[test]
fn the_home_and_the_installation_say_the_same_together() {
    #[derive(Deserialize)]
    struct Case {
        home: Option<String>,
        installation: Option<String>,
        #[serde(flatten)]
        answer: Answer,
    }
    let cases: Vec<Case> = golden(include_str!("golden/effective.json"));
    for Case {
        home,
        installation,
        answer,
    } in cases
    {
        let places = Places::with(&[("config.json", home.as_deref())], installation.as_deref());
        let read = places.files().read_effective();
        let input = format!("{home:?} and {installation:?}");
        places.assert_answer(
            read.map(|config| Some(Value::Object(config.document().clone()))),
            &answer,
            &input,
        );
    }
}

#[test]
fn the_machine_is_the_same() {
    #[derive(Deserialize)]
    struct Case {
        machine: Option<String>,
        #[serde(flatten)]
        answer: Answer,
    }
    let cases: Vec<Case> = golden(include_str!("golden/machines.json"));
    for Case { machine, answer } in cases {
        let places = Places::with(&[("machine.json", machine.as_deref())], None);
        let read = places.files().read_machine();
        let read = read.map(|machine| machine.map(|machine| Value::Object(machine.document().clone())));
        places.assert_answer(read, &answer, &format!("{machine:?}"));
    }
}

#[test]
fn the_settings_of_skills_are_checked_with_the_same_words() {
    #[derive(Deserialize)]
    struct Case {
        settings: Value,
        #[serde(flatten)]
        answer: Answer,
    }
    let cases: Vec<Case> = golden(include_str!("golden/skills.json"));
    for Case { settings, answer } in cases {
        match skills::parse(&settings) {
            Ok(parsed) => {
                let expected: Value = golden(&answer.value.unwrap());
                assert_eq!(comparable(&Value::Object(parsed)), comparable(&expected), "{settings}");
            }
            Err(error) => assert_eq!(Some(error.to_string()), answer.refusal, "{settings}"),
        }
    }
}

#[test]
fn the_environment_names_the_same_paths() {
    #[derive(Deserialize)]
    struct Case {
        environment: Map<String, Value>,
        paths: Option<Map<String, Value>>,
        refusal: Option<String>,
    }
    let cases: Vec<Case> = golden(include_str!("golden/runtime-paths.json"));
    for Case {
        environment,
        paths,
        refusal,
    } in cases
    {
        let resolved = RuntimePaths::resolve(
            &Environment {
                variable: &|name| environment.get(name).and_then(Value::as_str).map(OsString::from),
                system_home: Some(PathBuf::from("/home/system")),
                working_directory: Some(PathBuf::from("/workspace")),
            },
            None,
        );
        match resolved {
            Ok(resolved) => {
                let resolved = json!({
                    "database": resolved.database,
                    "home": resolved.home,
                    "inbox": resolved.inbox,
                    "installation": resolved.installation,
                    "rendezvous": resolved.rendezvous,
                    "state": resolved.state,
                    "temporary_root": resolved.temporary_root,
                    "working_directory": resolved.working_directory,
                });
                assert_eq!(Some(resolved), paths.map(Value::Object), "{environment:?}");
            }
            Err(error) => assert_eq!(Some(error.to_string()), refusal, "{environment:?}"),
        }
    }
}

#[derive(Deserialize)]
struct Host {
    candidates: Value,
    linux: Value,
    sources: Vec<Value>,
}

#[test]
fn the_histories_are_looked_for_in_the_same_places() {
    let host: Host = golden(include_str!("golden/host.json"));
    let home = Path::new("/home/fixture");
    let paths = HarnessPaths::on(Platform::Linux, home);
    assert_eq!(
        json!({
            "claude": {
                "projectsDir": paths.claude.projects,
                "historyFile": paths.claude.history,
                "configFile": paths.claude.config,
                "settingsFile": paths.claude.settings,
                "desktopSessionsDir": paths.claude.desktop_sessions,
            },
            "codex": {
                "sessionsDir": paths.codex.sessions,
                "archivedSessionsDir": paths.codex.archived_sessions,
                "sessionIndexFile": paths.codex.session_index,
            },
            "cursor": {
                "stateVscdb": paths.cursor.state,
                "aiTrackingDb": paths.cursor.ai_tracking,
                "workspaceStorageDir": paths.cursor.workspace_storage,
            },
            "opencode": { "liveDb": paths.opencode.live, "stableDb": paths.opencode.stable },
            "rtk": { "historyDb": paths.rtk_history },
        }),
        host.linux
    );
    if Platform::current() != Platform::Linux {
        return;
    }
    let candidates = |path: fn(HarnessPaths) -> PathBuf| HarnessPaths::candidates(home, path);
    assert_eq!(
        json!({
            "claude": {
                "projectsDir": candidates(|paths| paths.claude.projects),
                "historyFile": candidates(|paths| paths.claude.history),
                "configFile": candidates(|paths| paths.claude.config),
                "desktopSessionsDir": candidates(|paths| paths.claude.desktop_sessions),
            },
            "codex": {
                "sessionsDir": candidates(|paths| paths.codex.sessions),
                "sessionIndexFile": candidates(|paths| paths.codex.session_index),
            },
            "cursor": {
                "stateVscdb": candidates(|paths| paths.cursor.state),
                "aiTrackingDb": candidates(|paths| paths.cursor.ai_tracking),
                "workspaceStorageDir": candidates(|paths| paths.cursor.workspace_storage),
            },
            "opencode": {
                "liveDb": candidates(|paths| paths.opencode.live),
                "stableDb": candidates(|paths| paths.opencode.stable),
            },
            "rtk": { "historyDb": candidates(|paths| paths.rtk_history) },
        }),
        host.candidates
    );
}

#[test]
fn the_catalogue_of_sources_is_the_same() {
    let host: Host = golden(include_str!("golden/host.json"));
    let sources = SourceId::ALL.into_iter().map(|id| {
        let definition = id.definition();
        let (group, harness) = match definition.group {
            SourceGroup::Sessions { harness } => ("sessions", Some(harness)),
            SourceGroup::ProviderUsage => ("provider-usage", None),
            SourceGroup::Enrichments => ("enrichments", None),
        };
        let mut source = json!({
            "cadenceMs": u64::try_from(definition.cadence.as_millis()).unwrap(),
            "defaultEnabled": definition.is_enabled_by_default,
            "group": group,
            "id": id.as_str(),
            "isEnabledByDefault": SourcePolicies::default().is_enabled(id),
            "kind": match definition.kind {
                SourceKind::Producer => "producer",
                SourceKind::Enricher => "enricher",
                SourceKind::DatasetProducer => "dataset-producer",
            },
            "label": definition.label,
        });
        if definition.is_experimental {
            source["experimental"] = json!(true);
        }
        if let Some(harness) = harness {
            source["harnessKey"] = json!(harness);
        }
        source
    });
    assert_eq!(sources.collect::<Vec<_>>(), host.sources);
    for id in SourceId::ALL {
        assert_eq!(SourceId::parse(id.as_str()), Some(id));
    }
}
