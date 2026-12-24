//! What the reference published in synthetic stores, and what it answered beside them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use jiff::Timestamp;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use super::content;
use super::content::Content;
use super::{Clock, private_directory, program_at, run};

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
    content::make(database, content, &Clock::frozen(now));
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
