//! What the reference published in synthetic stores, and what it answered beside them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use ai_usage_store_writer::StoreWriter;
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use super::{Clock, private_directory, program_at, run};

/// What a store holds beside its tables.
#[derive(Deserialize)]
pub(super) struct Content {
    statements: Vec<String>,
    version: i64,
}

#[derive(Deserialize)]
pub(super) struct Answer {
    /// `<home>` stands for the home of the store.
    arguments: Vec<String>,
    code: u8,
    stderr: String,
    stdout: String,
    store: String,
    zone: String,
}

pub(super) fn make(database: &Path, content: &Content, now: Timestamp) {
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

/// Gives every line to this program as well, and shows each answer that is another one.
pub(super) fn assert_same_answers(answers: &[Answer], homes: &BTreeMap<String, PathBuf>, now: Timestamp) {
    let cancelled = CancellationToken::new();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let mut different = Vec::new();
    for answer in answers {
        let home = &homes[&answer.store];
        let program = program_at(home, now, &answer.zone, &cancelled);
        let home = home.to_str().unwrap();
        let words = answer.arguments.iter().map(|word| word.replace("<home>", home));
        let (code, [stdout, stderr]) = runtime.block_on(run(&program, &words.collect::<Vec<_>>()));
        let stderr = stderr.replace(home, "<home>");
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
        answers.len(),
        different.join("\n\n")
    );
}
