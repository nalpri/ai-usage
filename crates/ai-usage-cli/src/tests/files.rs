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
    now: Timestamp,
    /// `None` where no store was ever made.
    stores: BTreeMap<String, Option<Content>>,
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

#[test]
fn files_of_other_machines_are_read_as_the_reference_reads_them() {
    let golden: Golden = serde_json::from_str(include_str!("../../tests/golden/files.json")).unwrap();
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
