//! The rows of collectors in the store: the sequences that the TypeScript store answered, and the rules one by one.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

#[path = "older_stores/mod.rs"]
mod older_stores;
mod rows_steps;

use std::cell::Cell;
use std::collections::BTreeMap;
use std::convert::Infallible;
use std::fs::{self, Permissions};
use std::ops::ControlFlow;
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;

use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::{RtkSavings, UsageRow};
use ai_usage_store::merge_bundle::local_merge_bundle;
use ai_usage_store::peer_bundle::PeerBundle;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreErrorReason, StoreSnapshot};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::merge::{self, MergeCounts, MergePreview};
use ai_usage_store_writer::rows::import::{RowImport, import_batch, import_collection};
use ai_usage_store_writer::rows::local::{list_local_rows, read_local_rows};
use ai_usage_store_writer::rows::relabel::update_machine_label;
use ai_usage_store_writer::rows::retire::{Retired, retire_sessions};
use ai_usage_store_writer::rows::savings::{SavingsImport, store_savings};
use jiff::Timestamp;
use older_stores::{Contents, contents_of};
use rows_steps::{Step, clock, collected};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tempfile::TempDir;

const MORNING: &str = "2026-06-01T10:00:00.000Z";
const SAME_HOUR: &str = "2026-06-01T10:59:59.999Z";
const NEXT_HOUR: &str = "2026-06-01T11:00:00.000Z";

struct Store {
    _directory: TempDir,
    path: PathBuf,
    writer: StoreWriter,
}

impl Store {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let path = directory.path().canonicalize().unwrap().join("usage-store.sqlite");
        let writer = StoreWriter::open(&path, &clock()).unwrap();
        Self {
            _directory: directory,
            path,
            writer,
        }
    }

    fn import(&mut self, rows: &[UsageRow], at: &str) -> RowImport {
        import_batch(&mut self.writer, &desk(), rows.to_vec(), instant(at)).unwrap()
    }

    fn contents(&self) -> Contents {
        contents_of(&self.path)
    }

    /// The rows of a table, or nothing when it is empty.
    fn rows(&self, table: &str) -> Vec<String> {
        self.contents().rows.remove(table).unwrap_or_default()
    }

    fn read<T: rusqlite::types::FromSql>(&self, query: &str) -> Vec<T> {
        Connection::open(&self.path)
            .unwrap()
            .prepare(query)
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    fn generation(&self) -> i64 {
        self.read("SELECT value FROM usage_store_metadata WHERE key = 'generation'")[0]
    }
}

fn desk() -> RowMachine {
    RowMachine {
        id: "desk".to_owned(),
        label: "Desk".to_owned(),
    }
}

fn instant(text: &str) -> Timestamp {
    text.parse().unwrap()
}

/// A Session as the Codex collector gives it.
fn session(id: &str, calls: u64) -> UsageRow {
    collected(&json!({
        "calls": calls, "costActual": null, "costApprox": 0.5, "costKnown": true, "date": "2026-06-01T09:00:00.000Z",
        "durationMs": 60_000, "endDate": "2026-06-01T09:01:00.000Z", "harness": "Codex", "linesAdded": null,
        "linesDeleted": null, "model": "gpt-5", "name": "Fix the parser", "project": "ai-usage", "provider": "OpenAI",
        "source": { "harnessKey": "codex", "sourceSessionId": id }, "tokCr": 0, "tokCw": 0, "tokIn": 100, "tokOut": 10,
        "tools": 0, "turns": 1,
    }))
}

/// The same Session where its source holds no counters any more.
fn unmeasured(id: &str) -> UsageRow {
    let mut row = session(id, 1);
    row.usage_unavailable = Some(true);
    row
}

const fn savings(saved_tokens: u64) -> RtkSavings {
    RtkSavings {
        command_count: 1,
        input_tokens: 100,
        output_tokens: 40,
        saved_tokens,
    }
}

#[derive(Deserialize)]
struct Golden {
    step: Step,
    answer: Value,
    /// The digest of each table after the operation, and the two counters.
    tables: BTreeMap<String, Value>,
}

#[test]
fn sequences_leave_the_tables_that_the_typescript_store_left() {
    follow(include_str!("golden/rows.jsonl"));
}

#[test]
fn collections_that_tell_their_turns_leave_the_tables_that_the_typescript_store_left() {
    follow(include_str!("golden/passes.jsonl"));
}

#[test]
fn files_of_other_machines_leave_the_tables_that_the_typescript_store_left() {
    follow(include_str!("golden/merges.jsonl"));
}

