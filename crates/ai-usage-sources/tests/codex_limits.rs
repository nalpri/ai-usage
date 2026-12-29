//! The limits that the rollouts of Codex hold: pass after pass over the files of `golden/make-codex-limits.js`, with what
//! the TypeScript application found in them and how far it came.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

use ai_usage_domain::json_input;
use ai_usage_domain::json_output::{canonical, sha256_hex, stringify};
use ai_usage_domain::quota::codex_rollout::RolloutLimits;
use ai_usage_sources::codex_sessions::limits::{FoundLimits, LimitsPass, LimitsReading};
use ai_usage_sources::codex_sessions::{Budget, CodexPlaces};
use ai_usage_sources::input::HistoryError;
use jiff::Timestamp;
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
struct Golden {
    heading: Heading,
    runs: Vec<Run>,
}

#[derive(Deserialize)]
struct Heading {
    time_zone: String,
    from: Timestamp,
    #[serde(rename = "machineId")]
    machine_id: String,
    #[serde(rename = "machineLabel")]
    machine_label: String,
}

#[derive(Deserialize)]
struct Run {
    name: String,
    /// How many files are listed, when it is not the usual number.
    listed: Option<usize>,
    passes: Vec<Pass>,
}

#[derive(Deserialize)]
struct Pass {
    /// What happens to the files before it.
    files: Vec<HistoryFile>,
    /// What somebody else made of the places before it.
    #[serde(default)]
    changed: HashMap<String, Value>,
    /// The files whose places it asks for, each time.
    asked: Vec<Vec<String>>,
    #[serde(default)]
    failed: bool,
    #[serde(default)]
    /// Each with its key and as text, for a text in it can be cut inside of a character.
    readings: Vec<(String, String)>,
    /// How many readings there are when they are many, and the digest of them all.
    many: Option<(usize, String)>,
    #[serde(default)]
    places: Vec<(String, String)>,
    #[serde(default)]
    unlisted: usize,
}

#[derive(Deserialize)]
struct HistoryFile {
    name: String,
    #[serde(default)]
    gone: bool,
    parts: Option<Vec<(String, usize)>>,
    bytes: Option<String>,
    /// In nanoseconds since 1970.
    modified: Option<String>,
}

impl HistoryFile {
    fn write_below(&self, sessions: &Path) {
        let path = sessions.join(&self.name);
        if self.gone {
            // It may never have been there.
            drop(fs::remove_file(path));
            return;
        }
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut file = fs::File::create(&path).unwrap();
        for (part, times) in self.parts.iter().flatten() {
            file.write_all(part.repeat(*times).as_bytes()).unwrap();
        }
        file.write_all(&hex::decode(self.bytes.as_deref().unwrap_or_default()).unwrap())
            .unwrap();
        let modified: i64 = self.modified.as_ref().unwrap().parse().unwrap();
        let since = Duration::from_nanos(modified.unsigned_abs());
        file.set_modified(if modified < 0 {
            SystemTime::UNIX_EPOCH - since
        } else {
            SystemTime::UNIX_EPOCH + since
        })
        .unwrap();
    }
}

/// One pass, and the files whose places it asked for.
fn read(
    places: &CodexPlaces,
    budget: Budget,
    limits: RolloutLimits,
    known: &HashMap<String, Value>,
) -> (Vec<Vec<String>>, Result<FoundLimits, HistoryError>) {
    let cancellation = CancellationToken::new();
    let mut asked = Vec::new();
    let read = || {
        let mut pass = LimitsPass::begin(places, budget, limits, &cancellation)?;
        loop {
            let files = pass.next_files();
            if files.is_empty() {
                return Ok(pass.finish());
            }
            asked.push(files);
            pass.read(known, &cancellation)?;
        }
    };
    let found = read();
    (asked, found)
}

