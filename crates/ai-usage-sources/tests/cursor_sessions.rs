//! What is collected from the databases of Cursor and from the exports of its usage, held to what the TypeScript
//! application collects from the same ones. `tests/golden/make-cursor-homes.js` and `make-cursor-exports.js` write the
//! expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

mod databases;

use std::path::{Path, PathBuf};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output;
use ai_usage_domain::source_turn::{HeldRow, SourceTurn};
use ai_usage_domain::usage_row::{TokenCounts, UsageRow};
use ai_usage_sources::cursor_sessions::{CursorExports, CursorPlaces, ReconcileRules, collect};
use databases::{Collected, Harness, assert_others_agree, differences, stored};
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

const CURSOR: Harness = Harness {
    collect: collected,
    beside,
};
const EXPORTS: Harness = Harness {
    collect: collected_with_exports,
    beside,
};

fn collected(home: &Path, now: Instant, _: &Value) -> Collected {
    let collected = of_exports(home, now, &CursorExports::default());
    assert_eq!(collected.told, json!({"reproduced": [], "turns": null}));
    Collected {
        told: Value::Null,
        ..collected
    }
}

/// The settings, as the TypeScript application calls them.
#[derive(Deserialize)]
struct Asked {
    directory: Option<String>,
    #[serde(default)]
    files: Vec<String>,
    user: Option<String>,
    rules: Option<Rules>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rules {
    cluster_gap_ms: u64,
    max_session_span_ms: u64,
    reconcile_window_ms: u64,
}

fn collected_with_exports(home: &Path, now: Instant, asked: &Value) -> Collected {
    let asked = Asked::deserialize(asked).unwrap();
    let placed = |name: &String| PathBuf::from(name.replace("{home}", home.to_str().unwrap()));
    let exports = CursorExports {
        files: asked.files.iter().map(placed).collect(),
        directory: asked.directory.as_ref().map(placed),
        user: asked.user,
        rules: asked
            .rules
            .map_or_else(ReconcileRules::default, |rules| ReconcileRules {
                gap_ms: rules.cluster_gap_ms,
                longest_session_ms: rules.max_session_span_ms,
                lead_ms: rules.reconcile_window_ms,
            }),
    };
    of_exports(home, now, &exports)
}

fn of_exports(home: &Path, now: Instant, exports: &CursorExports) -> Collected {
    // A date without a zone is one of the machine.
    let zone = TimeZone::get("Europe/Paris").unwrap();
    let places = CursorPlaces::below(home);
    let mut found = collect(&places, exports, &zone, now, &CancellationToken::new()).unwrap();
    let digest = |row: UsageRow| stored(row, home.to_str().unwrap()).content_hash().to_owned();
    let reproduced: Vec<Value> = std::mem::take(&mut found.reproduced)
        .into_iter()
        .map(|reproduced| json!([digest(reproduced.row), digest(reproduced.held_by)]))
        .collect();
    let warnings = found.warnings.iter();
    let warnings = warnings.map(|warning| json!([warning.operation, warning.rejected_records]));
    let warnings = warnings.collect();
    let (row_count, rules) = (found.row_count(), found.turns);
    let (rows, turns): (Vec<_>, Vec<_>) = found.flatten().map(|HeldRow { row, turns }| (row, turns)).unzip();
    let turns = turns.iter().map(|turns| turns.iter().map(members).collect());
    let turns = rules.map(|rules| {
        json!({
            "held": turns.collect::<Vec<Vec<_>>>(),
            "keyVersion": rules.key_version,
            "leadMs": rules.lead_ms,
        })
    });
    Collected {
        row_count,
        rows,
        // The engine retires none, which its own tests hold it to.
        retired: None,
        warnings,
        told: json!({"reproduced": reproduced, "turns": turns}),
    }
}

/// As the TypeScript application writes them, where a whole price has no decimals.
fn members(turn: &SourceTurn) -> String {
    let TokenCounts {
        input,
        output,
        cache_read,
        cache_write,
    } = turn.tokens;
    let tokens = (input, output, cache_read, cache_write);
    let members = (turn.key.to_string(), turn.at.ms(), &turn.model, tokens);
    let costs = [turn.cost_actual, turn.cost_quota];
    json_output::to_string(&(members, costs)).unwrap()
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
fn the_exports_that_are_kept_are_collected_as_the_typescript_application_does() {
    let differences = differences(&EXPORTS, include_str!("golden/cursor-exports.json"));
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

/// As the TypeScript application leaves them out, whose store remembers no more of one row either.
#[test]
fn a_session_with_too_many_requests_is_kept_without_them() {
    let home = tempfile::tempdir().unwrap();
    let export = home.path().join("export.csv");
    let columns = "Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost";
    let now = Instant::from_ms(1_800_000_000_000).unwrap();
    for (requests, held, warnings) in [
        (65_536, 65_536, json!([])),
        (65_537, 0, json!([["cursorCsv.sourceTurnsSkipped", 1]])),
    ] {
        let request = |second: i64| {
            let at = Instant::from_ms(1_780_000_000_000 + second * 1000).unwrap();
            format!("{at},one,Included,gpt-5,0,1,0,0,0\n")
        };
        let made: String = (0..).take(requests).map(request).collect();
        std::fs::write(&export, format!("{columns}\n{made}")).unwrap();
        let exports = CursorExports {
            files: vec![export.clone()],
            ..CursorExports::default()
        };
        let collected = of_exports(home.path(), now, &exports);
        assert_eq!(collected.rows.len(), 1);
        assert_eq!(collected.rows[0].turns, u64::try_from(requests).unwrap());
        assert_eq!(collected.told["turns"]["held"][0].as_array().unwrap().len(), held);
        assert_eq!(json!(collected.warnings), warnings);
    }
}

/// One export that cannot be read takes all Sessions of Cursor away, also those of the others.
#[cfg(target_os = "linux")]
#[test]
fn an_export_is_read_in_a_directory_that_cannot_be_listed() {
    use std::fs::{Permissions, create_dir, set_permissions, write};
    use std::os::unix::fs::PermissionsExt as _;

    // Whom nothing is closed to cannot tell the difference.
    if rustix::process::geteuid().is_root() {
        return;
    }
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().join("closed");
    create_dir(&directory).unwrap();
    let export = directory.join("export.csv");
    write(
        &export,
        "Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost\n\
         2026-05-01T10:00:00.000Z,one,Included,gpt-5,0,40,0,2,0.01\n",
    )
    .unwrap();
    set_permissions(&directory, Permissions::from_mode(0o100)).unwrap();
    let is_listed = directory.read_dir().is_ok();
    let exports = CursorExports {
        files: vec![export],
        ..CursorExports::default()
    };
    let collected = of_exports(home.path(), Instant::from_ms(1_800_000_000_000).unwrap(), &exports);
    set_permissions(&directory, Permissions::from_mode(0o700)).unwrap();
    assert!(!is_listed);
    assert_eq!((collected.rows.len(), json!(collected.warnings)), (1, json!([])));
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_homes_are_collected_as_the_typescript_application_does() {
    assert_others_agree(&CURSOR, "make-cursor-homes.js");
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_exports_are_collected_as_the_typescript_application_does() {
    assert_others_agree(&EXPORTS, "make-cursor-exports.js");
}