/// `typescript/rows.js` and `typescript/merges.js` write these sequences. To see which row differs, and not only that a
/// table does, run `rows_typescript.rs`.
fn follow(sequences: &str) {
    for (sequence, line) in sequences.lines().enumerate() {
        let mut store = Store::new();
        let steps: Vec<Golden> = serde_json::from_str(line).unwrap();
        for (place, golden) in steps.iter().enumerate() {
            let at = format!("operation {place} of sequence {sequence}");
            assert_eq!(golden.step.run(&mut store.writer), golden.answer, "the answer to {at}");
            let rows = store.contents().rows;
            for (table, expected) in &golden.tables {
                let found = match table.as_str() {
                    "generation" | "machine_fleet_generation" => {
                        let query = format!("SELECT value FROM usage_store_metadata WHERE key = '{table}'");
                        json!(store.read::<i64>(&query)[0])
                    }
                    _ => {
                        let rows = rows.get(table).cloned().unwrap_or_default().join("\n");
                        let mut digest = hex::encode(Sha256::digest(rows));
                        digest.truncate(16);
                        json!(digest)
                    }
                };
                assert_eq!(&found, expected, "{table} after {at}");
            }
        }
    }
}

/// As in the TypeScript store: whoever could open it since may have changed what the preview saw.
#[test]
fn a_file_is_not_taken_in_when_others_can_open_the_store() {
    let made = |step: Value| Step::deserialize(step).unwrap();
    let sequences = include_str!("golden/merges.jsonl").lines();
    let steps = sequences.flat_map(|line| serde_json::from_str::<Vec<Value>>(line).unwrap());
    let preview = steps
        .filter(|golden| golden["step"]["kind"] == "preview" && golden["answer"]["inserted"].as_u64() > Some(0))
        .map(|golden| golden["step"].clone())
        .next()
        .unwrap();
    for (name, open_to_others, private) in [
        ("usage-store.sqlite", 0o644, 0o600),
        ("usage-store.sqlite-wal", 0o640, 0o600),
        ("", 0o755, 0o700),
    ] {
        let mut store = Store::new();
        let seen = made(preview.clone()).run(&mut store.writer);
        let mut confirm = preview.clone();
        confirm["kind"] = "confirm".into();
        confirm["digest"] = seen["documentDigest"].clone();
        confirm["token"] = seen["confirmationToken"].clone();
        let path = store.path.parent().unwrap().join(name);
        let mode = |mode| fs::set_permissions(&path, Permissions::from_mode(mode)).unwrap();
        let before = store.contents().rows;
        mode(open_to_others);
        let refused = made(confirm.clone()).run(&mut store.writer);
        assert_eq!(refused, json!({ "reason": "preview-stale" }), "{name}");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            open_to_others
        );
        mode(private);
        assert_eq!(store.contents().rows, before);
        let taken_in = made(confirm).run(&mut store.writer);
        assert_eq!(taken_in["result"]["inserted"], seen["inserted"], "{name}");
    }
}

/// What another machine gives of its Sessions.
fn file_of(store: &Store) -> PeerBundle {
    let snapshot = StoreSnapshot::open(&store.path).unwrap();
    let file = local_merge_bundle(&snapshot, MORNING).unwrap().pieces.concat();
    PeerBundle::read(&file, &TextOrder::new().unwrap()).unwrap()
}

impl Store {
    fn preview(&self, file: &PeerBundle) -> Result<MergePreview, StoreErrorReason> {
        let snapshot = StoreSnapshot::open(&self.path).unwrap();
        merge::preview(&snapshot, file, "laptop", instant(MORNING)).map_err(|error| error.reason())
    }

    fn confirm(&mut self, file: &PeerBundle, token: &str) -> Result<MergeCounts, StoreErrorReason> {
        let path = self.path.clone();
        let confirmed = merge::confirm(&mut self.writer, &path, file, "laptop", token, instant(MORNING));
        confirmed.map_err(|error| error.reason())
    }

    /// Does what this program never does.
    fn damage(&self, statement: &str) {
        let changed = Connection::open(&self.path).unwrap().execute(statement, []).unwrap();
        assert_eq!(changed, 1, "{statement}");
    }
}

/// A file of this machine with these Sessions.
fn machine_with(sessions: &[&str]) -> Store {
    let mut store = Store::new();
    update_machine_label(&mut store.writer, &desk(), instant(MORNING)).unwrap();
    let rows: Vec<_> = sessions.iter().map(|id| session(id, 1)).collect();
    store.import(&rows, MORNING);
    store
}

