//! The seam as the harness calls it, and the point where it interrupts an import.
//!
//! `cargo test --package ai-usage-seams --all-features`: without the `verification` feature there is no seam to test.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::io::Write as _;
use std::os::unix::process::ExitStatusExt as _;
use std::path::Path;
use std::process::{Command, Output, Stdio};

use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreSnapshot;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaCursorUpdate, QuotaItem, QuotaSourceKey, import_batch};
use jiff::Timestamp;
use serde_json::{Value, json};
use tempfile::TempDir;

const INTERRUPTED_STORE: &str = "SEAMS_TEST_INTERRUPTED_STORE";
const SIGKILL: i32 = 9;

fn observation() -> Value {
    json!({
        "accountScope": null, "machineId": "machine-one", "machineLabel": null, "plan": null, "windows": [],
        "observedAt": "2026-07-15T10:00:00.000Z", "providerGeneratedAt": null, "providerKey": "codex",
        "providerLabel": "Codex", "source": { "confidence": "authoritative", "key": "codex-app-server", "mode": "poll" },
        "state": "ok",
    })
}

fn call(arguments: &[&str], input: &str) -> Output {
    let mut seam = Command::new(env!("CARGO_BIN_EXE_ai-usage-seams"))
        .args(arguments)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // A seam that reads nothing may be gone already.
    let _is_read = seam.stdin.take().unwrap().write_all(input.as_bytes());
    seam.wait_with_output().unwrap()
}

fn import(store: &Path, items: &Value) -> String {
    let input = json!({ "dbPath": store, "importedAt": "2026-07-15T12:00:00.000Z", "items": items });
    let output = call(&["import-quota"], &input.to_string());
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn the_answer_is_the_line_of_the_reference() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    let item = json!({ "observation": observation(), "sourceEventKey": "one" });
    assert_eq!(
        import(&store, &json!([item, item])),
        "{\"coalesced\":0,\"inserted\":1,\"unchanged\":1}\n"
    );
    assert_eq!(
        import(&store, &json!([{ "observation": { "windows": [] } }])),
        format!(
            "{{\"failure\":\"UsageStoreError: importProviderQuotaBatch {}: Provider quota observation failed strict \
             validation\"}}\n",
            store.display()
        )
    );
}

