//! What the TypeScript application has no answer for: the types of the settings, the file of an installation as data,
//! and files that are not what they should be.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

use std::collections::BTreeSet;
use std::fs;
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::config::Config;
use ai_usage_config::error::{ConfigFault, Operation};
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
    assert!(told.contains("bun --no-env-file tools/export-config.ts"), "{told}");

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
        // The misspelt member leaves the object without a required one.
        (
            json!({ "projectGroups": [{ "id": "a", "name": "a", "sources": [{ "projet": "a" }] }] }),
            "projectGroups[0].sources[0].projet",
        ),
        (
            json!({ "skills": { "targets": { "codex": { "knd": "native" } } } }),
            "skills.targets.codex.knd",
        ),
        (
            json!({ "cursor": { "user": "u", "https://user:synthetic@host": 1 } }),
            "cursor[1]",
        ),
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

/// To JavaScript the first three are three names, and the last two are one.
#[test]
fn half_of_a_character_is_no_other_half_where_a_name_decides() {
    let places = Places::new();
    let files = places.files();
    let accounts =
        r#"[{"accountScope":"\ud83d"},{"accountScope":"\ude00"},{"accountScope":"\ufffd"},{"accountScope":"\uFFFD"}]"#;
    let sections = format!(
        r#"{{"routing":{{"executors":{accounts}}},"later":{accounts},"delegation":{{"routes":{accounts}}},"last":1e400}}"#
    );
    fs::write(files.home_config(), &sections).unwrap();
    let home = files.read_home().unwrap();
    let names = |entries: &[Value]| -> Vec<String> {
        let name = |entry: &Value| entry["accountScope"].as_str().unwrap().to_owned();
        entries.iter().map(name).collect()
    };
    let told_apart = |names: Vec<String>| {
        assert_eq!(names.iter().collect::<BTreeSet<_>>().len(), 3, "{names:?}");
        assert_eq!((names[2].as_str(), names[3].as_str()), ("\u{fffd}", "\u{fffd}"));
    };
    told_apart(names(&home.routing.as_ref().unwrap().executors));
    told_apart(names(home.delegation.as_ref().unwrap()["routes"].as_array().unwrap()));
    // Everything else is read as the store has it, and the sections stay where they were.
    assert_eq!(names(home.document()["later"].as_array().unwrap()), ["\u{fffd}"; 4]);
    let order: Vec<_> = home.document().keys().map(String::as_str).collect();
    assert_eq!(order, ["routing", "later", "delegation", "last"]);
}

#[test]
fn a_file_that_is_not_text_is_refused() {
    let places = Places::new();
    fs::write(places.files().home_config(), b"{\"a\": \"\xff\"}").unwrap();
    let path = places.files().home_config();
    assert_eq!(
        places.files().read_home().unwrap_err().to_string(),
        format!(
            "readText {}: The encoded data was not valid for encoding utf-8",
            path.display()
        )
    );
}