/// A store that did not go through each migration is not the one that this version knows, whenever that happened to it.
#[test]
fn a_file_is_taken_in_only_by_a_store_that_went_through_all_migrations() {
    let file = file_of(&machine_with(&["one"]));
    for marker in [
        "migration.machine-fleet-metadata-v1",
        "migration.machine-fleet-order-v1",
        "migration.rtk-contributions-v1",
        "migration.merge-row-v3-vcs",
    ] {
        for damage in [
            format!("UPDATE usage_store_metadata SET value = 0 WHERE key = '{marker}'"),
            format!("DELETE FROM usage_store_metadata WHERE key = '{marker}'"),
        ] {
            let mut store = Store::new();
            store.import(&[session("own", 1)], MORNING);
            let before = store.preview(&file).unwrap().confirmation_token;
            store.damage(&damage);
            let after = store.preview(&file).unwrap().confirmation_token;
            let contents = store.contents();
            for token in [before, after] {
                let refused = store.confirm(&file, &token);
                assert_eq!(refused, Err(StoreErrorReason::PreviewStale), "{damage}");
            }
            assert_eq!(store.contents(), contents, "{damage}");
        }
    }
}

/// The proof of a preview is made with the number of the last change. Without one, nothing is shown and nothing taken in.
#[test]
fn a_file_is_not_looked_at_in_a_store_that_lost_count_of_its_changes() {
    let file = file_of(&machine_with(&["one"]));
    for damage in [
        "DELETE FROM usage_store_metadata WHERE key = 'generation'",
        "UPDATE usage_store_metadata SET value = 'many' WHERE key = 'generation'",
        "UPDATE usage_store_metadata SET value = 0.5 WHERE key = 'generation'",
        "UPDATE usage_store_metadata SET value = 9007199254740992 WHERE key = 'generation'",
    ] {
        let mut store = Store::new();
        store.import(&[session("own", 1)], MORNING);
        let token = store.preview(&file).unwrap().confirmation_token;
        store.damage(damage);
        let contents = store.contents();
        assert_eq!(
            store.preview(&file),
            Err(StoreErrorReason::PreviewUnavailable),
            "{damage}"
        );
        let refused = store.confirm(&file, &token);
        assert_eq!(refused, Err(StoreErrorReason::PreviewStale), "{damage}");
        assert_eq!(store.contents(), contents, "{damage}");
    }
}

/// Files do not know of each other. Whoever takes in an older one after a newer one has to be told that a Session counts
/// again that the other machine had retired.
#[test]
fn an_older_file_brings_a_retired_session_back_and_says_so() {
    let mut desk_store = machine_with(&["kept", "retired"]);
    let older = file_of(&desk_store);
    let ids = ["retired".to_owned()];
    retire_sessions(&mut desk_store.writer, &desk(), "codex", &ids, instant(SAME_HOUR)).unwrap();
    let newer = file_of(&desk_store);

    let mut store = Store::new();
    let mut take_in = |file: &PeerBundle| {
        let preview = store.preview(file).unwrap();
        let counts = store.confirm(file, &preview.confirmation_token).unwrap();
        assert_eq!(preview.counts, counts);
        let active = "SELECT source_session_id FROM usage_rows WHERE status = 'active' ORDER BY source_session_id";
        (counts, store.read::<String>(active))
    };
    let (first, active) = take_in(&older);
    assert_eq!((first.inserted, first.reactivated), (2, 0));
    assert_eq!(active, ["kept", "retired"]);
    let (retired, active) = take_in(&newer);
    assert_eq!((retired.deleted, retired.unchanged, retired.reactivated), (1, 1, 0));
    assert_eq!(active, ["kept"]);
    let (again, active) = take_in(&older);
    assert_eq!((again.updated, again.unchanged, again.reactivated), (1, 1, 1));
    assert_eq!(active, ["kept", "retired"]);
}

/// A pass that is cancelled, or that read a part of its files, gives fewer rows. It says nothing of the others.
#[test]
fn a_session_that_a_pass_does_not_give_stays_as_it_is() {
    let mut store = Store::new();
    store.import(&[session("one", 1), session("two", 1)], MORNING);
    let before = store.rows("usage_rows");
    assert_eq!(store.import(&[], NEXT_HOUR), RowImport::default());
    assert_eq!(store.rows("usage_rows"), before);
    store.import(&[session("two", 2)], NEXT_HOUR);
    let after = store.rows("usage_rows");
    assert_eq!(after[0], before[0]);
    assert_ne!(after[1], before[1]);
}

