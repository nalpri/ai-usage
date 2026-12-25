//! What is collected from the databases of Cursor, held to what the TypeScript application collects from the same ones.
//! `tests/golden/make-cursor-homes.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

mod databases;

use std::path::{Path, PathBuf};

use ai_usage_domain::instant::Instant;
use ai_usage_sources::cursor_sessions::{CursorPlaces, collect};
use databases::{Collected, Harness, assert_others_agree, differences};
use serde_json::json;
use tokio_util::sync::CancellationToken;

const CURSOR: Harness = Harness {
    collect: collected,
    beside,
};

fn collected(home: &Path, now: Instant) -> Collected {
    let found = collect(&CursorPlaces::below(home), now, &CancellationToken::new()).unwrap();
    let warnings = found.warnings.iter();
    let warnings = warnings.map(|warning| json!([warning.operation, warning.rejected_records]));
    Collected {
        row_count: found.row_count(),
        // The engine retires none, which its own tests hold it to.
        retired: None,
        warnings: warnings.collect(),
        rows: found.flatten().collect(),
    }
}

/// The directory of its own database, and one for each folder that it opened.
fn beside(home: &Path) -> Vec<PathBuf> {
    let CursorPlaces {
        conversations, folders, ..
    } = CursorPlaces::below(home);
    let entries = folders.iter().filter_map(|folders| folders.read_dir().ok());
    let folders = entries.flatten().map(|entry| entry.unwrap().path());
    let own = conversations
        .iter()
        .filter_map(|path| path.parent().map(Path::to_path_buf));
    own.chain(folders).collect()
}

#[test]
fn the_homes_that_are_kept_are_collected_as_the_typescript_application_does() {
    let differences = differences(&CURSOR, include_str!("golden/cursor-homes.json"));
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_homes_are_collected_as_the_typescript_application_does() {
    assert_others_agree(&CURSOR, "make-cursor-homes.js");
}
