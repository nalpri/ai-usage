//! What is collected from the homes of Claude Code, held to what the TypeScript application collects from the same ones.
//! `tests/golden/make-claude-homes.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::collections::BTreeMap;
use std::fs::{self, File, Permissions};
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_sources::claude_sessions::{Budget, ClaudeCollection, ClaudePlaces, collect};
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

/// Every Session has a date, so nothing is priced by it.
const NOW_MS: i64 = 1_798_081_200_000;

#[derive(Deserialize)]
struct Home {
    budget: SmallBudget,
    passes: Vec<Pass>,
}

#[derive(Deserialize)]
struct SmallBudget {
    files: Option<usize>,
    record_bytes: Option<usize>,
}

/// A collection, and what happened to the home since the one before.
#[derive(Deserialize)]
struct Pass {
    changes: Vec<Change>,
    /// The whole collection does, and says nothing.
    #[serde(default)]
    fails: bool,
    #[serde(default)]
    retired: Vec<String>,
    #[serde(default)]
    rows: Vec<String>,
    #[serde(default)]
    warnings: Vec<Value>,
    #[serde(default)]
    launches: Vec<Value>,
    #[serde(default)]
    skills: Vec<Value>,
    /// Of the invocations, then of the exposures.
    #[serde(default)]
    missed_skills: Vec<(u64, bool)>,
}

/// `{home}` in a text or in a link is the home itself.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    path: String,
    text: Option<String>,
    /// With blanks before the text.
    #[serde(default)]
    size: usize,
    link: Option<String>,
    modified: Option<u64>,
    mode: Option<u32>,
    #[serde(default)]
    is_gone: bool,
    #[serde(default)]
    is_directory: bool,
}

impl Change {
    fn apply(&self, home: &Path) {
        let target = home.join(&self.path);
        if target.symlink_metadata().is_ok_and(|metadata| metadata.is_dir()) {
            fs::remove_dir_all(&target).unwrap();
        } else if target.symlink_metadata().is_ok() {
            fs::remove_file(&target).unwrap();
        }
        if self.is_gone {
            return;
        }
        let directory = if self.is_directory {
            &target
        } else {
            target.parent().unwrap()
        };
        fs::create_dir_all(directory).unwrap();
        let written = |text: &str| text.replace("{home}", home.to_str().unwrap());
        if let Some(link) = &self.link {
            symlink(written(link), &target).unwrap();
        }
        if let Some(text) = &self.text {
            let text = written(text);
            let blanks = " ".repeat(self.size.saturating_sub(text.len()));
            fs::write(&target, blanks + &text).unwrap();
            let modified = UNIX_EPOCH + Duration::from_secs(self.modified.unwrap());
            let file = File::options().write(true).open(&target).unwrap();
            file.set_modified(modified).unwrap();
            let mode = self.mode.unwrap_or(0o600);
            fs::set_permissions(&target, Permissions::from_mode(mode)).unwrap();
        }
    }
}

impl Home {
    fn budget(&self) -> Budget {
        let whole = Budget::default();
        Budget {
            files: self.budget.files.unwrap_or(whole.files),
            record_bytes: self.budget.record_bytes.unwrap_or(whole.record_bytes),
            ..whole
        }
    }

    /// Twice after each change: from what changed, then from the cache alone.
    fn difference(&self) -> Option<String> {
        let directory = TempDir::new().unwrap();
        // Its name is the one of a project too.
        let home = directory.path().join("home");
        fs::create_dir(&home).unwrap();
        let places = ClaudePlaces::below(&home);
        self.passes.iter().enumerate().find_map(|(index, pass)| {
            pass.changes.iter().for_each(|change| change.apply(&home));
            ["changed", "unchanged"].into_iter().find_map(|files| {
                let now = Instant::from_ms(NOW_MS).unwrap();
                let found = collect(&places, &self.budget(), now, &CancellationToken::new());
                let difference = match found {
                    Ok(found) if !pass.fails => pass.difference(found, home.to_str().unwrap()),
                    Ok(_) => Some("it does not fail".to_owned()),
                    Err(_) if pass.fails => None,
                    Err(error) => Some(format!("it fails: {error}")),
                };
                difference.map(|difference| format!("pass {index} of {files} files, {difference}"))
            })
        })
    }
}

impl Pass {
    /// What differs, in the words of a person who has to find out why.
    fn difference(&self, found: ClaudeCollection, home: &str) -> Option<String> {
        let row_count = found.row_count();
        let warnings: Vec<String> = found
            .warnings
            .iter()
            .map(|warning| {
                let counts = [
                    warning.rejected_records,
                    warning.withheld_sessions,
                    warning.affected_sessions,
                ];
                json!([warning.operation, counts[0], counts[1], counts[2]]).to_string()
            })
            .collect();
        let launches: Vec<String> = found
            .launch_evidence
            .iter()
            .map(|launches| json!(launches).to_string())
            .collect();
        let evidence = &found.skill_evidence;
        let skills = evidence.observations.iter();
        let skills: Vec<String> = skills
            .map(|observation| json!(observation).to_string().replace(home, "{home}"))
            .collect();
        let missed = [evidence.invocations, evidence.exposures].map(|missed| (missed.rejected, missed.is_cut));
        let retired = found.retired_session_ids.clone();
        let rows: Vec<String> = found.flatten().map(|row| stored(row, home)).collect();
        first_difference("row", &self.rows, &rows)
            .or_else(|| first_difference("retired", &self.retired, &retired))
            .or_else(|| first_difference("warning", &texts(&self.warnings), &warnings))
            .or_else(|| first_difference("launches", &texts(&self.launches), &launches))
            .or_else(|| first_difference("skill", &texts(&self.skills), &skills))
            .or_else(|| (self.missed_skills != missed).then(|| format!("{missed:?} skills were missed")))
            .or_else(|| (row_count != rows.len()).then(|| format!("{row_count} rows were announced")))
    }
}