#[test]
fn a_batch_that_comes_again_writes_nothing_until_the_next_hour() {
    let mut store = Store::new();
    let rows = [session("one", 1), session("two", 1)];
    store.import(&rows, MORNING);
    let before = store.contents();
    let unchanged = RowImport {
        unchanged: 2,
        ..RowImport::default()
    };
    assert_eq!(store.import(&rows, SAME_HOUR), unchanged);
    assert_eq!(store.contents(), before);

    let seen_again = RowImport {
        is_fleet_changed: true,
        ..unchanged
    };
    let generation = store.generation();
    assert_eq!(store.import(&rows, NEXT_HOUR), seen_again);
    assert_eq!(
        store.read::<String>("SELECT DISTINCT last_seen_at FROM usage_rows"),
        [NEXT_HOUR]
    );
    assert_eq!(
        store.read::<String>("SELECT DISTINCT updated_at FROM usage_rows"),
        [MORNING]
    );
    assert_eq!(store.generation(), generation, "a report made now is the same");
}

#[test]
fn a_session_without_counters_never_takes_the_place_of_one_with_counters() {
    let mut store = Store::new();
    store.import(&[session("one", 7)], MORNING);
    let before = store.contents();
    let mut lost = unmeasured("one");
    lost.rtk = Some(savings(60));
    assert_eq!(store.import(&[lost], NEXT_HOUR).unchanged, 1);
    assert_eq!(store.contents(), before, "neither the row nor its savings");

    // The other way round, the counters are news.
    store.import(&[unmeasured("two")], MORNING);
    assert_eq!(store.import(&[session("two", 3)], SAME_HOUR).updated, 1);
}

#[test]
fn a_batch_with_one_row_that_is_refused_stores_nothing() {
    let mut store = Store::new();
    let before = store.contents();
    let mut refused = session("two", 1);
    refused.rtk = Some(savings(0));
    let error = import_batch(
        &mut store.writer,
        &desk(),
        vec![session("one", 1), refused],
        instant(MORNING),
    )
    .unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::StorageFailure);
    assert_eq!(error.operation(), "importMergeRows");
    assert_eq!(store.contents(), before);
}

/// The record of the source turns of a row says which lines of an export it counts.
#[test]
fn the_record_of_a_session_follows_its_new_content_when_it_is_sound() {
    let keys = ["0".repeat(32), "a".repeat(32)];
    let text = keys.join("\n");
    let digest = |text: &str| hex::encode(Sha256::digest(text));
    let unsorted = [keys[1].as_str(), &keys[0]].join("\n");
    let twice = [keys[0].as_str(), &keys[0]].join("\n");
    let export = Some("/fixture/export.csv");
    let cases = [
        ("a sound record", None, 2, digest(&text), text.clone(), true),
        ("a row of an export", export, 2, digest(&text), text.clone(), false),
        ("another count", None, 3, digest(&text), text.clone(), false),
        ("another digest", None, 2, digest("another"), text.clone(), false),
        ("keys in another order", None, 2, digest(&unsorted), unsorted, false),
        ("one key twice", None, 2, digest(&twice), twice, false),
        ("a key that is too short", None, 1, digest("0a"), "0a".to_owned(), false),
    ];
    for (what, artifact, count, digest, keys, is_kept) in cases {
        let mut store = Store::new();
        let of_calls = |calls| {
            let mut row = session("one", calls);
            row.source.artifact_path = artifact.map(|path: &str| Some(path.to_owned()));
            row
        };
        store.import(&[of_calls(1)], MORNING);
        Connection::open(&store.path)
            .unwrap()
            .execute(
                "INSERT INTO usage_row_source_turns
                 SELECT row_key, harness_key, 1, content_hash, ?, ?, ?, 0, '' FROM usage_rows",
                params![count, digest, keys],
            )
            .unwrap();
        let before = store.rows("usage_row_source_turns");
        store.import(&[of_calls(2)], SAME_HOUR);
        if is_kept {
            let of_new_content =
                "SELECT row_content_hash = content_hash AND coverage_only = 1 AND recorded_at = last_seen_at
                                  FROM usage_rows JOIN usage_row_source_turns USING (row_key)";
            assert_eq!(store.read::<bool>(of_new_content), [true], "{what}");
        } else {
            assert_eq!(store.rows("usage_row_source_turns"), before, "{what}");
        }
    }
}

