//! An engine that takes in the files of other machines.
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests below")]

mod handed;
mod story;
mod support;

use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::Path;
use std::pin::pin;
use std::time::{Duration, Instant};

use ai_usage_control::error::ErrorCode;
use ai_usage_control::output::{MergeCounts, Output};
use ai_usage_domain::json_output::{canonical, sha256_hex};
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;
use futures_util::future::{Either, select};
use handed::{confirm, hand, inbox, preview};
use rusqlite::Connection;
use rustix::process::Signal;
use serde_json::{Value, json};
use support::{Engine, LONGEST, Machine};

const STORE: &str = "store/usage.sqlite";
/// In every text of a file that could say anything.
const MARK: &str = "whisper";
const KILLS: u32 = 24;
/// What Codex does. It gives no quota: one that is stored after a preview makes that preview stale, whenever it comes.
const CLIENT: &str = "exit 3";

/// The file of the other machine after `pass` readings of its Sessions.
fn file(sessions: usize, pass: u32) -> String {
    file_of(MARK, sessions, pass)
}

fn file_of(machine: &str, sessions: usize, pass: u32) -> String {
    let machine = RowMachine {
        id: machine.to_owned(),
        label: format!("{MARK} {pass}"),
    };
    let row = |session: usize| {
        let read = json!({
            "calls": pass, "costActual": null, "costApprox": 0.5, "costKnown": true, "date": null, "durationMs": null,
            "endDate": null, "harness": "Codex", "linesAdded": null, "linesDeleted": null, "model": MARK,
            "name": format!("{MARK} $(touch x)"), "project": MARK, "provider": "OpenAI",
            "source": {
                "harnessKey": "codex", "sourcePath": format!("/{MARK}"), "sourceSessionId": format!("{MARK}-{session}"),
            },
            "tokCr": 0, "tokCw": 0, "tokIn": 1, "tokOut": 0, "tools": 0, "turns": 1,
        });
        let row = UsageRow::from_stored(&read.to_string()).unwrap();
        let row = StoredRow::new(row, &machine, RowStatus::Active).unwrap();
        let mut row: Value = serde_json::from_str(&row.to_json().unwrap()).unwrap();
        for (name, count) in [
            ("rtkCommandCount", 1),
            ("rtkInputTokens", 1),
            ("rtkOutputTokens", 0),
            ("rtkSavedTokens", pass),
        ] {
            row[name] = count.into();
        }
        row.as_object_mut().unwrap().remove("contentHash");
        row["contentHash"] = sha256_hex(&canonical(&row)).into();
        row
    };
    let file = json!({
        "generatedAt": "2026-06-01T10:00:00.000Z",
        "machine": { "id": machine.id, "label": machine.label },
        "rows": (0..sessions).map(row).collect::<Vec<_>>(),
        "version": 3,
        "warnings": [{ "harness": "Codex", "message": MARK }],
    });
    file.to_string()
}

/// Which pass of the other machine the store is at: every row, all savings and the name of the machine are of the same.
fn pass_of(store: &Path, sessions: i64) -> u32 {
    let store = Connection::open(store).unwrap();
    let passes = "SELECT count(*), count(DISTINCT pass), COALESCE(max(pass), 0) FROM ";
    let of = |table: &str| -> (i64, i64, u32) {
        let read = |row: &rusqlite::Row<'_>| Ok((row.get(0)?, row.get(1)?, row.get(2)?));
        store.query_row(&format!("{passes} ({table})"), [], read).unwrap()
    };
    let rows = of("SELECT json_extract(row_json, '$.calls') AS pass FROM usage_rows");
    let names = of("SELECT CAST(substr(machine_label, 9) AS INTEGER) AS pass FROM usage_rows");
    let savings = of("SELECT json_extract(payload_json, '$.rtkSavedTokens') AS pass FROM usage_row_enrichments");
    assert_eq!((names, savings), (rows, rows));
    let whole = if rows.2 == 0 { (0, 0) } else { (sessions, 1) };
    assert_eq!((rows.0, rows.1), whole);
    let check: String = store.query_row("PRAGMA quick_check", [], |row| row.get(0)).unwrap();
    assert_eq!(check, "ok");
    rows.2
}

