//! What is read of the transcripts of Claude Code, held to what the TypeScript application reads of the same ones.
//! `tests/golden/make-claude-transcripts.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use ai_usage_domain::json_input;
use ai_usage_domain::json_output::{canonical, sha256_hex};
use ai_usage_domain::text_order::TextOrder;
use ai_usage_sources::claude_sessions::transcript::{Outcome, Transcript};
use ai_usage_sources::claude_sessions::{Budget, read_transcript};
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
struct Golden {
    name: String,
    parts: Vec<(usize, String)>,
    #[serde(default)]
    beside: Vec<Sidecar>,
    record_bytes: Option<usize>,
    expected: Option<Value>,
    /// Of what is expected, when that is long.
    digest: Option<String>,
}

#[derive(Deserialize)]
struct Sidecar {
    path: String,
    text: String,
    #[serde(default = "once")]
    times: usize,
}

const fn once() -> usize {
    1
}

/// The text as it comes for the `time`th time.
fn numbered(text: &str, time: usize) -> String {
    let before = time
        .checked_sub(1)
        .map_or_else(|| "-1".to_owned(), |before| before.to_string());
    text.replace("{n}", &time.to_string()).replace("{p}", &before)
}

impl Golden {
    fn read(&self) -> Transcript {
        let temporary = TempDir::new().unwrap();
        // A name of two dots leads one directory up.
        let directory = temporary.path().join("projects/work");
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join(format!("{}.jsonl", self.name));
        let mut text = String::new();
        for (times, part) in &self.parts {
            text.extend((0..*times).map(|time| numbered(part, time)));
        }
        fs::write(&path, text).unwrap();
        for sidecar in &self.beside {
            for time in 0..sidecar.times {
                let below = directory.join(&self.name).join(numbered(&sidecar.path, time));
                fs::create_dir_all(below.parent().unwrap()).unwrap();
                fs::write(below, numbered(&sidecar.text, time)).unwrap();
            }
        }
        let whole = Budget::default();
        let budget = Budget {
            record_bytes: self.record_bytes.unwrap_or(whole.record_bytes),
            ..whole
        };
        let order = TextOrder::new().unwrap();
        read_transcript(&path, &budget, &TimeZone::UTC, &order, &CancellationToken::new()).unwrap()
    }

    /// What differs, in the words of a person who has to find out why.
    fn difference(&self) -> Option<String> {
        let transcript = self.read();
        let mut found = json!(transcript);
        if let Outcome::Session(session) = &transcript.outcome {
            let found = &mut found["outcome"]["Session"];
            found["model"] = json!(session.main_model());
            if session.workplace.folders.len() > 1 {
                found["workplace"]["is_partial"] = Value::Null;
            }
        }
        match (&self.expected, &self.digest) {
            (Some(expected), _) => first_difference("", expected, &found),
            (None, digest) => (digest.as_deref() != Some(&sha256_hex(&canonical(&found))))
                .then(|| "another digest: write the expected values out to see more".to_owned()),
        }
    }
}

/// The first member that differs, with where it is.
fn first_difference(place: &str, expected: &Value, found: &Value) -> Option<String> {
    match (expected, found) {
        (Value::Object(expected), Value::Object(found)) if expected.len() == found.len() => {
            expected.iter().find_map(|(name, expected)| {
                let found = found.get(name).unwrap_or(&Value::Null);
                first_difference(&format!("{place}.{name}"), expected, found)
            })
        }
        (Value::Array(expected), Value::Array(found)) if expected.len() == found.len() => {
            let items = expected.iter().zip(found).enumerate();
            items
                .into_iter()
                .find_map(|(index, (expected, found))| first_difference(&format!("{place}[{index}]"), expected, found))
        }
        _ => (canonical(expected) != canonical(found)).then(|| format!("{place}: expected {expected}, found {found}")),
    }
}

/// JavaScript cuts a text inside a character, and writes the half that is left as U+FFFD into a file. So it is read here.
fn differences(golden: &str) -> Vec<String> {
    let golden: Vec<Golden> = json_input::from_str(golden).unwrap();
    assert!(!golden.is_empty(), "nothing was compared");
    let transcripts = golden.iter().enumerate();
    let differences = transcripts.filter_map(|(index, golden)| Some((index, golden.difference()?)));
    differences
        .map(|(index, difference)| format!("transcript {index}, {difference}"))
        .collect()
}

#[test]
fn the_transcripts_that_are_kept_are_read_as_the_typescript_application_does() {
    let differences = differences(include_str!("golden/claude-transcripts.json"));
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

/// Going over all threads for each result would take minutes.
#[test]
fn many_results_of_a_command_with_many_threads_are_read_at_once() {
    const COUNT: usize = 50_000;
    let thread = |index: usize| format!("00000000-0000-4000-8000-{index:012}");
    let command: String = (0..COUNT)
        .map(|index| format!("codex exec resume {} a;", thread(index)))
        .collect();
    let time = "2026-08-20T10:00:00Z";
    let call = json!({ "type": "tool_use", "id": "t", "name": "Bash", "input": { "command": command } });
    let result = |is_error: bool, content: &str| json!({ "type": "tool_result", "tool_use_id": "t", "is_error": is_error, "content": content });
    let named = format!("session id: {}", thread(7));
    let silent = (0..COUNT).map(|index| result(index < COUNT / 2, ""));
    let results: Vec<Value> = silent.chain((0..COUNT).map(|_| result(true, &named))).collect();
    let records = [
        json!({ "type": "user", "timestamp": time, "message": { "content": "Fix the login" } }),
        json!({ "type": "assistant", "timestamp": time, "message": { "content": [call] } }),
        json!({ "type": "user", "timestamp": time, "message": { "content": results } }),
    ];
    let golden = Golden {
        name: "session".to_owned(),
        parts: vec![(1, records.map(|record| format!("{record}\n")).concat())],
        beside: Vec::new(),
        record_bytes: None,
        expected: None,
        digest: None,
    };
    let start = Instant::now();
    let Outcome::Session(session) = golden.read().outcome else {
        panic!("it holds a request");
    };
    assert!(start.elapsed() < Duration::from_secs(30), "{:?}", start.elapsed());
    assert_eq!(session.codex_threads, [thread(COUNT - 1), thread(7)]);
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_transcripts_are_read_as_the_typescript_application_does() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
    let transcripts = std::env::var("TRANSCRIPTS").unwrap_or_else(|_| "1000".to_owned());
    let directory = TempDir::new().unwrap();
    let written = directory.path().join("transcripts.json");
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-claude-transcripts.js"))
        .args([&seed, &transcripts])
        .arg(&written)
        .env("HOME", directory.path())
        .status()
        .unwrap();
    assert!(made.success());
    let differences = differences(&fs::read_to_string(&written).unwrap());
    let count = differences.len();
    let first = differences.into_iter().take(5).collect::<Vec<_>>().join("\n");
    assert!(count == 0, "SEED={seed}: {count} transcripts differ, first\n{first}");
}