#[test]
fn a_machine_without_an_identity_stores_nothing() {
    let mut store = Store::new();
    let before = store.contents();
    let nobody = RowMachine {
        id: String::new(),
        ..desk()
    };
    let error = import_batch(&mut store.writer, &nobody, vec![session("one", 1)], instant(MORNING)).unwrap_err();
    assert_eq!(error.reason(), StoreErrorReason::InvalidInput);
    assert_eq!(store.contents(), before);
}

/// SQLite keeps bytes in a column of texts, and a fraction in one of integers. One such row takes no other with it.
#[test]
fn a_row_with_a_value_of_another_type_is_written_again() {
    for damage in [
        "UPDATE usage_rows SET content_hash = CAST(content_hash AS BLOB)",
        "UPDATE usage_rows SET last_seen_at = CAST(last_seen_at AS BLOB)",
        "UPDATE usage_rows SET row_json = CAST(row_json AS BLOB)",
        "UPDATE usage_row_source_turns SET turn_count = 1.5",
        "UPDATE usage_row_source_turns SET turn_digest = CAST(turn_digest AS BLOB)",
        "UPDATE usage_row_source_turns SET turn_keys = CAST(turn_keys AS BLOB)",
    ] {
        let mut store = Store::new();
        store.import(&[session("one", 1)], MORNING);
        let connection = Connection::open(&store.path).unwrap();
        let key = "0".repeat(32);
        connection
            .execute(
                "INSERT INTO usage_row_source_turns SELECT row_key, harness_key, 1, content_hash, 1, ?, ?, 0, '' FROM usage_rows",
                [hex::encode(Sha256::digest(&key)), key],
            )
            .unwrap();
        connection.execute_batch(damage).unwrap();
        let import = store.import(&[session("one", 2), session("two", 1)], SAME_HOUR);
        assert_eq!((import.updated, import.inserted), (1, 1), "{damage}");
        assert_eq!(
            store.read::<String>(
                "SELECT DISTINCT typeof(content_hash) || typeof(last_seen_at) || typeof(row_json) FROM usage_rows"
            ),
            ["texttexttext"],
            "{damage}"
        );
    }
}

#[test]
fn a_name_of_a_machine_that_is_no_text_leaves_the_others_in_order() {
    let mut store = Store::new();
    let laptop = RowMachine {
        id: "laptop".to_owned(),
        label: "Attic".to_owned(),
    };
    let garage = RowMachine {
        id: "garage".to_owned(),
        label: "Garage".to_owned(),
    };
    for machine in [&laptop, &garage] {
        import_batch(&mut store.writer, machine, vec![session("one", 1)], instant(MORNING)).unwrap();
    }
    Connection::open(&store.path)
        .unwrap()
        .execute_batch(
            "UPDATE usage_rows SET machine_label = CAST(machine_label AS BLOB) WHERE origin_machine_id = 'laptop';
             UPDATE usage_rows SET origin_machine_id = CAST(origin_machine_id AS BLOB)
             WHERE origin_machine_id = 'garage';
             UPDATE usage_rows SET fleet_metadata_valid = 1",
        )
        .unwrap();
    let shown = "SELECT machine_label FROM usage_machine_fleet_order ORDER BY sort_rank";
    // Another machine makes the order again, then the first one, which has its name back.
    assert_eq!(store.import(&[session("two", 1)], MORNING).inserted, 1);
    assert_eq!(store.read::<String>(shown), ["Desk", "laptop"]);
    import_batch(
        &mut store.writer,
        &laptop,
        vec![session("three", 1)],
        instant(SAME_HOUR),
    )
    .unwrap();
    assert_eq!(store.read::<String>(shown), ["Attic", "Desk"]);
}

#[test]
fn a_collection_is_the_same_in_one_batch_or_in_many() {
    let rows: Vec<UsageRow> = (0..9).map(|place| session(&place.to_string(), place)).collect();
    let (mut whole, mut parts) = (Store::new(), Store::new());
    let expected = whole.import(&rows, MORNING);
    let batches = rows
        .chunks(2)
        .map(|batch| ControlFlow::<(), _>::Continue(batch.to_vec()));
    let import = import_collection(&mut parts.writer, &desk(), batches, instant(MORNING)).unwrap();
    assert_eq!(import, ControlFlow::Continue(expected));
    for table in ["usage_rows", "usage_machine_fleet_order", "usage_store_metadata"] {
        assert_eq!(whole.rows(table), parts.rows(table));
    }
}

