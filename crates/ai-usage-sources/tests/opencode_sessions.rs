//! What is collected from the databases of OpenCode, held to what the TypeScript application collects from the same ones.
//! `tests/golden/make-opencode-homes.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

mod databases;

use std::path::{Path, PathBuf};

use ai_usage_domain::instant::Instant;
use ai_usage_sources::opencode_sessions::{OpencodePlaces, collect};
use databases::{Collected, Harness, assert_others_agree, differences};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

const OPENCODE: Harness = Harness {
    collect: collected,
    beside,
};

fn collected(home: &Path, now: Instant, _: &Value) -> Collected {
    let mut found = collect(&OpencodePlaces::below(home), now, &CancellationToken::new()).unwrap();
    let warnings = found.warnings.iter().map(|warning| {
        let types = warning.detail.strip_prefix("of types that are not known: ");
        json!([warning.operation, warning.rejected_records, types.unwrap_or_default()])
    });
    Collected {
        row_count: found.row_count(),
        retired: Some(std::mem::take(&mut found.retired_session_ids)),
        warnings: warnings.collect(),
        rows: found.flatten().collect(),
        told: Value::Null,
    }
}

fn beside(home: &Path) -> Vec<PathBuf> {
    let databases = OpencodePlaces::below(home).live;
    let directories = databases.iter().filter_map(|path| path.parent());
    directories.map(Path::to_path_buf).collect()
}

#[test]
fn the_homes_that_are_kept_are_collected_as_the_typescript_application_does() {
    let differences = differences(&OPENCODE, include_str!("golden/opencode-homes.json"));
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_homes_are_collected_as_the_typescript_application_does() {
    assert_others_agree(&OPENCODE, "make-opencode-homes.js");
}
