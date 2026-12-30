//! Replay the rows the TypeScript writer stored, including the ones the reader refuses.
#![allow(clippy::unwrap_used, reason = "a broken fixture fails the test")]

use std::path::Path;
use std::process::Command;

use ai_usage_domain::text_order::TextOrder;
use ai_usage_platform::clock::Clock;
use ai_usage_reports::skills::{Inventory, dataset, join};
use ai_usage_store::StoreSnapshot;
use ai_usage_store::skills::{Query, page};
use ai_usage_store_writer::StoreWriter;
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::Value;
use tempfile::TempDir;

#[derive(Deserialize)]
struct Example {
    sql: String,
    inventory: Inventory,
    answers: Vec<Answer>,
}

#[derive(Deserialize)]
struct Answer {
    query: Value,
    page: String,
    dataset: String,
    joined: String,
}

/// Whether TypeScript came to each verdict, with nothing in doubt: also to the two that offer to remove a Skill.
fn reach_every_verdict(examples: &[Example]) {
    let answers = examples.iter().flat_map(|example| &example.answers);
    let skills: Vec<Value> = answers
        .flat_map(|answer| {
            let joined: Value = serde_json::from_str(&answer.joined).unwrap();
            joined["skills"].as_array().unwrap().clone()
        })
        .collect();
    for (verdict, is_candidate) in [
        ("invoked", false),
        ("invoked-unmanaged", false),
        ("offered-only", true),
        ("never-observed", true),
    ] {
        let is_it = |skill: &Value| {
            skill["verdict"] == verdict
                && skill["deletionCandidate"] == is_candidate
                && skill["verdictProvisional"] == false
        };
        assert!(skills.iter().any(is_it), "nothing is {verdict} for certain");
    }
}

fn store_of(home: &TempDir, sql: &str) -> StoreSnapshot {
    let path = home.path().join("usage-store.sqlite");
    let mut writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
    writer.transaction("fixture", |db| Ok(db.execute_batch(sql)?)).unwrap();
    StoreSnapshot::open(&path).unwrap()
}

fn compare(text: &[u8]) {
    let examples: Vec<Example> = serde_json::from_slice(text).unwrap();
    reach_every_verdict(&examples);
    let order = TextOrder::new().unwrap();
    for (index, example) in examples.into_iter().enumerate() {
        let home = TempDir::new().unwrap();
        let snapshot = store_of(&home, &example.sql);
        for answer in example.answers {
            let query = serde_json::from_value(answer.query.clone()).unwrap();
            let read = serde_json::from_value(answer.query.clone()).unwrap();
            let rows = page(&snapshot, &query, &TimeZone::UTC).unwrap();
            let data = dataset(&snapshot, &read, &TimeZone::UTC).unwrap();
            let response = join(&data, &example.inventory, &order).unwrap();
            for (stage, actual, expected) in [
                ("page", serde_json::to_string(&rows), answer.page),
                ("dataset", serde_json::to_string(&data), answer.dataset),
                ("join", serde_json::to_string(&response), answer.joined),
            ] {
                assert_eq!(actual.unwrap(), expected, "{stage} in store {index}, {}", answer.query);
            }
        }
    }
}

#[test]
fn the_page_dataset_and_join_match_typescript_byte_for_byte() {
    compare(include_bytes!("golden/skills.json"));
}

/// No application writes such a count. TypeScript takes most of them for none, and offers a Skill for removal that somebody
/// may use.
#[test]
fn a_count_that_is_no_number_may_hide_a_loss() {
    let recorded = include_str!("golden/skills.json");
    for count in ["'none'", "'0x1'", "x'00'"] {
        let [half, count] = ["0.5", count].map(|count| format!("SET invocation_rejected={count}\""));
        assert!(recorded.contains(&half));
        compare(recorded.replace(&half, &count).as_bytes());
    }
}

/// No application writes a machine that is no text. It is like no other one, and its pass vouches for nothing.
#[test]
fn a_machine_that_nobody_can_name_proves_nothing() {
    let one_use_and_its_pass =
        "INSERT INTO skill_observations VALUES(1,'claude','alpha','exposed','one','session','0-0',
            '2026-02-01T10:00:00.000Z',NULL,NULL,0,NULL,'2026-02-01T10:00:00.000Z','2026-02-01T10:00:00.000Z');
        INSERT INTO skill_observation_collection_state VALUES('one','claude',0,0,0,0,'2026-02-01T10:00:00.000Z');";
    for (of_the_use, of_the_pass, is_missing) in [
        ("'one'", "'one'", false),
        ("x'01'", "'one'", true),
        ("'one'", "x'01'", true),
        ("x'01'", "x'01'", true),
        ("x'01'", "''", true),
        ("''", "x'01'", true),
    ] {
        let home = TempDir::new().unwrap();
        let sql = format!(
            "{one_use_and_its_pass}
            UPDATE skill_observations SET machine_id={of_the_use};
            UPDATE skill_observation_collection_state SET machine_id={of_the_pass};"
        );
        let page = page(&store_of(&home, &sql), &Query::default(), &TimeZone::UTC).unwrap();
        assert_eq!(page.observations.len(), 1);
        assert_eq!(
            page.producer_completeness_missing, is_missing,
            "{of_the_use} {of_the_pass}"
        );
    }
}

#[test]
#[ignore = "needs Bun and the TypeScript dependencies"]
fn other_stores_and_inventories_match_typescript() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    let homes = std::env::var("HOMES").unwrap_or_else(|_| "100".to_owned());
    eprintln!("SEED={seed} HOMES={homes}");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-skills.js");
    let home = TempDir::new().unwrap();
    let made = Command::new("bun")
        .arg(generator)
        .args([&seed, &homes])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    compare(&made.stdout);
}
