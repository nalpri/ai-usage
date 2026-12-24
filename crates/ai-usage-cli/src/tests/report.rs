//! The answers of the reference to `report --stored`. See `tests/golden/make-report.js`.

use std::collections::BTreeMap;
use std::path::Path;

use ai_usage_store_writer::StoreWriter;
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use super::{Clock, homes_of, private_directory, private_place, program_at, run};

#[derive(Deserialize)]
struct Golden {
    answers: Vec<Answer>,
    now: Timestamp,
    /// `None` where no store was ever made.
    stores: BTreeMap<String, Option<Content>>,
}

/// What a store holds beside its tables.
#[derive(Deserialize)]
struct Content {
    statements: Vec<String>,
    version: i64,
}

#[derive(Deserialize)]
struct Answer {
    arguments: Vec<String>,
    code: u8,
    stderr: String,
    stdout: String,
    store: String,
    zone: String,
}

fn make(database: &Path, content: &Content, now: Timestamp) {
    private_directory(database.parent().unwrap());
    drop(StoreWriter::open(database, &Clock::frozen(now)).unwrap());
    let mut store = Connection::open(database).unwrap();
    // A damaged store may lack what its rows belong to.
    store.pragma_update(None, "foreign_keys", false).unwrap();
    let writing = store.transaction().unwrap();
    for statement in &content.statements {
        writing.execute_batch(statement).unwrap();
    }
    writing.pragma_update(None, "user_version", content.version).unwrap();
    writing.commit().unwrap();
}

#[test]
fn stored_reports_are_shown_as_the_reference_shows_them() {
    let golden: Golden = serde_json::from_str(include_str!("../../tests/golden/report.json")).unwrap();
    let place = private_place();
    let homes = homes_of(place.path(), golden.stores, |database, content: Content| {
        make(database, &content, golden.now);
    });
    let cancelled = CancellationToken::new();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let mut different = Vec::new();
    for answer in &golden.answers {
        let home = &homes[&answer.store];
        let program = program_at(home, golden.now, &answer.zone, &cancelled);
        let (code, [stdout, stderr]) = runtime.block_on(run(&program, &answer.arguments));
        let stderr = stderr.replace(home.to_str().unwrap(), "<home>");
        if (code, &stdout, &stderr) != (answer.code, &answer.stdout, &answer.stderr) {
            different.push(format!(
                "{:?} on `{}`: {code}\n{stdout}{stderr}\ninstead of {}\n{}{}",
                answer.arguments, answer.store, answer.code, answer.stdout, answer.stderr
            ));
        }
    }
    assert!(
        different.is_empty(),
        "{} of {} answers are different.\n\n{}",
        different.len(),
        golden.answers.len(),
        different.join("\n\n")
    );
}
