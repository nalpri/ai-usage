//! What this crate reads, against what the TypeScript code reads: `tests/golden/make.js` wrote the expected answers.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be read fails its test")]

mod support;

use std::os::unix::fs::MetadataExt as _;

use ai_usage_platform::clock::Clock;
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
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", tag = "name")]
enum Operation {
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

/// The Skills of a library are read in the order of the disk, which is another one in every tree. What is said of them is
/// put in the order of their names. What is said of one Skill stays in its order, and all else stays where it is.
fn in_order(answer: &mut Value) {
    answer.sort_all_objects();
    if let Value::Array(answers) = answer {
        answers.iter_mut().for_each(in_order);
    }
    for whole in ["/diagnostics", "/snapshot/diagnostics"] {
        if let Some(Value::Array(diagnostics)) = answer.pointer_mut(whole) {
            for run in diagnostics.chunk_by_mut(|left, right| is_of_the_library(left) == is_of_the_library(right)) {
                if is_of_the_library(&run[0]) {
                    run.sort_by_key(skill_of);
                }
            }
        }
    }
}

fn is_of_the_library(found: &Value) -> bool {
    let is_of_the_state = matches!(
        found["code"].as_str(),
        Some("InvalidSkillOriginMetadata" | "InvalidSourceState")
    );
    !is_of_the_state && found.get("targetId").is_none()
}

/// The name, or the path of a directory whose name is none.
fn skill_of(found: &Value) -> String {
    let name = found.get("skillName").or_else(|| found.get("path"));
    name.and_then(Value::as_str).unwrap_or_default().to_owned()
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
    let planted: Vec<Planted> = golden(include_str!("golden/trees.json"));
    assert!(!planted.is_empty());
    for (index, planted) in planted.iter().enumerate() {
        let tree = Tree::planted(&planted.entries);
        let root = tree.root();
        let within = |text: &str| text.replace("<root>", root);
        let before = tree.listing();
        let settings = golden(&within(&planted.settings.to_string()));
        let home = within("<root>/home");
        let library = Library::new(
            Settings::new(settings).unwrap(),
            &home,
            Clock::from_environment().unwrap(),
        )
        .unwrap();
        let projects: Vec<_> = planted.projects.iter().map(|project| within(project)).collect();
        for (operation, expected) in planted.operations.iter().zip(&planted.answers) {
            let mut answer = run(operation, &library, &projects, root);
            if let Ok(answer) = &mut answer {
                check_identities(answer);
                let text = answer.to_string().replace(root, "<root>");
                *answer = golden(&text.replace(&"x".repeat(262_144), "<262144 times x>"));
                in_order(answer);
            }
            let expected = match expected {
                Answer::Same(earlier) => &planted.answers[*earlier],
                Answer::Value(_) | Answer::Refusal(_) => expected,
            };
            let expected = match expected {
                Answer::Value(value) => {
                    let mut value: Value = golden(value);
                    in_order(&mut value);
                    Ok(value)
                }
                Answer::Refusal(refusal) => Err(refusal.clone()),
                Answer::Same(earlier) => panic!("the answer {earlier} is none"),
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