/// The bytes are those of the TypeScript store.
#[test]
fn a_text_cut_inside_a_character_is_stored_with_the_replacement_character() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    let mut cut = observation();
    cut["plan"] = "PLAN".into();
    cut["windows"] = json!([{
        "blocked": false, "group": null, "id": "ID", "label": "5h", "limitSeconds": null, "remainingPercent": null,
        "resetsAt": null, "scope": "global", "usedPercent": 20,
    }]);
    // The path is not in this text: its random letters can be those that are replaced.
    let cut = cut.to_string().replace("PLAN", r"pro \ud83d").replace("ID", r"\ud800");
    let input = format!(
        r#"{{"dbPath":{},"importedAt":"2026-07-15T12:00:00.000Z","items":[{{"observation":{cut}}}]}}"#,
        json!(store)
    );
    let output = call(&["import-quota"], &input);
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        "{\"coalesced\":0,\"inserted\":1,\"unchanged\":0}\n"
    );
    let stored: (Vec<u8>, Vec<u8>) = StoreSnapshot::open(&store)
        .unwrap()
        .read("stored", |connection| {
            Ok(connection.query_row(
                "SELECT CAST(plan AS BLOB), CAST(provider_window_id AS BLOB)
                 FROM provider_quota_observations JOIN provider_quota_windows ON observation_id = id",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(stored, (b"pro \xef\xbf\xbd".to_vec(), b"\xef\xbf\xbd".to_vec()));
}

/// The words and the empty store of the reference.
#[test]
fn a_number_out_of_range_refuses_the_batch() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    for (member, others) in [
        (r#""limitSeconds":1e400"#, r#""usedPercent":20"#),
        (r#""usedPercent":-1e400"#, r#""limitSeconds":null"#),
    ] {
        let mut out_of_range = observation();
        out_of_range["windows"] = json!(["WINDOW"]);
        let window = format!(
            r#"{{"blocked":false,"group":null,"id":"weekly","label":"7d","remainingPercent":null,"resetsAt":null,"scope":"global",{member},{others}}}"#
        );
        let items = json!([{ "observation": observation() }, { "observation": out_of_range }]);
        let input = json!({ "dbPath": store, "importedAt": "2026-07-15T12:00:00.000Z", "items": items })
            .to_string()
            .replace(r#""WINDOW""#, &window);
        let output = call(&["import-quota"], &input);
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            format!(
                "{{\"failure\":\"UsageStoreError: importProviderQuotaBatch {}: Provider quota observation failed strict \
                 validation\"}}\n",
                store.display()
            )
        );
    }
    let stored: i64 = StoreSnapshot::open(&store)
        .unwrap()
        .read("count", |connection| {
            Ok(connection.query_row("SELECT COUNT(*) FROM provider_quota_observations", [], |row| row.get(0))?)
        })
        .unwrap();
    assert_eq!(stored, 0);
}

#[test]
fn a_seam_that_cannot_be_reached_answers_nothing() {
    for (arguments, input, code) in [
        (&["import-quota"][..], "{}", 1),
        (&["plot"][..], "{}", 64),
        (&[][..], "", 64),
        (&["import-quota", "twice"][..], "{}", 64),
    ] {
        let output = call(arguments, input);
        assert_eq!(output.status.code(), Some(code), "{arguments:?}");
        assert!(output.stdout.is_empty());
        assert!(!output.stderr.is_empty());
    }
}

/// One reading of a file, with how far the file was read.
fn file_batch() -> QuotaBatch {
    QuotaBatch {
        items: vec![QuotaItem {
            observation: observation().into(),
            source_event_key: Some("line-1".to_owned()),
        }],
        cursors: vec![QuotaCursorUpdate {
            source: QuotaSourceKey {
                provider_key: "codex".to_owned(),
                machine_id: "machine-one".to_owned(),
                source_key: "codex-app-server".to_owned(),
            },
            cursor_key: "file".to_owned(),
            cursor: json!({ "offset": 120 }),
        }],
        imported_at: Timestamp::UNIX_EPOCH,
    }
}

/// Does its work only in the process that [`an_import_killed_before_its_commit_left_nothing`] starts.
#[test]
fn interrupted_import() {
    if let Some(store) = std::env::var_os(INTERRUPTED_STORE) {
        import_batch(
            &mut StoreWriter::open(Path::new(&store), &Clock::from_environment().unwrap()).unwrap(),
            &file_batch(),
        )
        .unwrap();
    }
}

#[test]
fn an_import_killed_before_its_commit_left_nothing() {
    let directory = TempDir::new().unwrap();
    let store = directory.path().join("usage-store.sqlite");
    let killed = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "interrupted_import", "--nocapture"])
        .env(INTERRUPTED_STORE, &store)
        .env("VERIFICATION_INTERRUPTION", "quota-import")
        .output()
        .unwrap();
    assert_eq!(killed.status.signal(), Some(SIGKILL));
    let stderr = String::from_utf8(killed.stderr).unwrap();
    assert!(
        stderr.contains("interrupted at quota-import, transaction open: true\n"),
        "{stderr}"
    );

    let counts = || {
        StoreSnapshot::open(&store)
            .unwrap()
            .read("counts", |connection| {
                ["observations", "source_events", "source_state"]
                    .into_iter()
                    .map(|table| {
                        let count = format!("SELECT COUNT(*) FROM provider_quota_{table}");
                        Ok(connection.query_row(&count, [], |row| row.get(0))?)
                    })
                    .collect::<Result<Vec<i64>, _>>()
            })
            .unwrap()
    };
    assert_eq!(counts(), [0, 0, 0]);
    let mut writer = StoreWriter::open(&store, &Clock::from_environment().unwrap()).unwrap();
    assert_eq!(import_batch(&mut writer, &file_batch()).unwrap().inserted, 1);
    assert_eq!(counts(), [1, 1, 1]);
    assert_eq!(import_batch(&mut writer, &file_batch()).unwrap().unchanged, 1);
    assert_eq!(counts(), [1, 1, 1]);
}
