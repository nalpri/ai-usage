//! What the reference says of files that other machines exported. See `tests/golden/make-files.js`.

use std::collections::BTreeMap;
use std::fs::{create_dir, write};
use std::os::unix::fs::symlink;

use jiff::Timestamp;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use super::{private_place, program_at, run};

#[derive(Deserialize)]
struct Golden {
    answers: Vec<Answer>,
    files: BTreeMap<String, Content>,
    now: Timestamp,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Content {
    Bytes(Vec<u8>),
    Directory,
    Link(String),
    Text(String),
}

#[derive(Deserialize)]
struct Answer {
    arguments: Vec<String>,
    code: u8,
    stderr: String,
    stdout: String,
}

#[test]
fn files_of_other_machines_are_read_as_the_reference_reads_them() {
    let golden: Golden = serde_json::from_str(include_str!("../../tests/golden/files.json")).unwrap();
    let place = private_place();
    for (name, content) in golden.files {
        let file = place.path().join(name);
        match content {
            Content::Bytes(bytes) => write(file, bytes).unwrap(),
            Content::Directory => create_dir(file).unwrap(),
            Content::Link(to) => symlink(to, file).unwrap(),
            Content::Text(text) => write(file, text).unwrap(),
        }
    }
    let home = place.path().to_str().unwrap();
    let cancelled = CancellationToken::new();
    let program = program_at(place.path(), golden.now, "UTC", &cancelled);
    let runtime = tokio::runtime::Runtime::new().unwrap();
    for answer in golden.answers {
        let words = answer.arguments.iter().map(|word| word.replace("<home>", home));
        let (code, [stdout, stderr]) = runtime.block_on(run(&program, &words.collect::<Vec<_>>()));
        assert_eq!(
            (code, stdout, stderr.replace(home, "<home>")),
            (answer.code, answer.stdout, answer.stderr),
            "{:?}",
            answer.arguments
        );
    }
}
