//! What the reference says of files that other machines exported. See `tests/golden/make-files.js`.

use std::collections::BTreeMap;
use std::fs::{create_dir, write};
use std::os::unix::fs::symlink;

use jiff::Timestamp;
use serde::Deserialize;

use super::content::Content;
use super::published::{Answer, assert_same_answers, make};
use super::{homes_of, private_place};

#[derive(Deserialize)]
struct Golden {
    answers: Vec<Answer>,
    files: BTreeMap<String, File>,
    many: Many,
    now: Timestamp,
    /// `None` where no store was ever made.
    stores: BTreeMap<String, Option<Content>>,
}

/// Files with so many copies of one Session, and what was said of each of them.
#[derive(Deserialize)]
struct Many {
    answers: Vec<Answer>,
    copies: Vec<usize>,
    row: String,
    /// With one of them.
    snapshot: String,
}

/// What is at a path.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum File {
    Bytes(Vec<u8>),
    Directory,
    Link(String),
    Text(String),
}

fn golden() -> Golden {
    serde_json::from_str(include_str!("../../tests/golden/files.json")).unwrap()
}

#[test]
fn a_file_has_50_000_sessions_at_most() {
    let Golden { many, now, .. } = golden();
    let place = private_place();
    let homes = BTreeMap::from([("missing".to_owned(), place.path().to_owned())]);
    for (copies, answer) in many.copies.iter().zip(&many.answers) {
        let rows = vec![many.row.as_str(); *copies].join(",");
        write(place.path().join("many.json"), many.snapshot.replace(&many.row, &rows)).unwrap();
        assert_same_answers(std::slice::from_ref(answer), &homes, now);
    }
}

#[test]
fn files_of_other_machines_are_read_as_the_reference_reads_them() {
    let golden = golden();
    let place = private_place();
    let homes = homes_of(place.path(), golden.stores, |database, content: Content| {
        make(database, &content, golden.now);
    });
    for home in homes.values() {
        for (name, file) in &golden.files {
            let path = home.join(name);
            match file {
                File::Bytes(bytes) => write(path, bytes).unwrap(),
                File::Directory => create_dir(path).unwrap(),
                File::Link(to) => symlink(to, path).unwrap(),
                File::Text(text) => write(path, text).unwrap(),
            }
        }
    }
    assert_same_answers(&golden.answers, &homes, golden.now);
}
