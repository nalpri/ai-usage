//! What the TypeScript application has no answer for: the types of the settings, the file of an installation as data,
//! and files that are not what they should be.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

use std::fs;
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::config::Config;
use ai_usage_config::error::ConfigFault;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_config::paths::{Environment, RuntimePaths};
use serde_json::{Value, json};
use tempfile::TempDir;

struct Places {
    root: TempDir,
}

impl Places {
    fn new() -> Self {
        let places = Self {
            root: TempDir::new().unwrap(),
        };
        fs::create_dir_all(places.root.path().join("home/.config/ai-usage")).unwrap();
        fs::create_dir(places.root.path().join("installation")).unwrap();
        places
    }

    fn files(&self) -> ConfigFiles {
        ConfigFiles::new(&self.root.path().join("home"), &self.root.path().join("installation"))
    }

    fn installation(document: &Value) -> Result<Config, String> {
        let places = Self::new();
        fs::write(places.files().installation_config(), document.to_string()).unwrap();
        places.files().read_installation().map_err(|error| {
            assert_eq!(error.path(), places.files().installation_config());
            error.fault().to_string()
        })
    }
}

#[test]
fn settings_are_read_with_their_types() {
    let places = Places::new();
    let home = json!({
        "cursor": { "clusterGapMs": 1e300, "user": "home" },
        "github": { "accounts": [{ "ghUser": "u", "host": "github.com", "owner": "o" }], "hostAliases": { "b": "c" } },
        "jira": { "enabled": false },
        "projectAliases": [{ "match": ["a"], "name": "A" }],
        "routing": { "executors": [7] },
        "sourcePolicies": { "codex.sessions": { "enabled": false }, "cursor.commit-attribution": { "enabled": true } },
    });
    fs::write(places.files().home_config(), home.to_string()).unwrap();
    fs::write(
        places.files().installation_config(),
        r#"{ "cursor": { "user": "installation", "usageExportDir": "./exports" }, "skills": {} }"#,
    )
    .unwrap();

    let config = places.files().read_effective().unwrap();
    let cursor = config.cursor.unwrap();
    assert_eq!(cursor.cluster_gap_ms, Some(u64::MAX));
    assert_eq!(cursor.user.as_deref(), Some("installation"));
    assert_eq!(cursor.usage_export_dir.as_deref(), Some("./exports"));
    let github = config.github.unwrap();
    assert_eq!(github.accounts.unwrap()[0].owner, "o");
    assert_eq!(github.host_aliases.unwrap(), [("b".to_owned(), "c".to_owned())]);
    assert_eq!(config.jira.unwrap().enabled, Some(false));
    assert_eq!(config.project_aliases[0].matches, ["a"]);
    assert_eq!(config.routing.unwrap().executors, [json!(7)]);
    assert!(!config.source_policies.is_enabled(SourceId::CodexSessions));
    assert!(config.source_policies.is_enabled(SourceId::ClaudeSessions));
    assert!(config.skills.unwrap().is_empty());
}

#[test]
fn a_relative_setting_starts_at_the_installation() {
    let files = ConfigFiles::new(&PathBuf::from("/home/fixture"), &PathBuf::from("/installation"));
    for (setting, path) in [
        ("./exports", "/installation/exports"),
        ("../exports/", "/exports"),
        ("a//b/./c/../d.csv", "/installation/a/b/d.csv"),
        ("", "/installation"),
        // An absolute path is taken as it is written: what is stored about an export is computed from it.
        ("/exports/../other", "/exports/../other"),
    ] {
        assert_eq!(files.resolve(setting).to_str(), Some(path), "{setting:?}");
    }
}

#[test]
fn a_home_and_an_installation_are_named_without_dots() {
    let files = ConfigFiles::new(Path::new("/absent/../home/./fixture"), Path::new("/a/../installation/"));
    assert_eq!(
        files.home_config().to_str(),
        Some("/home/fixture/.config/ai-usage/config.json")
    );
    assert_eq!(
        files.installation_config().to_str(),
        Some("/installation/ai-usage.config.json")
    );
    for (home, sessions) in [
        ("/absent/../../home", "/home/.codex/sessions"),
        ("../a/../../b", "../../b/.codex/sessions"),
    ] {
        let paths = HarnessPaths::below(Path::new(home));
        assert_eq!(paths.codex.sessions.to_str(), Some(sessions), "{home}");
    }
}