/// How many Sessions the report has that readers are given.
fn served(machine: &Machine) -> u64 {
    let store = Connection::open(machine.path(STORE)).unwrap();
    let current = "SELECT (SELECT count(*) FROM served_report_rows WHERE revision = current.revision)
                   FROM served_report_current AS current";
    store.query_row(current, [], |row| row.get(0)).unwrap()
}

/// Waits for the report of what a source found. It comes a moment after that source rests.
async fn published(machine: &Machine, sessions: u64) {
    let deadline = Instant::now() + LONGEST;
    loop {
        let state = machine.status().await.source_control.publication;
        let rests = !(state.dirty || state.pending_demand || state.queued || state.running);
        if rests && served(machine) == sessions {
            return;
        }
        assert!(Instant::now() < deadline, "{state:?}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn a_file_of_another_machine_is_previewed_and_taken_in_once() {
    let machine = Machine::new(CLIENT);
    let engine = machine.serve().await;
    let first = preview(&machine, hand(&machine, "one", file(3, 1))).await.unwrap();
    assert_eq!(pass_of(&machine.path(STORE), 3), 0);
    let expected = MergeCounts {
        deleted: 0,
        fleet_changed: true,
        inserted: 3,
        reactivated: 0,
        superseded: 0,
        unchanged: 0,
        updated: 0,
        warnings: 0,
    };
    assert_eq!((&first.result, first.rows, first.warning_count), (&expected, 3, 1));
    let second = preview(&machine, hand(&machine, "one", file(3, 2))).await.unwrap();

    let stale = Err((
        ErrorCode::PreviewStale.as_str().to_owned(),
        ErrorCode::PreviewStale.message().to_owned(),
    ));
    let take_in = async |pass, preview: &ai_usage_control::output::MergePreview| {
        let input = hand(&machine, "two", file(3, pass));
        let taken_in = confirm(&machine, input, &preview.confirmation_token, &preview.document_digest).await;
        assert!(!inbox(&machine, "two").exists());
        taken_in
    };
    // Another file than the one that was previewed.
    assert_eq!(take_in(2, &first).await, stale);
    assert_eq!(pass_of(&machine.path(STORE), 3), 0);
    assert_eq!(take_in(1, &first).await, Ok(Output::None));
    assert_eq!(served(&machine), 3);
    // The same again, and one that was previewed before the store changed.
    assert_eq!(take_in(1, &first).await, stale);
    assert_eq!(take_in(2, &second).await, stale);
    assert_eq!(pass_of(&machine.path(STORE), 3), 1);

    let nested = format!("{{\"{MARK}\":{}", "[".repeat(1_000));
    for (text, code) in [
        (nested.as_str(), ErrorCode::MergeInvalidJson),
        (&format!("[\"{MARK}\"]"), ErrorCode::MergeInvalidInput),
    ] {
        let refused = preview(&machine, hand(&machine, "three", text)).await.unwrap_err();
        assert_eq!(refused, (code.as_str().to_owned(), code.message().to_owned()));
    }
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0));
    assert!(!said.contains(MARK), "{said}");
    let events = story::lines(&machine);
    let of_merges = |line: &&String| line.contains("-merge\"");
    assert_eq!(events.iter().filter(of_merges).count(), 8);
    assert!(events.iter().all(|line| !line.contains(MARK)));
}

/// The identity of a machine is a number that says nothing of its owner. Another file can have any text there.
#[tokio::test]
async fn the_log_has_the_identity_of_another_machine_only_when_it_is_one() {
    let machine = Machine::new(CLIENT);
    let engine = machine.serve().await;
    let one = "20000000-0000-4000-8000-00000000000a";
    let others = [
        "desk-of-person",
        "20000000-0000-4000-8000-00000000000a-person",
        "20000000-0000-4000-8000-00000000000g",
        "200000000000400080000000000000000000",
    ];
    for id in std::iter::once(one).chain(others) {
        let text = file_of(id, 1, 1);
        let previewed = preview(&machine, hand(&machine, "one", &text)).await.unwrap();
        let (token, digest) = (&previewed.confirmation_token, &previewed.document_digest);
        let taken_in = confirm(&machine, hand(&machine, "one", &text), token, digest).await;
        assert_eq!(taken_in, Ok(Output::None), "{id}");
    }
    // The last events may be written after the answers.
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0));
    assert!(!said.contains("person"), "{said}");
    let events = story::events(&machine);
    let merges = events
        .iter()
        .map(|event| &event["annotations"])
        .filter(|told| told["command"] == "confirm-merge");
    let mut told: Vec<(Option<&str>, Option<&str>)> = merges
        .map(|told| (told["originMachineId"].as_str(), told["originMachineIdHash"].as_str()))
        .collect();
    let hashes = others.map(|id| sha256_hex(id).get(..16).unwrap().to_owned());
    let mut expected = vec![(Some(one), None)];
    expected.extend(hashes.iter().map(|hash| (None, Some(hash.as_str()))));
    told.sort_unstable();
    expected.sort_unstable();
    assert_eq!(told, expected);
    let lines = story::lines(&machine);
    for other in others {
        assert!(lines.iter().all(|line| !line.contains(other)), "{other}");
    }
}

