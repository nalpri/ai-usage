//! The same passes as `tests/golden/make-skills.js` gave to the TypeScript engine, with the same answers and rows.

use std::path::Path;
use std::process::Command;

use ai_usage_domain::skill_observation::{Missed, Sighting, SkillGathering, Tier};
use ai_usage_platform::clock::Clock;
use jiff::SignedDuration;
use rusqlite::types::ValueRef;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::*;

const DAY: &str = "2025-01-01T00:00:00Z";

#[derive(Deserialize)]
struct Step {
    machine_id: String,
    harness_key: String,
    most: usize,
    now: Timestamp,
    /// `None` for the start of an engine, which deletes what is too old.
    evidence: Option<Evidence>,
    answer: Value,
    observations: Vec<Vec<Value>>,
    passes: Vec<Vec<Value>>,
    generation: i64,
}

#[derive(Deserialize)]
struct Evidence {
    observations: Vec<SkillObservation>,
    invocations: (u64, bool),
    exposures: (u64, bool),
}

struct Store {
    _directory: TempDir,
    writer: StoreWriter,
    /// Another connection, which sees what was committed.
    reader: Connection,
}

impl Store {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("usage-store.sqlite");
        let writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
        Self {
            _directory: directory,
            writer,
            reader: Connection::open(path).unwrap(),
        }
    }

    fn rows(&self, query: &str) -> Vec<Vec<Value>> {
        let mut statement = self.reader.prepare(query).unwrap();
        let columns = statement.column_count();
        let row = |row: &rusqlite::Row<'_>| {
            let value = |column| {
                Ok(match row.get_ref(column)? {
                    ValueRef::Integer(number) => number.into(),
                    ValueRef::Null => Value::Null,
                    text @ (ValueRef::Real(_) | ValueRef::Text(_) | ValueRef::Blob(_)) => text.as_str()?.into(),
                })
            };
            (0..columns).map(value).collect()
        };
        let rows = statement.query_map([], row).unwrap();
        rows.collect::<Result<_, _>>().unwrap()
    }

    fn observations(&self) -> Vec<Vec<Value>> {
        self.rows("SELECT * FROM skill_observations ORDER BY id")
    }

    fn generation(&self) -> i64 {
        let query = "SELECT value FROM usage_store_metadata WHERE key = 'generation'";
        self.reader.query_row(query, [], |row| row.get(0)).unwrap()
    }
}

fn compare(steps: &str) {
    let steps: Vec<Step> = serde_json::from_str(steps).unwrap();
    for answer in [json!(true), json!(false), json!(1)] {
        assert!(steps.iter().any(|step| step.answer == answer), "no step gives {answer}");
    }
    let mut store = Store::new();
    for (index, step) in steps.into_iter().enumerate() {
        let answer = match step.evidence {
            None => json!(retain_exposures(&mut store.writer, step.now).unwrap()),
            Some(evidence) => {
                let mut gathering = SkillGathering::of_at_most(step.most, step.now.into());
                evidence.observations.into_iter().for_each(|found| gathering.add(found));
                let missed = |(rejected, is_cut)| Missed { rejected, is_cut };
                let evidence = gathering.finish(missed(evidence.invocations), missed(evidence.exposures));
                let recorded = record_skills(
                    &mut store.writer,
                    &step.machine_id,
                    &step.harness_key,
                    &evidence,
                    step.now,
                );
                json!(recorded.unwrap())
            }
        };
        assert_eq!(answer, step.answer, "step {index}");
        assert_eq!(store.observations(), step.observations, "after step {index}");
        let passes = "SELECT * FROM skill_observation_collection_state ORDER BY machine_id, harness_key";
        assert_eq!(store.rows(passes), step.passes, "after step {index}");
        assert_eq!(store.generation(), step.generation, "after step {index}");
    }
}

#[test]
fn observations_become_the_rows_the_typescript_store_makes() {
    compare(include_str!("../../tests/golden/skills.json"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_observations_become_the_rows_the_typescript_store_makes() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-skills.js");
    let home = TempDir::new().unwrap();
    let made = Command::new("bun")
        .arg(generator)
        .args([&seed, "600"])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    compare(std::str::from_utf8(&made.stdout).unwrap());
}

/// Of the first day of 2025.
fn evidence(tier: Tier, count: usize) -> SkillEvidence {
    let mut gathering = SkillGathering::at(DAY.parse::<Timestamp>().unwrap().into());
    for index in 0..count {
        let sighting = Sighting {
            session_id: "session",
            tier,
            key: &format!("key-{index}"),
            skill: "deploy",
            at: DAY.parse::<Timestamp>().unwrap().into(),
            project_path: None,
            resolved_path: None,
            has_arguments: None,
            has_succeeded: None,
        };
        gathering.add(sighting.observation().unwrap());
    }
    gathering.finish(Missed::default(), Missed::default())
}

#[test]
fn what_is_too_old_is_deleted_in_batches() {
    for count in [0, 2, 3, 7] {
        let mut store = Store::new();
        let now = DAY.parse().unwrap();
        for found in [evidence(Tier::Exposed, count), evidence(Tier::Inferred, 1)] {
            record_skills(&mut store.writer, "machine", "codex", &found, now).unwrap();
        }
        let later = "2026-12-01T00:00:00Z".parse().unwrap();
        assert_eq!(retain_in_batches(&mut store.writer, later, 3).unwrap(), count);
        assert_eq!(store.observations().len(), 1);
    }
}

#[test]
fn an_exposure_stays_for_400_days() {
    let mut store = Store::new();
    let now = DAY.parse::<Timestamp>().unwrap();
    record_skills(&mut store.writer, "machine", "codex", &evidence(Tier::Exposed, 1), now).unwrap();
    let last = now.checked_add(EXPOSURE_RETENTION).unwrap();
    assert_eq!(retain_exposures(&mut store.writer, last).unwrap(), 0);
    let later = last.checked_add(SignedDuration::from_millis(1)).unwrap();
    assert_eq!(retain_exposures(&mut store.writer, later).unwrap(), 1);
}

#[test]
fn a_clock_from_before_1970_deletes_nothing() {
    let mut store = Store::new();
    let refused = retain_exposures(&mut store.writer, "1969-12-31T23:59:59Z".parse().unwrap()).unwrap_err();
    assert_eq!(refused.reason(), StoreErrorReason::InvalidInput);
    assert_eq!(retain_exposures(&mut store.writer, Timestamp::UNIX_EPOCH).unwrap(), 0);
}