#[test]
fn a_collection_that_is_given_up_leaves_the_store_as_it_was() {
    let mut store = Store::new();
    store.import(&[session("one", 1)], MORNING);
    let tables = ["usage_rows", "usage_machine_fleet_order", "usage_store_metadata"];
    let before = tables.map(|table| store.rows(table));
    let batches = [
        ControlFlow::Continue(vec![session("one", 2), session("two", 2)]),
        ControlFlow::Break("told to stop"),
        ControlFlow::Continue(vec![session("three", 2)]),
    ];
    let import = import_collection(&mut store.writer, &desk(), batches, instant(MORNING)).unwrap();
    assert_eq!(import, ControlFlow::Break("told to stop"));
    assert_eq!(tables.map(|table| store.rows(table)), before);
}

#[test]
fn a_row_that_changed_since_it_was_listed_is_read_as_it_is_now() {
    let mut store = Store::new();
    store.import(
        &["changed", "damaged", "received", "retired"].map(|id| session(id, 1)),
        MORNING,
    );
    // It has the identifier of this machine, which did not observe it itself.
    let received = "UPDATE usage_rows SET source_authority = 'portable-opaque' WHERE source_session_id = 'received'";
    Connection::open(&store.path).unwrap().execute_batch(received).unwrap();
    let listed = list_local_rows(&mut store.writer, "desk").unwrap();
    let mut row_keys: Vec<String> = listed.iter().map(|version| version.row_key.clone()).collect();
    assert_eq!(
        row_keys,
        ["changed", "damaged", "retired"].map(|id| format!("v1:desk:codex:{id}"))
    );
    assert_eq!(list_local_rows(&mut store.writer, "laptop").unwrap(), []);

    store.import(&[session("changed", 2)], NEXT_HOUR);
    let retired = ["retired".to_owned()];
    retire_sessions(&mut store.writer, &desk(), "codex", &retired, instant(NEXT_HOUR)).unwrap();
    let damage = "UPDATE usage_rows SET row_json = '{}' WHERE source_session_id = 'damaged'";
    Connection::open(&store.path).unwrap().execute_batch(damage).unwrap();
    row_keys.push("v1:desk:codex:received".to_owned());
    let read = read_local_rows(&mut store.writer, "desk", &row_keys, |row| row.source_path().is_some()).unwrap();
    let found: Vec<_> = read.iter().map(|(version, row)| (&*version.row_key, *row)).collect();
    assert_eq!(
        found,
        [("v1:desk:codex:changed", Some(false)), ("v1:desk:codex:damaged", None)]
    );
    assert_ne!(read[0].0.content_hash, listed[0].content_hash);
    assert_eq!(read[1].0, listed[1]);
}

/// The savings of a Session that was retired are kept, and no report shows them.
#[test]
fn savings_change_the_report_when_their_session_counts() {
    let mut store = Store::new();
    store.import(&[session("one", 1), session("two", 1)], MORNING);
    retire_sessions(
        &mut store.writer,
        &desk(),
        "codex",
        &["two".to_owned()],
        instant(MORNING),
    )
    .unwrap();
    let mut save = |id: &str, saved| {
        let savings = [(format!("v1:desk:codex:{id}"), savings(saved))];
        let go_on = || ControlFlow::<Infallible>::Continue(());
        let ControlFlow::Continue(done) =
            store_savings(&mut store.writer, &savings, instant(NEXT_HOUR), go_on).unwrap();
        (done, store.generation())
    };
    let done = |inserted, unchanged, updated, is_report_changed| SavingsImport {
        inserted,
        unchanged,
        updated,
        is_report_changed,
    };
    let (first, generation) = save("one", 5);
    assert_eq!(first, done(1, 0, 0, true));
    assert_eq!(save("one", 5), (done(0, 1, 0, false), generation));
    assert_eq!(save("two", 5), (done(1, 0, 0, false), generation));
    assert_eq!(save("one", 6), (done(0, 0, 1, true), generation + 1));
}