#[test]
fn an_installation_that_was_not_exported_is_refused() {
    let places = Places::new();
    let files = places.files();
    let module = places.root.path().join("installation/ai-usage.config.ts");
    fs::write(&module, "export default { cursor: { user: 'u' } };").unwrap();
    let told = files.read_effective().unwrap_err().to_string();
    assert!(told.contains(module.to_str().unwrap()), "{told}");
    assert!(told.contains("tools/export-config.ts"), "{told}");

    fs::write(files.installation_config(), "{}").unwrap();
    assert_eq!(files.read_effective().unwrap(), Config::default());
}

#[test]
fn the_schema_of_an_editor_is_a_text() {
    assert!(
        Places::installation(&json!({ "$schema": false }))
            .unwrap_err()
            .ends_with(" at $schema")
    );
}

#[test]
fn the_schema_of_an_editor_is_no_setting() {
    let config = Places::installation(&json!({ "$schema": "./schema.json", "cursor": { "user": "u" } })).unwrap();
    assert_eq!(
        Value::Object(config.document().clone()),
        json!({ "cursor": { "user": "u" } })
    );
}

#[test]
fn an_unknown_setting_of_the_installation_is_refused_with_its_place() {
    let target = json!({ "enabled": true, "kind": "native", "path": "/a", "scope": "system", "more": 1 });
    for (document, place) in [
        (json!({ "projectGroup": [] }), "projectGroup"),
        (
            json!({ "cursor": { "usageExportsDir": "a" } }),
            "cursor.usageExportsDir",
        ),
        (
            json!({ "projectAliases": [{ "match": [], "name": "a" }, { "match": [], "name": "b", "more": 1 }] }),
            "projectAliases[1].more",
        ),
        (
            json!({ "projectGroups": [{ "id": "a", "name": "a", "sources": [{ "project": "a", "path": "b" }] }] }),
            "projectGroups[0].sources[0].path",
        ),
        (
            json!({ "skills": { "targets": { "codex": target } } }),
            "skills.targets.codex.more",
        ),
        (json!({ "skills": { "more": 1 } }), "skills.more"),
    ] {
        assert_eq!(
            Places::installation(&document),
            Err(format!("unknown field: {place}")),
            "{document}"
        );
    }
}

/// The name of every member the schema describes, with its place.
fn described(schema: &Value, place: &str, names: &mut Vec<String>) {
    let definition = |schema: &Value| schema.get("$ref").and_then(Value::as_str).map(str::to_owned);
    assert_eq!(definition(schema), None, "{place}: definitions are not followed");
    for (name, member) in schema
        .get("properties")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        names.push(format!("{place}{name}"));
        described(member, &format!("{place}{name}."), names);
    }
    if schema.get("properties").is_some() {
        assert_eq!(schema["additionalProperties"], json!(false), "{place}");
    }
    for entries in ["items", "additionalProperties"] {
        if let Some(entry) = schema.get(entries).filter(|entry| entry.is_object()) {
            described(entry, &format!("{place}*."), names);
        }
    }
}

/// A document with every member that is described, and nothing else.
fn example(schema: &Value) -> Value {
    schema["examples"][0].clone()
}

#[test]
fn the_schema_describes_what_is_accepted() {
    let schema: Value = serde_json::from_str(include_str!("../ai-usage.config.schema.json")).unwrap();
    let mut described_names = Vec::new();
    described(&schema, "", &mut described_names);
    described_names.retain(|name| name != "$schema");
    described_names.sort_unstable();

    let example = example(&schema);
    Places::installation(&example).unwrap();
    let mut written = Vec::new();
    names_in(&example, "", &mut written);
    written.sort_unstable();
    written.dedup();
    assert_eq!(written, described_names);
}