/// The log of events names what failed: here the reading, and not what the text says.
#[test]
fn a_file_that_nobody_may_read_is_refused_by_the_reading() {
    let places = Places::new();
    let files = places.files();
    for file in [files.home_config(), files.machine_file()] {
        fs::write(&file, "{}").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
        // Permissions mean nothing to an administrator.
        if fs::read(&file).is_ok() {
            return;
        }
    }
    let refused = [files.read_home().unwrap_err(), files.read_machine().unwrap_err()];
    for error in refused {
        assert!(matches!(error.fault(), ConfigFault::Io(_)), "{error:?}");
        assert_eq!(error.operation(), Operation::ReadText);
    }
    // The TypeScript engine imports the one of the installation, whatever is wrong with it.
    let installation = files.installation_config();
    fs::write(&installation, "{").unwrap();
    assert_eq!(
        files.read_installation().unwrap_err().operation(),
        Operation::ReadInstallation
    );
    fs::set_permissions(&installation, fs::Permissions::from_mode(0o000)).unwrap();
    let error = files.read_installation().unwrap_err();
    assert!(matches!(error.fault(), ConfigFault::Io(_)), "{error:?}");
    assert_eq!(error.operation(), Operation::ReadInstallation);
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
            "skills.connectors[0]",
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

/// An address with a password in it, and a line that somebody could take for another message.
#[test]
fn a_refusal_repeats_no_name_that_may_be_private() {
    let places = Places::new();
    let secret = "https://user:synthetic-secret@git.example\nforged line";
    let long = "a".repeat(41);
    for (document, place) in [
        (
            json!({ "github": { "hostAliases": { "github-work": "github.com", secret: "github.com" } } }),
            " at github.hostAliases[1]",
        ),
        (json!({ "github": { "enabled": true, secret: 1 } }), " at github[1]"),
        (json!({ "jira": { &long: 1 } }), " at jira[0]"),
        (
            json!({ "sourcePolicies": { secret: { "enabled": true } } }),
            " at sourcePolicies[0]",
        ),
        (
            json!({ "skills": { "targets": { secret: {} } } }),
            " at skills.targets[0]",
        ),
        (
            json!({ "skills": { "targets": { "secret-7": { "kind": 1 } } } }),
            " at skills.targets[0].kind",
        ),
    ] {
        fs::write(places.files().home_config(), document.to_string()).unwrap();
        let error = places.files().read_home().unwrap_err();
        assert!(error.to_string().ends_with(place), "{error}");
        for private in ["synthetic-secret", "forged", "secret-7", &long] {
            assert!(!format!("{error} {error:?}").contains(private), "{error:?}");
        }
    }
}

/// JavaScript reads `1e400` as an infinity, which is no object and no empty section.
#[test]
fn a_number_out_of_range_is_no_section() {
    let places = Places::new();
    let files = places.files();
    fs::write(files.home_config(), r#"{"later": 1e400}"#).unwrap();
    assert!(files.read_home().unwrap().document().contains_key("later"));
    for (text, place) in [
        ("1e400", ""),
        (r#"{"cursor": 1e400}"#, " at cursor"),
        (r#"{"github": -1e400}"#, " at github"),
        (r#"{"jira": 1e400}"#, " at jira"),
        (r#"{"skills": 1e400}"#, " at skills"),
        (r#"{"skills": {"targets": 1e400}}"#, " at skills.targets"),
        (r#"{"sourcePolicies": 1e400}"#, " at sourcePolicies"),
        (r#"{"delegation": {"defaults": 1e400}}"#, " at delegation.defaults"),
        (r#"{"cursor": {"clusterGapMs": 1e400}}"#, " at cursor.clusterGapMs"),
    ] {
        fs::write(files.home_config(), text).unwrap();
        let told = files.read_home().unwrap_err().to_string();
        assert!(told.ends_with(&format!("config.json{place}")), "{text}: {told}");
    }
    for (text, place) in [("1e400", ""), (r#"{"skills": 1e400}"#, " at skills")] {
        fs::write(files.installation_config(), text).unwrap();
        let told = files.read_installation().unwrap_err().to_string();
        assert!(told.ends_with(&format!("config.json{place}")), "{text}: {told}");
    }
}

/// A service account may have a home that is no directory.
#[test]
fn nothing_is_configured_below_a_plain_file() {
    let places = Places::new();
    let file = places.root.path().join("file");
    fs::write(&file, "").unwrap();
    let files = ConfigFiles::new(&file, &file);
    assert_eq!(files.read_effective().unwrap(), Config::default());
    assert_eq!(files.read_machine().unwrap(), None);
}

/// What a writer does while a file is read must not be read by halves, nor make a sound file look unsafe.
#[test]
fn a_file_that_is_replaced_while_it_is_read_is_whole_or_said_to_have_changed() {
    let places = Places::new();
    let files = places.files();
    let replacement = places.root.path().join("replacement.json");
    let paths = [files.home_config(), files.installation_config()];
    let write = |user: &str| {
        for path in &paths {
            fs::write(&replacement, json!({ "cursor": { "user": user } }).to_string()).unwrap();
            fs::rename(&replacement, path).unwrap();
        }
    };
    write("first");
    std::thread::scope(|scope| {
        let reader = scope.spawn(|| {
            for _ in 0..2000 {
                for read in [files.read_home(), files.read_installation()] {
                    match read {
                        Ok(config) => assert!(config.cursor.unwrap().user.is_some()),
                        Err(error) => {
                            assert!(matches!(error.fault(), ConfigFault::Changed { .. }), "{error}");
                            assert!(error.to_string().starts_with("readText "), "{error}");
                        }
                    }
                }
            }
        });
        while !reader.is_finished() {
            write("second");
        }
    });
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
    // What a checkout built is the program of that checkout, whose engine it has to find.
    let built = Some("/checkout/.output-build/app");
    assert_eq!(resolve(&[], built).installation, Path::new("/checkout"));
    assert_eq!(resolve(&variables, built).installation, Path::new("/named"));
    assert_eq!(resolve(&[], None).installation, Path::new("/workspace"));
    assert_eq!(resolve(&[], None).temporary_root, Path::new("/tmp"));
}