/// What was stored is stored. That its file is still there is for the log, and no reason to keep the report as it was.
#[tokio::test]
async fn a_file_that_cannot_be_taken_away_is_taken_in_all_the_same() {
    let machine = Machine::new(CLIENT);
    let engine = machine.serve().await;
    let text = file(3, 1);
    let previewed = preview(&machine, hand(&machine, "one", &text)).await.unwrap();
    let input = hand(&machine, "one", &text);
    let directory = machine.path("state/inbox");
    let set_mode = |mode| std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(mode)).unwrap();
    // Its files can be read and not removed.
    set_mode(0o500);
    let (token, digest) = (&previewed.confirmation_token, &previewed.document_digest);
    let taken_in = confirm(&machine, input, token, digest).await;
    set_mode(0o700);
    assert_eq!(taken_in, Ok(Output::None));
    assert!(inbox(&machine, "one").exists());
    assert_eq!((pass_of(&machine.path(STORE), 3), served(&machine)), (1, 3));
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0));
    let events = story::events(&machine);
    let cleanups: Vec<&Value> = events
        .iter()
        .filter(|event| event["boundary"] == "handoff.cleanup")
        .collect();
    let [cleanup] = cleanups.as_slice() else {
        panic!("{cleanups:?}");
    };
    assert_eq!(cleanup["annotations"], json!({ "operation": "confirm-merge" }));
    assert_eq!(cleanup["outcome"], "failure");
    let inbox = directory.to_str().unwrap();
    assert!(!said.contains(inbox) && !cleanup.to_string().contains(inbox));
}

/// The engine goes on with the store that it opened. Whoever confirms means the one that the path leads to.
#[tokio::test]
async fn a_file_is_not_taken_in_while_the_path_of_the_store_leads_elsewhere() {
    let mut machine = Machine::new(CLIENT);
    machine.database = "linked/store/usage.sqlite";
    let (link, away) = (machine.path("linked"), machine.path("away"));
    symlink(machine.path(""), &link).unwrap();
    let engine = machine.serve().await;
    let text = file(3, 1);
    let previewed = preview(&machine, hand(&machine, "one", &text)).await.unwrap();
    let (token, digest) = (&previewed.confirmation_token, &previewed.document_digest);

    std::fs::rename(&link, &away).unwrap();
    let refused = confirm(&machine, hand(&machine, "one", &text), token, digest).await;
    assert_eq!(refused.unwrap_err().0, ErrorCode::PreviewStale.as_str());
    assert_eq!(pass_of(&machine.path(STORE), 3), 0);
    std::fs::rename(&away, &link).unwrap();
    let taken_in = confirm(&machine, hand(&machine, "one", &text), token, digest).await;
    assert_eq!(taken_in, Ok(Output::None));
    assert_eq!(pass_of(&machine.path(STORE), 3), 1);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// The file is what the other machine has. That a report of all of it cannot be made is told, and takes nothing back.
#[tokio::test]
async fn more_sessions_than_a_report_can_have_are_taken_in_and_told() {
    let machine = Machine::new(CLIENT);
    let history = machine.path("home/.claude/history.jsonl");
    std::fs::create_dir_all(history.parent().unwrap()).unwrap();
    let own = json!({ "display": "Begin", "project": "/work", "sessionId": "own", "timestamp": 1_777_629_600_000_u64 });
    std::fs::write(history, format!("{own}\n")).unwrap();
    let engine = machine.serve().await;
    machine.ran(ai_usage_config::catalogue::SourceId::ClaudeSessions).await;
    published(&machine, 1).await;
    // The JSON has digests of itself, so it stays the same. Only the key tells the copies apart.
    let copies = "WITH RECURSIVE numbers (number) AS (
                    SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < 49998
                  )
                  INSERT INTO usage_rows (
                    origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority, row_key,
                    content_hash, row_json, machine_label, status, active_date, project, model, token_total,
                    first_seen_at, last_seen_at, updated_at
                  )
                  SELECT origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority,
                         'copy-' || number, content_hash, row_json, machine_label, status, active_date,
                         project, model, token_total, first_seen_at, last_seen_at, updated_at
                  FROM usage_rows, numbers";
    let store = Connection::open(machine.path(STORE)).unwrap();
    assert_eq!(store.execute(copies, []).unwrap(), 49_998);
    let text = file(2, 1);
    let previewed = preview(&machine, hand(&machine, "large", &text)).await.unwrap();
    assert_eq!(previewed.result.inserted, 2);
    let input = hand(&machine, "large", &text);
    let taken_in = confirm(
        &machine,
        input,
        &previewed.confirmation_token,
        &previewed.document_digest,
    )
    .await;
    assert_eq!(taken_in, Ok(Output::None));
    let rows: u64 = store
        .query_row("SELECT count(*) FROM usage_rows", [], |row| row.get(0))
        .unwrap();
    // An engine does not end well while another program has its store open.
    drop(store);
    assert_eq!((rows, served(&machine)), (50_001, 1));
    let publication = machine.status().await.source_control.publication;
    assert!(publication.last_failure.unwrap().contains("50,000 Sessions"));
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0), "{said}");
}