#[test]
fn savings_are_stored_together_or_not_at_all() {
    let mut store = Store::new();
    store.import(&["one", "two", "three"].map(|id| session(id, 1)), MORNING);
    let all = ["one", "two", "three"].map(|id| (format!("v1:desk:codex:{id}"), savings(5)));
    let generation = store.generation();
    let left = Cell::new(2);
    let go_on = || {
        left.set(left.get() - 1);
        if left.get() == 0 {
            return ControlFlow::Break("told to stop");
        }
        ControlFlow::Continue(())
    };
    let stored = store_savings(&mut store.writer, &all, instant(MORNING), go_on).unwrap();
    assert_eq!(stored, ControlFlow::Break("told to stop"));
    let refuse = "CREATE TRIGGER refused BEFORE INSERT ON usage_row_enrichments WHEN NEW.row_key LIKE '%:three'
                  BEGIN SELECT RAISE(ABORT, 'refused'); END";
    Connection::open(&store.path).unwrap().execute_batch(refuse).unwrap();
    let go_on = || ControlFlow::<Infallible>::Continue(());
    store_savings(&mut store.writer, &all, instant(MORNING), go_on).unwrap_err();
    assert_eq!(store.rows("usage_row_enrichments").len(), 0);
    assert_eq!(store.generation(), generation);

    // One step for the report, however many Sessions have savings.
    Connection::open(&store.path)
        .unwrap()
        .execute_batch("DROP TRIGGER refused")
        .unwrap();
    store_savings(&mut store.writer, &all, instant(MORNING), go_on).unwrap();
    assert_eq!(store.rows("usage_row_enrichments").len(), 3);
    assert_eq!(store.generation(), generation + 1);
}

#[test]
fn only_the_sessions_that_are_named_are_retired() {
    let mut store = Store::new();
    let mut elsewhere = session("one", 1);
    elsewhere.source.harness_key = "cursor".to_owned();
    let superseded = session("superseded", 1);
    store.import(&[session("one", 1), session("two", 1), elsewhere, superseded], MORNING);
    Connection::open(&store.path)
        .unwrap()
        .execute_batch(
            "UPDATE usage_rows SET status = 'superseded', row_json = json_set(row_json, '$.status', 'superseded')
             WHERE source_session_id = 'superseded'",
        )
        .unwrap();
    let ids = ["one", "one", "three", "superseded"].map(str::to_owned);
    let retire = |store: &mut Store| retire_sessions(&mut store.writer, &desk(), "codex", &ids, instant(SAME_HOUR));
    let retired = Retired {
        retired: 1,
        unmatched: 2,
        ..Retired::default()
    };
    assert_eq!(retire(&mut store).unwrap(), retired);
    assert_eq!(
        store.read::<String>("SELECT harness_key || ' ' || source_session_id FROM usage_rows WHERE status = 'deleted'"),
        ["codex one"]
    );
    let retired_before = Retired {
        already_retired: 1,
        unmatched: 2,
        ..Retired::default()
    };
    assert_eq!(retire(&mut store).unwrap(), retired_before);

    // A Session that its collector gives again counts again.
    assert_eq!(store.import(&[session("one", 1)], SAME_HOUR).updated, 1);
    assert_eq!(
        store.read::<i64>("SELECT count(*) FROM usage_rows WHERE status = 'active'"),
        [3]
    );
}

#[test]
fn every_session_that_is_named_is_retired_however_many_there_are() {
    let mut store = Store::new();
    let ids: Vec<String> = (0..901).map(|id| id.to_string()).collect();
    let rows: Vec<UsageRow> = ids.iter().map(|id| session(id, 1)).collect();
    store.import(&rows, MORNING);
    let mut named = ids;
    named.push("missing".to_owned());
    let retired = Retired {
        retired: 901,
        unmatched: 1,
        ..Retired::default()
    };
    let found = retire_sessions(&mut store.writer, &desk(), "codex", &named, instant(SAME_HOUR));
    assert_eq!(found.unwrap(), retired);
    assert_eq!(
        store.read::<i64>("SELECT count(*) FROM usage_rows WHERE status = 'deleted'"),
        [901]
    );
}

/// The columns say that it counts, and the row itself that it was retired.
#[test]
fn a_row_that_says_itself_that_it_was_retired_is_not_retired_again() {
    let mut store = Store::new();
    store.import(&[session("one", 1)], MORNING);
    let ids = ["one".to_owned()];
    let mut retire = || retire_sessions(&mut store.writer, &desk(), "codex", &ids, instant(SAME_HOUR)).unwrap();
    assert_eq!(retire().retired, 1);
    Connection::open(&store.path)
        .unwrap()
        .execute_batch("UPDATE usage_rows SET status = 'active'")
        .unwrap();
    assert_eq!(retire().skipped, 1);
}

