//! What this crate reads, against what the TypeScript code reads: `tests/golden/make.js` wrote the expected answers.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be read fails its test")]

mod support;

use std::os::unix::fs::MetadataExt as _;

use ai_usage_platform::clock::Clock;
use ai_usage_skills::digest::Digest;
use ai_usage_skills::library::{Library, SkillsError};
use ai_usage_skills::markdown;
use ai_usage_skills::name::SkillName;
use ai_usage_skills::project::RuntimeDirectory;
use ai_usage_skills::settings::Settings;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use support::{Entry, Tree};

#[derive(Debug, Deserialize)]
struct Planted {
    entries: Vec<Entry>,
    operations: Vec<Operation>,
    /// Those that the caller knows of.
    projects: Vec<String>,
    settings: Value,
    answers: Vec<Answer>,
    changes: Changes,
    disk: Option<Vec<Vec<String>>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", tag = "name")]
enum Operation {
    All,
    Create {
        id: String,
    },
    Reconcile {
        skill: String,
    },
    Toggle {
        skill: String,
        enabled: bool,
    },
    Write {
        skill: String,
        base: String,
        content: String,
        times: usize,
    },
    Snapshot,
    Preview,
    Inventories,
    Markdown {
        skill: String,
    },
    ProjectMarkdown {
        directory: RuntimeDirectory,
        project: String,
        skill: String,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Answer {
    /// What was read, as text.
    Value(String),
    /// Why it was refused.
    Refusal(String),
    /// The answer of this number was the same.
    Same(usize),
}

#[derive(Debug, Deserialize, PartialEq)]
struct Changes {
    gone: Vec<String>,
    new: Vec<String>,
}

fn golden<T: for<'a> Deserialize<'a>>(text: &str) -> T {
    serde_json::from_str(text).unwrap()
}

fn shown<T: Serialize>(answer: Result<T, SkillsError>) -> Result<Value, String> {
    match answer {
        Ok(answer) => Ok(serde_json::to_value(answer).unwrap()),
        Err(SkillsError::Lock(_) | SkillsError::Io(_)) => Err("the host".to_owned()),
        Err(refusal) => Err(refusal.to_string()),
    }
}

fn run(operation: &Operation, library: &Library, projects: &[String], root: &str) -> Result<Value, String> {
    let name = |skill: &str| SkillName::parse(skill).unwrap();
    match operation {
        Operation::All => shown(library.reconcile_all()),
        Operation::Create { id } => shown(library.create_target(id)),
        Operation::Reconcile { skill } => shown(library.reconcile_skill(&name(skill))),
        Operation::Toggle { skill, enabled } => shown(library.toggle_skill(&name(skill), *enabled)),
        Operation::Write {
            skill,
            base,
            content,
            times,
        } => shown(library.write_markdown(&name(skill), &Digest::parse(base).unwrap(), &content.repeat(*times))),
        Operation::Snapshot => shown(library.snapshot()),
        Operation::Preview => shown(library.preview()),
        Operation::Inventories => shown(library.project_inventories(projects)),
        Operation::Markdown { skill } => shown(library.markdown(&name(skill))),
        Operation::ProjectMarkdown {
            directory,
            project,
            skill,
        } => {
            let project = project.replace("<root>", root);
            shown(library.project_markdown(projects, &project, *directory, &name(skill)))
        }
    }
}

/// Every projection names the directory that its target is.
fn check_identities(answer: &mut Value) {
    match answer {
        Value::Object(members) => {
            if let Some(path) = members.get("canonicalPath").and_then(Value::as_str) {
                let metadata = std::fs::symlink_metadata(path).unwrap();
                assert_eq!(members["dev"], metadata.dev().to_string());
                assert_eq!(members["ino"], metadata.ino().to_string());
                members.insert("dev".to_owned(), json!("<dev>"));
                members.insert("ino".to_owned(), json!("<ino>"));
            }
            members.values_mut().for_each(check_identities);
        }
        Value::Array(values) => values.iter_mut().for_each(check_identities),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

/// The directory in which something was found, and the name in it. `None` for what is said of the whole directory, of the
/// state of a library or of a target.
type Place = Option<(String, String)>;

/// The Skills of a directory are read in the order of the disk, which is another one in every tree. What is said of them is
/// put in the order of their names. What is said of one Skill stays in its order, and so do the directories and all else.
fn in_order(answer: &mut Value) {
    answer.sort_all_objects();
    if let Value::Array(answers) = answer {
        answers.iter_mut().for_each(in_order);
    }
    for whole in ["/diagnostics", "/snapshot/diagnostics"] {
        let Some(Value::Array(diagnostics)) = answer.pointer(whole) else {
            continue;
        };
        let places: Vec<Place> = match answer.get("projectPath") {
            Some(project) => in_project(project.as_str().unwrap(), &answer["observations"], diagnostics),
            None => diagnostics.iter().map(in_library).collect(),
        };
        let mut placed: Vec<_> = places.into_iter().zip(diagnostics.iter().cloned()).collect();
        let directory = |(place, _): &(Place, Value)| place.as_ref().map(|(directory, _)| directory.clone());
        for run in placed.chunk_by_mut(|left, right| directory(left) == directory(right)) {
            run.sort_by(|(left, _), (right, _)| left.cmp(right));
        }
        let ordered = placed.into_iter().map(|(_, found)| found).collect();
        *answer.pointer_mut(whole).unwrap() = Value::Array(ordered);
    }
}

fn in_library(found: &Value) -> Place {
    let is_of_the_state = matches!(
        found["code"].as_str(),
        Some("InvalidSkillOriginMetadata" | "InvalidSourceState")
    );
    if is_of_the_state || found.get("targetId").is_some() {
        return None;
    }
    // A directory whose name is none is told by its path.
    let name = found.get("skillName").or_else(|| found.get("path"))?.as_str()?;
    Some(("skills".to_owned(), name.to_owned()))
}

/// Some of it has the name of a Skill and no path. The directories are read one after the other, so what the Skills of the
/// first one have of it comes before the rest.
fn in_project(project: &str, skills: &Value, diagnostics: &[Value]) -> Vec<Place> {
    let is_without_path = |found: &&Value| found.get("path").is_none();
    let in_first = skills
        .as_array()
        .unwrap()
        .iter()
        .filter(|skill| skill["runtimeDirId"] == "claude-project")
        .flat_map(|skill| skill["diagnostics"].as_array().unwrap())
        .filter(is_without_path)
        .count();
    let mut without_path = 0;
    let place = |found: &Value| {
        let Some(path) = found.get("path") else {
            let directory = if without_path < in_first { ".claude" } else { ".agents" };
            without_path += 1;
            return Some((directory.to_owned(), found["skillName"].as_str()?.to_owned()));
        };
        let path = path.as_str()?.strip_prefix(project).unwrap();
        let mut names = path.trim_start_matches('/').split('/');
        let (directory, name) = (names.next()?, names.nth(1)?);
        Some((directory.to_owned(), name.to_owned()))
    };
    diagnostics.iter().map(place).collect()
}

/// The first lines that are not the same.
fn differences(answer: &Result<Value, String>, expected: &Result<Value, String>) -> String {
    let lines = |of: &Result<Value, String>| match of {
        Ok(value) => format!("{value:#}").lines().map(str::to_owned).collect(),
        Err(refusal) => vec![refusal.clone()],
    };
    let (answer, expected) = (lines(answer), lines(expected));
    let same = answer
        .iter()
        .zip(&expected)
        .take_while(|(left, right)| left == right)
        .count();
    let around = |lines: &[String]| lines[same.saturating_sub(3)..lines.len().min(same + 6)].join("\n");
    format!("read:\n{}\nexpected:\n{}", around(&answer), around(&expected))
}

#[test]
fn a_tree_is_read_as_the_reference_reads_it() {
    check_trees(include_str!("golden/trees.json"));
}

#[test]
fn each_change_leaves_the_same_tree_as_the_reference() {
    check_trees(include_str!("golden/changes.json"));
}

fn check_trees(text: &str) {
    let planted: Vec<Planted> = golden(text);
    assert!(!planted.is_empty());
    for (index, planted) in planted.iter().enumerate() {
        let tree = Tree::planted(&planted.entries);
        let root = tree.root();
        let within = |text: &str| text.replace("<root>", root);
        let before = tree.listing();
        let settings = golden(&within(&planted.settings.to_string()));
        let home = within("<root>/home");
        let settings = Settings::new(settings).unwrap();
        let known: Vec<_> = planted.projects.iter().map(|project| within(project)).collect();
        let projects = settings.projects(&known).unwrap();
        let library = Library::new(settings, &home, Clock::from_environment().unwrap()).unwrap();
        assert_eq!(planted.operations.len(), planted.answers.len());
        for (step, (operation, expected)) in planted.operations.iter().zip(&planted.answers).enumerate() {
            let mut answer = run(operation, &library, &projects, root);
            if let Some(disk) = &planted.disk {
                let mut listing = tree.listing();
                listing.sort();
                assert_eq!(listing, disk[step], "tree {index}: {operation:?}");
            }
            if let Ok(answer) = &mut answer {
                check_identities(answer);
                let text = answer.to_string().replace(root, "<root>");
                *answer = golden(&text.replace(&"x".repeat(262_144), "<262144 times x>"));
                in_order(answer);
            }
            let mut index_of_answer = step;
            let mut reference = expected;
            let expected = loop {
                match reference {
                    Answer::Value(value) => {
                        let mut value: Value = golden(value);
                        in_order(&mut value);
                        break Ok(value);
                    }
                    Answer::Refusal(refusal) => break Err(within(refusal)),
                    Answer::Same(earlier) => {
                        assert!(*earlier < index_of_answer);
                        index_of_answer = *earlier;
                        reference = &planted.answers[*earlier];
                    }
                }
            };
            assert!(
                answer == expected,
                "tree {index}: {operation:?}\n{}",
                differences(&answer, &expected)
            );
        }
        let after = tree.listing();
        let without = |lines: &[String], others: &[String]| {
            let mut lines: Vec<_> = lines.iter().filter(|line| !others.contains(line)).cloned().collect();
            lines.sort();
            lines
        };
        let changes = Changes {
            gone: without(&before, &after),
            new: without(&after, &before),
        };
        assert_eq!(changes, planted.changes, "tree {index}");
    }
}

#[derive(Debug, Deserialize)]
struct Text {
    text: String,
    answer: String,
}

#[test]
fn the_fields_of_a_text_are_read_as_the_reference_reads_them() {
    let texts: Vec<Text> = golden(include_str!("golden/markdown.json"));
    assert!(!texts.is_empty());
    let name = SkillName::parse("example-skill").unwrap();
    for Text { text, answer } in texts {
        let (manifest, diagnostics) = markdown::parse(&name, &text);
        let read = Ok(json!({"diagnostics": diagnostics, "manifest": manifest}));
        let expected = Ok(golden(&answer));
        assert!(read == expected, "{text:?}\n{}", differences(&read, &expected));
    }
}