fn compare(golden: &Golden) {
    let zone = TimeZone::get(&golden.heading.time_zone).unwrap();
    for run in &golden.runs {
        let home = TempDir::new().unwrap();
        let places = CodexPlaces::below(home.path());
        fs::create_dir_all(&places.sessions).unwrap();
        let sessions = places.sessions.to_str().unwrap();
        let inside = |name: &str| name.replacen('~', sessions, 1);
        let outside = |name: &str| name.replace(sessions, "~");
        let mut known: HashMap<String, Value> = HashMap::new();
        for (index, pass) in run.passes.iter().enumerate() {
            let what = format!("{}, pass {index}", run.name);
            for file in &pass.files {
                file.write_below(&places.sessions);
            }
            known.extend(pass.changed.iter().map(|(name, place)| (inside(name), place.clone())));
            let limits = RolloutLimits::new(
                golden.heading.machine_id.clone(),
                Some(golden.heading.machine_label.clone()),
                golden.heading.from,
                zone.clone(),
            );
            let mut budget = Budget::default();
            budget.files = run.listed.unwrap_or(budget.files);
            let (asked, found) = read(&places, budget, limits.unwrap(), &known);
            let asked: Vec<Vec<String>> = asked
                .iter()
                .map(|files| files.iter().map(|name| outside(name)).collect())
                .collect();
            assert_eq!(asked, pass.asked, "{what}");
            let Ok(found) = found else {
                assert!(pass.failed, "{what}: {}", found.unwrap_err());
                continue;
            };
            assert!(!pass.failed, "{what} did not fail");
            assert_eq!(found.unlisted, pass.unlisted, "{what}");
            let told = found.readings.iter().map(|LimitsReading { key, observation }| {
                let written = canonical(observation.value());
                (outside(key), observation.spelled(&written).into_owned())
            });
            let readings: Vec<(String, String)> = told.collect();
            if let Some((count, digest)) = &pass.many {
                let text = readings.iter().fold(String::new(), |mut text, reading| {
                    writeln!(text, "{}", stringify(&json!(reading))).unwrap();
                    text
                });
                assert_eq!((readings.len(), sha256_hex(&text)), (*count, digest.clone()), "{what}");
            } else {
                for (reading, expected) in readings.iter().zip(&pass.readings) {
                    assert_eq!(reading, expected, "{what}");
                }
                assert_eq!(readings.len(), pass.readings.len(), "{what}");
            }
            let reached = found.places.iter().map(|(name, place)| {
                let mut place = place.clone();
                place["dev"] = json!(0);
                place["ino"] = json!(0);
                (outside(name), stringify(&place))
            });
            assert_eq!(reached.collect::<Vec<_>>(), pass.places, "{what}");
            known.extend(found.places);
        }
    }
}

#[test]
fn the_rollouts_that_are_kept_are_read_as_the_typescript_application_does() {
    compare(&serde_json::from_str(include_str!("golden/codex-limits.json")).unwrap());
}

#[test]
fn a_pass_that_is_stopped_begins_no_other_file() {
    let home = TempDir::new().unwrap();
    let places = CodexPlaces::below(home.path());
    fs::create_dir_all(&places.sessions).unwrap();
    fs::write(places.sessions.join("rollout-one.jsonl"), "{}\n").unwrap();
    let limits = RolloutLimits::new("machine".to_owned(), None, Timestamp::UNIX_EPOCH, TimeZone::UTC).unwrap();
    let cancellation = CancellationToken::new();
    let mut pass = LimitsPass::begin(&places, Budget::default(), limits, &cancellation).unwrap();
    cancellation.cancel();
    pass.read(&HashMap::new(), &cancellation).unwrap_err();
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_rollouts_are_read_as_the_typescript_application_does() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let generator = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-codex-limits.js");
    let home = TempDir::new().unwrap();
    let made = Command::new("bun")
        .arg(generator)
        .args([&seed, "150"])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    // A text that was cut may end in half of a character.
    compare(&json_input::from_str(std::str::from_utf8(&made.stdout).unwrap()).unwrap());
}