#[test]
fn a_new_name_is_for_the_rows_that_this_machine_read_and_that_can_be_read() {
    let mut store = Store::new();
    store.import(
        &[session("merged", 1), session("bytes", 1), session("whole", 1)],
        MORNING,
    );
    Connection::open(&store.path)
        .unwrap()
        .execute_batch(
            "UPDATE usage_rows SET source_authority = 'portable-opaque' WHERE source_session_id = 'merged';
             UPDATE usage_rows SET row_json = CAST(row_json AS BLOB) WHERE source_session_id = 'bytes'",
        )
        .unwrap();
    let workshop = RowMachine {
        label: "Workshop".to_owned(),
        ..desk()
    };
    let named = update_machine_label(&mut store.writer, &workshop, instant(SAME_HOUR)).unwrap();
    assert_eq!((named.updated_rows, named.skipped_rows), (1, 1));
    assert_eq!(
        store.read::<String>("SELECT source_session_id FROM usage_rows WHERE machine_label = 'Workshop'"),
        ["whole"]
    );
}

/// A row may hold another one after a damage, or be left by a version that knew other rules.
#[test]
fn a_row_that_is_not_what_its_columns_say_keeps_its_name_and_its_status() {
    for (machine_id, harness_key) in [("desk", "cursor"), ("laptop", "codex")] {
        let mut store = Store::new();
        store.import(&[session("one", 1)], MORNING);
        let mut other = session("two", 1);
        other.source.harness_key = harness_key.to_owned();
        let of_other = RowMachine {
            id: machine_id.to_owned(),
            ..desk()
        };
        import_batch(&mut store.writer, &of_other, vec![other], instant(MORNING)).unwrap();
        Connection::open(&store.path)
            .unwrap()
            .execute_batch(
                "UPDATE usage_rows SET row_json = (SELECT row_json FROM usage_rows WHERE source_session_id = 'two')
                 WHERE source_session_id = 'one'",
            )
            .unwrap();
        let before = store.rows("usage_rows");
        let ids = ["one".to_owned()];
        let retired = retire_sessions(&mut store.writer, &desk(), "codex", &ids, instant(SAME_HOUR)).unwrap();
        assert_eq!((retired.retired, retired.skipped), (0, 1), "{machine_id}");
        assert_eq!(store.rows("usage_rows"), before);

        let workshop = RowMachine {
            label: "Workshop".to_owned(),
            ..desk()
        };
        let named = update_machine_label(&mut store.writer, &workshop, instant(SAME_HOUR)).unwrap();
        assert_eq!(named.skipped_rows, usize::from(machine_id != "desk"), "{machine_id}");
    }
}

#[test]
fn a_row_that_a_merge_brought_becomes_ours_when_this_machine_reads_the_same() {
    let mut store = Store::new();
    store.import(&[session("one", 1)], MORNING);
    Connection::open(&store.path)
        .unwrap()
        .execute_batch("UPDATE usage_rows SET source_authority = 'portable-opaque'")
        .unwrap();
    let generation = store.generation();
    assert_eq!(store.import(&[session("one", 1)], SAME_HOUR).updated, 1);
    assert_eq!(
        store.read::<String>("SELECT source_authority FROM usage_rows"),
        ["local-observed"]
    );
    assert_eq!(store.generation(), generation + 1);
}

/// What stands beside a row for the list of machines is written again when it is not what the row says.
#[test]
fn a_row_that_did_not_change_is_seen_again_when_its_columns_differ() {
    let of_another_day = "active_date = '2026-01-01T00:00:00.000Z'";
    for damage in [
        "machine_label = 'Old name'",
        "fleet_metadata_valid = 0",
        "last_seen_at = 'no instant'",
        of_another_day,
    ] {
        let mut store = Store::new();
        store.import(&[session("one", 1)], MORNING);
        Connection::open(&store.path)
            .unwrap()
            .execute_batch(&format!("UPDATE usage_rows SET {damage}"))
            .unwrap();
        // A trigger took the name off with the last two, and a row without its name is written again for that alone.
        if damage.contains("last_seen_at") || damage == of_another_day {
            Connection::open(&store.path)
                .unwrap()
                .execute_batch("UPDATE usage_rows SET machine_label = 'Desk', fleet_metadata_valid = 1")
                .unwrap();
        }
        let import = store.import(&[session("one", 1)], SAME_HOUR);
        assert!(import.unchanged == 1 && import.is_fleet_changed, "{damage}");
        assert_eq!(
            store.read::<String>("SELECT machine_label || fleet_metadata_valid || last_seen_at FROM usage_rows"),
            [format!("Desk1{SAME_HOUR}")]
        );
    }
}