/// Takes in a pass, and kills the engine meanwhile when it is told after how long.
async fn take_in(machine: &Machine, engine: Engine, text: &str, killed_after: Option<Duration>) -> (bool, Duration) {
    let previewed = preview(machine, hand(machine, "one", text)).await.unwrap();
    let input = hand(machine, "one", text);
    let begun = Instant::now();
    let confirming = confirm(
        machine,
        input,
        &previewed.confirmation_token,
        &previewed.document_digest,
    );
    let Some(moment) = killed_after else {
        assert_eq!(confirming.await, Ok(Output::None));
        let took = begun.elapsed();
        assert_eq!(engine.stop().await.0, Some(0));
        return (true, took);
    };
    let killing = async {
        tokio::time::sleep(moment).await;
        engine.signal(Signal::KILL);
        engine.ended().await.0
    };
    // A client waits long for an engine that is gone, since another one may come.
    let (is_told, code) = match select(pin!(confirming), pin!(killing)).await {
        Either::Left((confirmed, killing)) => (confirmed.is_ok(), killing.await),
        Either::Right((code, _)) => (false, code),
    };
    assert_eq!(code, None, "a signal ends it");
    (is_told, begun.elapsed())
}

#[tokio::test]
async fn a_kill_leaves_a_whole_file_or_nothing_of_it() {
    const SESSIONS: u32 = 200;
    let machine = Machine::new(CLIENT);
    let text = |pass| file(SESSIONS as usize, pass);
    let mut took = Duration::ZERO;
    for pass in [1, 2] {
        took = take_in(&machine, machine.serve().await, &text(pass), None).await.1;
    }
    let mut stored = 2;
    let (mut taken_in, mut lost) = (0, 0);
    for kill in 0..KILLS {
        // From the first byte of the command until after its report.
        let moment = took * kill / (KILLS - 4);
        let (is_told, _) = take_in(&machine, machine.serve().await, &text(stored + 1), Some(moment)).await;
        let pass = pass_of(&machine.path(STORE), i64::from(SESSIONS));
        assert!(
            pass == stored + 1 || pass == stored && !is_told,
            "{pass} after {stored}"
        );
        if pass == stored {
            lost += 1;
        } else {
            taken_in += 1;
        }
        stored = pass;
    }
    assert!(taken_in > 3 && lost > 3, "{taken_in} were taken in, {lost} were not");
    let engine = machine.serve().await;
    assert_eq!(served(&machine), u64::from(SESSIONS));
    assert!(
        machine.names_in("state/inbox").is_empty(),
        "nobody comes back for a file"
    );
    assert_eq!(engine.stop().await.0, Some(0));
    // Every line of the log is whole.
    assert!(story::events(&machine).len() > KILLS as usize);
}