fn names_in(value: &Value, place: &str, names: &mut Vec<String>) {
    let is_named_by_people = matches!(place, "skills.targets." | "skills.connectors.");
    match value {
        Value::Object(members) => {
            for (name, member) in members {
                let name = if is_named_by_people { "*" } else { name.as_str() };
                if !is_named_by_people {
                    names.push(format!("{place}{name}"));
                }
                names_in(member, &format!("{place}{name}."), names);
            }
        }
        Value::Array(items) => {
            for item in items {
                names_in(item, &format!("{place}*."), names);
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

#[test]
fn a_home_file_with_another_name_is_refused() {
    let places = Places::new();
    let files = places.files();
    let elsewhere = places.root.path().join("elsewhere.json");
    fs::write(&elsewhere, "{}").unwrap();

    symlink(&elsewhere, files.home_config()).unwrap();
    let error = files.read_home().unwrap_err();
    assert!(matches!(error.fault(), ConfigFault::UnsafeFile(path) if *path == files.home_config()));
    assert_eq!(
        error.to_string(),
        format!(
            "readAiUsageConfig {0}: ai-usage private authoritative file is unsafe: {0}",
            files.home_config().display()
        )
    );

    fs::remove_file(files.home_config()).unwrap();
    fs::hard_link(&elsewhere, files.home_config()).unwrap();
    assert!(matches!(
        files.read_home().unwrap_err().fault(),
        ConfigFault::UnsafeFile(_)
    ));

    fs::hard_link(&elsewhere, files.machine_file()).unwrap();
    assert!(matches!(
        files.read_machine().unwrap_err().fault(),
        ConfigFault::UnsafeFile(_)
    ));

    let directory = files.home_config();
    fs::remove_file(&directory).unwrap();
    fs::create_dir(&directory).unwrap();
    assert!(matches!(
        files.read_home().unwrap_err().fault(),
        ConfigFault::UnsafeFile(_)
    ));
}

/// Links to a file that is not there, to themselves, and to a directory that nobody may look into.
#[test]
fn a_file_that_cannot_be_looked_at_is_not_an_absent_one() {
    let places = Places::new();
    let files = places.files();
    let closed = places.root.path().join("closed");
    fs::create_dir(&closed).unwrap();
    let own = files.installation_config();
    for target in [Path::new("/absent/file"), &own] {
        symlink(target, &own).unwrap();
        let error = files.read_installation().unwrap_err();
        assert!(matches!(error.fault(), ConfigFault::Io(_)), "{error:?}");
        fs::remove_file(&own).unwrap();
        for file in [files.home_config(), files.machine_file()] {
            symlink(target, file).unwrap();
        }
        for fault in [files.read_home().unwrap_err(), files.read_machine().unwrap_err()] {
            assert!(matches!(fault.fault(), ConfigFault::UnsafeFile(_)), "{fault:?}");
        }
        for file in [files.home_config(), files.machine_file()] {
            fs::remove_file(file).unwrap();
        }
    }
    fs::set_permissions(&closed, fs::Permissions::from_mode(0o000)).unwrap();
    // Permissions mean nothing to an administrator.
    if fs::read_dir(&closed).is_err() {
        let files = ConfigFiles::new(&closed, &closed);
        for fault in [files.read_home().unwrap_err(), files.read_installation().unwrap_err()] {
            assert!(matches!(fault.fault(), ConfigFault::Io(_)), "{fault:?}");
        }
    }
    fs::set_permissions(&closed, fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn a_pipe_is_refused_at_once() {
    let places = Places::new();
    let files = places.files();
    let pipe = places.root.path().join("pipe");
    let mode = rustix::fs::Mode::from_raw_mode(0o600);
    rustix::fs::mkfifoat(rustix::fs::CWD, &pipe, mode).unwrap();
    symlink(&pipe, files.installation_config()).unwrap();
    let error = files.read_installation().unwrap_err();
    assert!(matches!(error.fault(), ConfigFault::NotRegular(_)), "{error:?}");
    fs::rename(&pipe, files.home_config()).unwrap();
    let error = files.read_home().unwrap_err();
    assert!(matches!(error.fault(), ConfigFault::UnsafeFile(_)), "{error:?}");
}

/// Another program can leave half of a character, and a number JavaScript reads as an infinity.
#[test]
fn a_file_javascript_wrote_is_read() {
    let places = Places::new();
    let files = places.files();
    fs::write(files.machine_file(), r#"{"id": "m", "label": "cut \ud83d"}"#).unwrap();
    assert_eq!(files.read_machine().unwrap().unwrap().label, "cut \u{fffd}");
    let label = r#"{"campaignLabelOverrides": [{"campaignKey": "k", "label": "cut \ud83d"}], "later": 1e400}"#;
    fs::write(files.home_config(), label).unwrap();
    assert_eq!(files.read_home().unwrap().campaign_labels[0].label, "cut \u{fffd}");
    fs::write(files.installation_config(), r#"{"cursor": {"user": "\ud83d"}}"#).unwrap();
    let cursor = files.read_installation().unwrap().cursor.unwrap();
    assert_eq!(cursor.user.as_deref(), Some("\u{fffd}"));
}

#[test]
fn a_file_that_is_not_text_is_refused() {
    let places = Places::new();
    fs::write(places.files().home_config(), b"{\"a\": \"\xff\"}").unwrap();
    assert!(matches!(
        places.files().read_home().unwrap_err().fault(),
        ConfigFault::NotText
    ));
}

#[test]
fn a_refusal_says_where_the_value_stands_and_not_what_it_is() {
    let places = Places::new();
    let secret = "synthetic-private-value";
    for (document, place) in [
        (json!({ "cursor": { "clusterGapMs": secret } }), "cursor.clusterGapMs"),
        (json!({ "projectGroups": secret }), "projectGroups"),
        (
            json!({ "github": { "accounts": [{ "ghUser": secret, "host": secret, "owner": "o" }] } }),
            "github.accounts[0].host",
        ),
        (
            json!({ "sourcePolicies": { "codex.sessions": { "enabled": secret } } }),
            "sourcePolicies.codex.sessions.enabled",
        ),
        (
            json!({ "skills": { "targets": { "codex": { "enabled": true, "kind": "native", "path": 7, "scope": "system" } } } }),
            "skills.targets.codex.path",
        ),
        (
            json!({ "skills": { "connectors": { "Not Kebab": {} } } }),
            "skills.connectors.Not Kebab",
        ),
        (json!({ "skills": secret }), "skills"),
        (json!(secret), ""),
    ] {
        fs::write(places.files().home_config(), document.to_string()).unwrap();
        let error = places.files().read_home().unwrap_err();
        assert!(!format!("{error} {error:?}").contains(secret), "{error:?}");
        assert!(
            matches!(error.fault(), ConfigFault::Invalid { field, .. } if field == place),
            "{error:?}"
        );
        assert!(error.to_string().ends_with(place), "{error}");
    }
    for (document, place) in [
        (json!({ "id": "m" }), " at label"),
        (json!({ "id": "", "label": "a" }), " at id"),
    ] {
        fs::write(places.files().machine_file(), document.to_string()).unwrap();
        let told = places.files().read_machine().unwrap_err().to_string();
        assert!(told.ends_with(place), "{told}");
    }
    fs::write(places.files().home_config(), format!("{{ \"github\": {secret}")).unwrap();
    let error = places.files().read_home().unwrap_err();
    assert!(!format!("{error} {error:?}").contains(secret), "{error:?}");
}

#[test]
fn a_program_belongs_to_its_installation_unless_the_environment_names_another() {
    let resolve = |variables: &[(&str, &str)], installation: Option<&str>| {
        RuntimePaths::resolve(
            &Environment {
                variable: &|name| {
                    let (_, value) = variables.iter().find(|(known, _)| *known == name)?;
                    Some(value.into())
                },
                system_home: Some(PathBuf::from("/home/system")),
                working_directory: Some(PathBuf::from("/workspace")),
            },
            installation.map(Path::new),
        )
        .unwrap()
    };
    let variables = [("AI_USAGE_ROOT_DIR", "/named"), ("TMPDIR", ""), ("TMP", "/scratch/")];
    assert_eq!(resolve(&variables, Some("/own")).installation, Path::new("/named"));
    assert_eq!(resolve(&variables, None).temporary_root, Path::new("/scratch"));
    assert_eq!(resolve(&[], Some("/own")).installation, Path::new("/own"));
    assert_eq!(resolve(&[], None).installation, Path::new("/workspace"));
    assert_eq!(resolve(&[], None).temporary_root, Path::new("/tmp"));
}