fn texts(values: &[Value]) -> Vec<String> {
    values.iter().map(Value::to_string).collect()
}

fn stored(mut row: UsageRow, home: &str) -> String {
    // Before the digests of the row are made, for every home has another name.
    if let Some(Some(folder)) = &mut row.source.source_path {
        *folder = folder.replace(home, "{home}");
    }
    let machine = RowMachine {
        id: "machine-1".to_owned(),
        label: "Machine one".to_owned(),
    };
    let row = StoredRow::new(row, &machine, RowStatus::Active).unwrap();
    row.to_json().unwrap()
}

fn first_difference(what: &str, expected: &[String], found: &[String]) -> Option<String> {
    let count = expected.len().max(found.len());
    (0..count).find_map(|index| {
        let (expected, found) = (expected.get(index), found.get(index));
        (expected != found).then(|| format!("{what} {index}: {}", members(expected, found)))
    })
}

/// Only what differs of two objects.
fn members(expected: Option<&String>, found: Option<&String>) -> String {
    let read = |text: Option<&String>| text.and_then(|text| serde_json::from_str::<serde_json::Map<_, _>>(text).ok());
    let (Some(expected_members), Some(found_members)) = (read(expected), read(found)) else {
        return format!("expected {expected:?}, found {found:?}");
    };
    let names = expected_members.keys().chain(found_members.keys());
    let differing: BTreeMap<&String, [Option<&Value>; 2]> = names
        .map(|name| (name, [expected_members.get(name), found_members.get(name)]))
        .filter(|(_, [expected, found])| expected != found)
        .collect();
    if differing.is_empty() {
        format!("another order, expected {expected:?}, found {found:?}")
    } else {
        format!("expected and found {}", json!(differing))
    }
}

/// JavaScript cuts a text inside a character, and writes the half that is left as U+FFFD into a file. So it is read here.
fn differences(golden: &str) -> Vec<String> {
    let homes: Vec<Home> = json_input::from_str(golden).unwrap();
    let homes = homes.iter().enumerate();
    let differences = homes.filter_map(|(index, home)| Some((index, home.difference()?)));
    differences
        .map(|(index, difference)| format!("home {index}, {difference}"))
        .collect()
}

#[test]
fn the_homes_that_are_kept_are_collected_as_the_typescript_application_does() {
    let differences = differences(include_str!("golden/claude-homes.json"));
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

/// Whichever transcript it is that calls more Skills than are read of one.
#[test]
fn a_transcript_with_too_many_skills_leaves_the_others_as_they_are() {
    let directory = TempDir::new().unwrap();
    let places = ClaudePlaces::below(directory.path());
    let project = places.projects.join("-work-alpha");
    fs::create_dir_all(&project).unwrap();
    let call = |index: usize| {
        let input =
            json!({ "type": "tool_use", "id": format!("t{index}"), "name": "Skill", "input": { "skill": "deploy" } });
        let message = json!({ "id": format!("m{index}"), "role": "assistant", "content": [input] });
        json!({ "type": "assistant", "timestamp": "2026-07-01T10:00:00.000Z", "message": message }).to_string() + "\n"
    };
    for (name, count) in [("a", 1), ("b", 4097), ("c", 1)] {
        let transcript: String = (0..count).map(call).collect();
        fs::write(project.join(name).with_extension("jsonl"), transcript).unwrap();
    }
    let now = Instant::from_ms(NOW_MS).unwrap();
    let found = collect(&places, &Budget::default(), now, &CancellationToken::new()).unwrap();
    assert_eq!(found.skill_evidence.observations.len(), 4098);
    let missed = found.skill_evidence.invocations;
    assert_eq!((missed.rejected, missed.is_cut), (0, true));
    let warnings: Vec<_> = found.warnings.iter().map(|warning| warning.operation).collect();
    assert_eq!(warnings, ["skillObservationTruncated", "claude.settings"]);
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_homes_are_collected_as_the_typescript_application_does() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
    let homes = std::env::var("HOMES").unwrap_or_else(|_| "300".to_owned());
    let directory = TempDir::new().unwrap();
    let written = directory.path().join("homes.json");
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-claude-homes.js"))
        .args([&seed, &homes])
        .arg(&written)
        .env("HOME", directory.path())
        .status()
        .unwrap();
    assert!(made.success());
    let differences = differences(&fs::read_to_string(&written).unwrap());
    let count = differences.len();
    let first = differences.into_iter().take(5).collect::<Vec<_>>().join("\n");
    assert!(count == 0, "SEED={seed}: {count} homes differ, first\n{first}");
}
