//! The served report: when it is published anew, dated anew and deleted, and what it leaves out.
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

mod rows_steps;

use std::cell::Cell;
use std::fs;
use std::path::PathBuf;

use ai_usage_config::files::ConfigFiles;
use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store::merge_bundle::local_merge_bundle;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_batch;
use ai_usage_store_writer::rows::relabel::update_machine_label;
use ai_usage_store_writer::served::{
    Findings, Publication, PublicationOutcome, PublishError, ReportSettings, RetainedRevisions, current, publish,
    retain,
};
use jiff::Timestamp;
use rows_steps::{clock, collected};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tempfile::TempDir;

const MACHINE: &str = "machine-one";
const MORNING: &str = "2026-11-02T08:00:00.000Z";

/// A store of this machine, beside the configuration that its reports are made with.
struct Machine {
    _directory: TempDir,
    root: PathBuf,
    writer: StoreWriter,
}

impl Machine {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let mut writer = StoreWriter::open(&root.join("usage.sqlite"), &clock()).unwrap();
        update_machine_label(&mut writer, &machine(MACHINE), at(MORNING)).unwrap();
        Self {
            _directory: directory,
            root,
            writer,
        }
    }

    /// One that has these Sessions.
    fn with(rows: &[UsageRow]) -> Self {
        let mut made = Self::new();
        made.import(MACHINE, rows);
        made
    }

    fn import(&mut self, origin: &str, rows: &[UsageRow]) {
        let imported = import_batch(&mut self.writer, &machine(origin), rows.to_vec(), at(MORNING)).unwrap();
        assert_eq!(imported.inserted, rows.len());
    }

    /// The report of a configuration is another one when its aliases are.
    fn configure(&self, alias: &str) {
        let file = self.files().home_config();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let config = json!({ "projectAliases": [{ "match": ["nothing-*"], "name": alias }] });
        fs::write(file, config.to_string()).unwrap();
    }

    fn files(&self) -> ConfigFiles {
        ConfigFiles::new(&self.root.join("home"), &self.root.join("installation"))
    }

    fn settings(&self) -> ReportSettings {
        ReportSettings::of(&self.files().read_effective().unwrap())
    }

    /// As an engine publishes that has just started: it has looked at no revision yet.
    fn try_publish(&mut self, now: &str) -> Result<Publication, StoreError> {
        let settings = self.settings();
        let published = publish(
            &mut self.writer,
            || Ok::<_, StoreError>(settings.clone()),
            at(now),
            &mut Findings::default(),
        );
        published.map_err(|error| match error {
            PublishError::Settings(error) | PublishError::Store(error) => error,
        })
    }

    fn publish(&mut self, now: &str) -> Publication {
        self.try_publish(now).unwrap()
    }

    fn retain(&mut self, now: &str) -> RetainedRevisions {
        retain(&mut self.writer, at(now)).unwrap()
    }

    fn open(&self) -> Connection {
        Connection::open(self.root.join("usage.sqlite")).unwrap()
    }

    /// Does what this program never does.
    fn damage(&self, statement: &str) {
        assert_ne!(self.open().execute(statement, []).unwrap(), 0, "{statement}");
    }

    fn texts(&self, query: &str) -> Vec<String> {
        let store = self.open();
        let mut statement = store.prepare(query).unwrap();
        let texts = statement.query_map([], |row| row.get(0)).unwrap();
        texts.collect::<Result<_, _>>().unwrap()
    }

    /// What another machine is given to take in.
    fn file_for_others(&self) -> String {
        let store = StoreSnapshot::open(&self.root.join("usage.sqlite")).unwrap();
        local_merge_bundle(&store, MORNING).unwrap().pieces.concat()
    }

    /// The names of the revisions, the latest one first.
    fn revisions(&self) -> Vec<String> {
        self.texts("SELECT revision FROM served_report_revisions ORDER BY published_at DESC, revision DESC")
    }

    /// What is served of each Session, as its id and then its name.
    fn names(&self) -> Vec<(String, String)> {
        let rows = self.texts(
            "SELECT row_json FROM served_report_rows JOIN served_report_current USING (revision) ORDER BY ordinal",
        );
        let text = |row: &Value, pointer: &str| row.pointer(pointer).unwrap().as_str().unwrap().to_owned();
        let rows = rows.iter().map(|row| serde_json::from_str(row).unwrap());
        rows.map(|row: Value| (text(&row, "/source/sourceSessionId"), text(&row, "/name")))
            .collect()
    }
}

fn machine(id: &str) -> RowMachine {
    RowMachine {
        id: id.to_owned(),
        label: id.to_owned(),
    }
}

fn at(text: &str) -> Timestamp {
    text.parse().unwrap()
}

/// A Session of Claude Code that has no better name than its id.
fn session(id: &str) -> UsageRow {
    changed(id, &json!({}))
}

fn changed(id: &str, change: &Value) -> UsageRow {
    let mut row = json!({
        "calls": 1, "costActual": null, "costApprox": 0.5, "costKnown": true, "date": "2026-11-01T09:00:00.000Z",
        "durationMs": 60_000, "endDate": "2026-11-01T09:01:00.000Z", "harness": "Claude Code", "linesAdded": 1,
        "linesDeleted": null, "model": "claude-opus-4-8", "name": format!("claude {id}"), "project": "ai-usage",
        "provider": "Anthropic", "source": { "harnessKey": "claude", "sourceSessionId": id }, "titleSource": "id",
        "tokCr": 0, "tokCw": 0, "tokIn": 100, "tokOut": 10, "tools": 0, "turns": 1,
    });
    let members = row.as_object_mut().unwrap();
    members.extend(change.as_object().unwrap().clone());
    collected(&row)
}

fn three_sessions() -> Vec<UsageRow> {
    ["one", "two", "three"].map(session).to_vec()
}

#[test]
fn a_report_that_says_the_same_is_dated_anew_only_when_it_would_soon_expire() {
    let mut machine = Machine::with(&three_sessions());
    let first = machine.publish("2026-11-02T11:00:00.000Z");
    assert_eq!(
        (first.outcome, first.row_count, first.previous),
        (PublicationOutcome::New, 3, None)
    );
    let served = "SELECT row_json || source_row_json || ordinal FROM served_report_rows";
    let rows = machine.texts(served);

    // It is kept for five minutes, and has a little more than one left.
    let same = machine.publish("2026-11-02T11:03:59.999Z");
    let expected = Publication {
        outcome: PublicationOutcome::Unchanged,
        previous: Some((3, first.rows_bytes)),
        ..first.clone()
    };
    assert_eq!(same, expected);
    let renewed = machine.publish("2026-11-02T11:04:00.000Z");
    let expected = Publication {
        outcome: PublicationOutcome::Renewed,
        published_at: at("2026-11-02T11:04:00.000Z"),
        ..expected
    };
    assert_eq!(renewed, expected);
    assert_eq!(machine.texts(served), rows, "nothing of it is written again");
    let moment = Some((first.revision.clone(), at("2026-11-02T11:04:00.000Z")));
    assert_eq!(current(&mut machine.writer).unwrap(), moment);

    // The clock was set back.
    let earlier = machine.publish("2026-11-02T10:00:00.000Z");
    assert_eq!(
        (earlier.outcome, earlier.published_at),
        (PublicationOutcome::Unchanged, renewed.published_at)
    );

    machine.import(MACHINE, &[session("four")]);
    let next = machine.publish("2026-11-02T11:05:00.000Z");
    assert_ne!(next.revision, first.revision);
    assert_eq!(
        (next.outcome, next.row_count, next.previous),
        (PublicationOutcome::New, 4, Some((3, first.rows_bytes)))
    );
}

#[test]
fn a_report_is_kept_for_its_readers_until_it_expires_and_the_current_one_for_ever() {
    let mut machine = Machine::with(&three_sessions());
    let first = machine.publish("2026-11-02T11:00:00.000Z");
    assert_eq!(machine.retain("2026-11-09T11:00:00.000Z"), RetainedRevisions::default());
    assert_eq!(machine.revisions(), [first.revision.as_str()]);

    machine.configure("Another");
    let second = machine.publish("2026-11-02T11:01:00.000Z");
    assert_eq!(second.outcome, PublicationOutcome::New);
    assert_eq!(machine.retain("2026-11-02T11:04:59.999Z"), RetainedRevisions::default());
    assert_eq!(machine.revisions(), [second.revision.as_str(), &first.revision]);
    let deleted = machine.retain("2026-11-02T11:05:00.000Z");
    assert_eq!((deleted.expired, deleted.deleted, deleted.deleted_rows), (0, 1, 3));
    assert!(deleted.deleted_bytes > 0);
    assert_eq!(machine.revisions(), [second.revision.as_str()]);
    for table in ["rows", "support", "local_context"] {
        let left = machine.texts(&format!("SELECT DISTINCT revision FROM served_report_{table}"));
        assert_eq!(left, [second.revision.as_str()], "{table}");
    }
}

/// More reports than are kept, in less time than they are.
#[test]
fn three_reports_are_kept_and_those_of_a_time_to_come_among_them() {
    let kept_after = |times: &[&str]| {
        let mut machine = Machine::with(&three_sessions());
        let publish = |(number, time): (usize, &&str)| {
            let now = format!("2026-11-02T{time}.000Z");
            machine.configure(&format!("Name {number}"));
            let published = machine.publish(&now);
            // What a clock that was set back leaves cannot expire before it was published, so this may fail.
            let is_retained = retain(&mut machine.writer, at(&now)).is_ok();
            let revisions = machine.revisions();
            assert!(revisions.contains(&published.revision), "{time}");
            (revisions.len(), is_retained)
        };
        times.iter().enumerate().map(publish).collect::<Vec<_>>()
    };
    let in_order = ["11:00:00", "11:00:01", "11:00:02", "11:00:03", "11:00:04"];
    assert_eq!(
        kept_after(&in_order),
        [(1, true), (2, true), (3, true), (3, true), (3, true)]
    );
    // The one that gives way is of the time before.
    let a_moment = ["11:00:00", "11:01:00", "11:02:00", "11:01:30", "11:01:40", "11:01:50"];
    let kept = kept_after(&a_moment).into_iter().map(|(kept, _)| kept);
    assert_eq!(kept.collect::<Vec<_>>(), [1, 2, 3, 3, 3, 3]);
    // It is of a time to come, and stays with all of them until its time has come.
    let an_hour = ["11:00:00", "11:01:00", "11:02:00", "10:00:00", "10:07:00", "11:03:00"];
    let kept = kept_after(&an_hour);
    assert_eq!(
        kept,
        [(1, true), (2, true), (3, true), (4, false), (5, false), (3, true)]
    );
}

/// Each limit by itself: what is over it goes at once, and the current report stays even if it is over it alone.
#[test]
fn reports_are_kept_up_to_a_number_of_rows_and_of_bytes() {
    const ROWS: i64 = 150_000;
    const BYTES: i64 = 1920 * 1024 * 1024;
    for (columns, most) in [("row_count", ROWS), ("projection_bytes", BYTES)] {
        let machine_with = |sizes: [i64; 3]| {
            let mut machine = Machine::with(&three_sessions());
            let mut names = Vec::new();
            for (number, size) in sizes.iter().enumerate() {
                machine.configure(&format!("Name {number}"));
                let revision = machine.publish(&format!("2026-11-02T11:00:0{number}.000Z")).revision;
                let sizes = "UPDATE served_report_revisions SET support_bytes = 0, projection_bytes = 0, row_count = 0";
                let store = machine.open();
                store
                    .execute(&format!("{sizes} WHERE revision = ?"), [&revision])
                    .unwrap();
                let size_one = format!("UPDATE served_report_revisions SET {columns} = ? WHERE revision = ?");
                store.execute(&size_one, params![size, revision]).unwrap();
                names.insert(0, revision);
            }
            (machine, names)
        };
        // The last one is current.
        let (mut machine, names) = machine_with([1, most - 2, 1]);
        assert_eq!(machine.retain("2026-11-02T11:00:03.000Z").deleted, 0, "{columns}");
        assert_eq!(machine.revisions(), names);
        for (sizes, deleted) in [([2, most - 2, 1], 1), ([0, most, 1], 2), ([0, 0, most + 1], 2)] {
            let (mut machine, names) = machine_with(sizes);
            let retained = machine.retain("2026-11-02T11:00:03.000Z");
            assert_eq!(
                (retained.expired, retained.deleted),
                (deleted, deleted),
                "{columns} {sizes:?}"
            );
            let left = names.len() - usize::try_from(deleted).unwrap();
            assert_eq!(machine.revisions(), names[..left], "{columns} {sizes:?}");
        }
    }
}

/// An engine that ends while it publishes can leave one. Nobody may read it, and another engine could still write it.
#[test]
fn a_report_that_was_never_completed_goes_some_minutes_later() {
    let mut machine = Machine::with(&three_sessions());
    let whole = machine.publish("2026-11-02T11:00:00.000Z").revision;
    let columns = "capture_fingerprint, private_capture_fingerprint, config_fingerprint, usage_store_generation,
        machine_fleet_generation, projection_schema_version, generated_at, segment_count, filter_key_count, rows_bytes,
        support_bytes, projection_bytes, row_count";
    for (name, second) in [("left behind", "00.000"), ("under way", "00.001")] {
        machine.damage(&format!(
            "INSERT INTO served_report_revisions ({columns}, revision, complete, published_at, expires_at)
             SELECT {columns}, '{name}', 0, published_at, expires_at FROM served_report_revisions
             WHERE revision = '{whole}'"
        ));
        let published = at(&format!("2026-11-02T11:01:{second}Z")).as_millisecond();
        machine.damage(&format!(
            "UPDATE served_report_revisions SET published_at = {published}, expires_at = {published} + 1
             WHERE revision = '{name}'"
        ));
    }
    let moment = Some((whole.clone(), at("2026-11-02T11:00:00.000Z")));
    assert_eq!(current(&mut machine.writer).unwrap(), moment);
    assert_eq!(machine.retain("2026-11-02T11:05:59.999Z").deleted, 0);
    let retained = machine.retain("2026-11-02T11:06:00.000Z");
    assert_eq!((retained.expired, retained.deleted), (0, 1));
    assert_eq!(machine.revisions(), ["under way", &whole]);
    assert_eq!(current(&mut machine.writer).unwrap(), moment);
}

/// A report of settings that are not those of the configuration any more is served to nobody.
#[test]
fn a_configuration_that_changes_meanwhile_is_the_one_of_the_report() {
    let mut machine = Machine::with(&three_sessions());
    let settings = |number: u32| {
        machine.configure(&format!("Name {number}"));
        machine.settings()
    };
    let all: Vec<_> = (0..=100).map(settings).collect();
    let reads = Cell::new(0);
    let mut publish_changing_until = |last: usize, now: &str| {
        reads.set(0);
        let read_settings = || {
            reads.set(reads.get() + 1);
            Ok::<_, StoreError>(all[reads.get().min(last)].clone())
        };
        let published = publish(&mut machine.writer, read_settings, at(now), &mut Findings::default());
        (published.map_err(|error| error.to_string()), reads.get())
    };
    let (published, reads) = publish_changing_until(2, "2026-11-02T11:00:00.000Z");
    assert_eq!((published.unwrap().outcome, reads), (PublicationOutcome::New, 3));
    // It is not made again for ever.
    let (refused, reads) = publish_changing_until(100, "2026-11-02T11:01:00.000Z");
    let refused = refused.unwrap_err();
    assert!(refused.contains("The configuration changed"), "{refused}");
    assert_eq!(reads, 4);
    let contexts = machine.texts("SELECT context_json FROM served_report_local_context");
    assert_eq!(contexts.len(), 1);
    assert!(contexts[0].contains("Name 2"), "{contexts:?}");
}

/// Nothing changed since, but readers could not use the report.
#[test]
fn a_damaged_report_is_published_again() {
    let damages = [
        "DELETE FROM served_report_rows WHERE ordinal = 1",
        "UPDATE served_report_rows SET source_row_json = '{}' WHERE ordinal = 1",
        "UPDATE served_report_rows SET row_json = '{}' WHERE ordinal = 1",
        "UPDATE served_report_rows SET row_json = json_set(row_json, '$.freshTokens', -1) WHERE ordinal = 1",
        "UPDATE served_report_rows SET row_json = json_remove(row_json, '$.sortDate') WHERE ordinal = 1",
        "UPDATE served_report_rows SET cost_approx = -1 WHERE ordinal = 1",
        "UPDATE served_report_rows SET cost_quota = 'x' WHERE ordinal = 1",
        "UPDATE served_report_rows SET fresh_tokens = -1 WHERE ordinal = 1",
        "UPDATE served_report_rows SET tok_in = 1e308 WHERE ordinal = 1",
        "UPDATE served_report_rows SET tok_cr = 1.5 WHERE ordinal = 1",
        "UPDATE served_report_rows SET lines_added = -1 WHERE ordinal = 1",
        "UPDATE served_report_rows SET sort_ambiguous = 1.5 WHERE ordinal = 1",
        "UPDATE served_report_rows SET turns = -1 WHERE ordinal = 1",
        "UPDATE served_report_rows SET active_time = 1e308 WHERE ordinal = 1",
        "UPDATE served_session_model_segments SET cost_approx = -1 WHERE ordinal = 1",
        "UPDATE served_session_model_segments SET unpriced_fresh_tokens = 1.5 WHERE ordinal = 1",
        "UPDATE served_session_model_segments SET tok_out = -1 WHERE ordinal = 1",
        "UPDATE served_report_local_context SET machine_label = 'x'",
        "UPDATE served_report_support SET support_json = '{}'",
        "DELETE FROM served_report_local_context",
        "UPDATE served_report_revisions SET generated_at = 'x'",
        "UPDATE served_report_revisions SET projection_schema_version = 17",
        "UPDATE served_report_revisions SET row_count = row_count + 1",
        "DELETE FROM served_report_current",
    ];
    for damage in damages {
        let mut machine = Machine::with(&three_sessions());
        let first = machine.publish("2026-11-02T11:00:00.000Z");
        machine.damage(damage);
        assert_eq!(current(&mut machine.writer).unwrap(), None, "{damage}");
        let second = machine.publish("2026-11-02T11:00:10.000Z");
        assert_eq!(second.outcome, PublicationOutcome::New, "{damage}");
        assert_ne!(second.revision, first.revision, "{damage}");
        assert_eq!((second.row_count, second.rows_bytes), (3, first.rows_bytes), "{damage}");
        assert_eq!(
            current(&mut machine.writer).unwrap(),
            Some((second.revision, at("2026-11-02T11:00:10.000Z"))),
            "{damage}"
        );
        let third = machine.publish("2026-11-02T11:00:20.000Z");
        assert_eq!(third.outcome, PublicationOutcome::Unchanged, "{damage}");
    }
}

/// Readers go on with the report before.
#[test]
fn a_report_that_no_reader_could_read_is_not_published() {
    let segment = json!({
        "costApprox": 1e308, "costKnown": true, "model": "claude-opus-4-8", "tokCr": 0, "tokCw": 0, "tokIn": 100,
        "tokOut": 10,
    });
    for (change, expected) in [
        (
            json!({ "costApprox": 1e308, "modelSegments": [segment] }),
            "it is no finite number",
        ),
        (json!({ "costActual": 1e308 }), "no sum of its cost_actual"),
        (json!({ "costQuota": 1e308 }), "no sum of its cost_quota"),
        (json!({ "harness": " Claude " }), "whose name an overview cannot show"),
    ] {
        let mut machine = Machine::with(&three_sessions());
        let first = machine.publish("2026-11-02T11:00:00.000Z");
        machine.import(MACHINE, &["four", "five"].map(|id| changed(id, &change)));
        let refused = machine.try_publish("2026-11-02T11:00:10.000Z").expect_err(expected);
        assert!(refused.to_string().contains(expected), "{change}: {refused}");
        assert_eq!(refused.reason(), StoreErrorReason::Corrupt, "{change}");
        assert_eq!(machine.revisions(), [first.revision], "{change}");
    }
}

/// A later version may store what this one does not know, and a disk may lose what was stored.
#[test]
fn a_session_that_cannot_be_read_is_left_out() {
    for (damage, left) in [
        ("row_json = '{}'", 2),
        ("row_json = '['", 2),
        ("row_json = json_set(row_json, '$.name', 'another name')", 2),
        ("row_json = json_set(row_json, '$.later', 'unknown')", 2),
        // These are read from the JSON.
        ("row_key = 'another key', content_hash = 'another hash'", 3),
    ] {
        let mut machine = Machine::with(&three_sessions());
        machine.damage(&format!("UPDATE usage_rows SET {damage} WHERE rowid = 2"));
        assert_eq!(machine.publish("2026-11-02T11:00:00.000Z").row_count, left, "{damage}");
    }
}

#[test]
fn savings_that_cannot_be_read_are_left_out() {
    let saved = |machine: &Machine| {
        let query = "SELECT COALESCE(SUM(json_extract(row_json, '$.rtkSavedTokens')), 0) || '' FROM served_report_rows
             JOIN served_report_current USING (revision)";
        machine.texts(query).remove(0)
    };
    for damage in [
        "schema_version = 2",
        "schema_version = 'x'",
        "content_hash = 'x'",
        "content_hash = x'00'",
        "payload_json = '{'",
        "payload_json = CAST(payload_json AS BLOB)",
    ] {
        let mut row = session("one");
        row.rtk = Some(ai_usage_domain::usage_row::RtkSavings {
            command_count: 2,
            input_tokens: 1000,
            output_tokens: 400,
            saved_tokens: 600,
        });
        let mut machine = Machine::with(&[row]);
        machine.publish("2026-11-02T11:00:00.000Z");
        assert_eq!(saved(&machine), "600", "{damage}");
        machine.damage(&format!("UPDATE usage_row_enrichments SET {damage}"));
        machine.damage("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'");
        let published = machine.publish("2026-11-02T11:00:10.000Z");
        assert_eq!((published.outcome, published.row_count), (PublicationOutcome::New, 1));
        assert_eq!(saved(&machine), "0", "{damage}");
    }
}

/// Stores what Claude Desktop says of a Session of Claude Code: its title is `Title of <id>`.
fn say_in_desktop(machine: &Machine, origin: &str, id: &str, prior: &str) {
    let moment = "2026-11-01T09:00:00.000Z";
    let write = "INSERT INTO claude_desktop_sessions (
            machine_id, desktop_session_id, account_directory, organization_directory, cli_session_id,
            prior_cli_session_ids_json, file_path, file_modified_at, observed_at, format, content_hash, title,
            title_source, created_at, last_activity_at, archived, completed_turns, cwd, written_branches_json,
            open_suggestions_json, resolved_suggestions_json, declared_pull_requests_json, side_session_notes_json,
            first_imported_at, last_imported_at)
        VALUES (?1, 'local_' || ?2, 'account-a', 'org-a', ?2, ?3, 'fixture.json', ?4, ?4, 'claude-desktop-session-v1',
            'hash', 'Title of ' || ?2, 'auto', ?4, ?4, 0, 3, '/work', '[]', '[]', '{}', '[]', '[]', ?4, ?4)";
    let store = machine.open();
    store.execute(write, params![origin, id, prior, moment]).unwrap();
}

fn named(id: &str, name: &str) -> (String, String) {
    (id.to_owned(), name.to_owned())
}

/// The ids of a machine and of a Session are texts of others. Written one after the other, those of two Sessions can read
/// the same.
#[test]
fn a_session_has_the_title_of_its_own_machine_or_none() {
    let mut machine = Machine::with(&[
        session("one"),
        changed("two", &json!({ "name": "Fix the parser", "titleSource": "ai" })),
        session("three"),
    ]);
    say_in_desktop(&machine, MACHINE, "one", "[]");
    say_in_desktop(&machine, MACHINE, "two", "[]");
    // Another Session of Claude Desktop, which went on from one that has none of its own.
    say_in_desktop(&machine, MACHINE, "later", r#"["three"]"#);
    say_in_desktop(&machine, "a", "none", r#"["b/c"]"#);
    machine.import("a/b", &[session("c")]);
    let published = machine.publish("2026-11-02T11:00:00.000Z");
    assert_eq!(published.desktop_titles_skipped, 0);
    let mut names = machine.names();
    names.sort();
    assert_eq!(
        names,
        [
            named("c", "claude c"),
            named("one", "Title of one"),
            named("three", "Title of later"),
            named("two", "Fix the parser"),
        ]
    );
    // Only the report has the titles: neither the store nor the file for another machine does.
    let stored = machine.texts("SELECT row_json FROM usage_rows").join("\n");
    for (place, text) in [("the store", stored), ("the file", machine.file_for_others())] {
        assert!(
            text.contains("claude one") && !text.contains("Title of"),
            "{place}: {text}"
        );
    }
}

/// What the Work view and the reviews keep is for this machine alone. Each table is filled here with a row that is like no
/// other, so that one that is added later is held to the same.
#[test]
fn only_the_sessions_and_the_limits_of_providers_leave_the_store() {
    const OF_THE_REPORT: [&str; 4] = ["provider_quota_", "served_", "sqlite_", "usage_"];
    let mut machine = Machine::with(&three_sessions());
    let store = machine.open();
    store
        .execute_batch("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON")
        .unwrap();
    let mut filled = Vec::new();
    for table in machine.texts("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name") {
        if OF_THE_REPORT.iter().any(|prefix| table.starts_with(prefix)) {
            continue;
        }
        let values = machine.texts(&format!(
            "SELECT CASE WHEN type = 'TEXT' THEN '''for nobody else''' ELSE '1' END FROM pragma_table_info('{table}')"
        ));
        let insert = format!("INSERT INTO {table} VALUES ({})", values.join(", "));
        assert_eq!(store.execute(&insert, []).unwrap(), 1, "{table}");
        filled.push(table);
    }
    assert!(filled.len() > 20, "{filled:?}");
    machine.publish("2026-11-02T11:00:00.000Z");
    for table in machine.texts("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'served_%'") {
        let columns = machine.texts(&format!(
            "SELECT 'COALESCE(' || name || ', '''')' FROM pragma_table_info('{table}')"
        ));
        let rows = machine.texts(&format!("SELECT {} FROM {table}", columns.join(" || ' ' || ")));
        assert!(!rows.is_empty(), "{table}");
        assert!(!rows.join("\n").contains("for nobody else"), "{table}: {rows:?}");
    }
    let file = machine.file_for_others();
    assert!(
        file.contains("claude one") && !file.contains("for nobody else"),
        "{file}"
    );
}

/// Nothing that Claude Desktop says of a Session is used when one part of it breaks a rule, and the report tells how often.
#[test]
fn a_desktop_session_that_breaks_a_rule_names_nothing_and_is_counted() {
    for (change, is_kept) in [
        ("title = 'Title of one'", true),
        ("account_directory = ' '", false),
        ("branch = printf('%257s', 'x')", false),
        ("completed_turns = 1.5", false),
        ("completed_turns = NULL", true),
        ("created_at = 'yesterday'", false),
        ("created_at = '2026-10-19T08:00:00'", true),
        ("cwd = ''", false),
        ("file_path = printf('%4097s', 'x')", false),
        ("format = 'claude-desktop-session-v2'", false),
        ("latest_user_frame_at = 'soon'", false),
        ("latest_user_frame_at = '2026-10-19'", true),
        ("title = printf('%257s', 'x')", false),
        ("title = x'00'", false),
        ("title_source = 'person'", false),
        ("worktree_path = ''", true),
        // Nothing is said of a turn without its status, nor of an origin without its Session.
        ("status_detail = printf('%513s', 'x')", true),
        ("status_category = 'completed'", false),
        (
            "status_category = 'completed', status_detail = '', summarizes_uuid = 'x'",
            true,
        ),
        ("status_category = 'running', status_detail = ''", false),
        ("spawned_from_title = printf('%257s', 'x')", true),
        ("spawned_from_session_id = ' '", false),
        (
            "spawned_from_session_id = 'local_1', spawned_from_side_session = 1",
            true,
        ),
        ("prior_cli_session_ids_json = 'null'", false),
        ("prior_cli_session_ids_json = '['", false),
        ("prior_cli_session_ids_json = '[\"session-5\", \"\"]'", false),
        ("written_branches_json = '{}'", false),
        ("written_branches_json = '[\"main\", 1]'", false),
        (
            "open_suggestions_json = '[{\"id\": \"a\", \"title\": \"b\", \"later\": 1, \"createdAt\": 0}]'",
            true,
        ),
        ("open_suggestions_json = '[{\"id\": \"a\"}]'", false),
        (
            "open_suggestions_json = '[{\"id\": \"a\", \"title\": \"b\", \"expiresAt\": true}]'",
            false,
        ),
        (
            "resolved_suggestions_json = '{\"a\": \"dismissed\", \" \": \"started_notified\"}'",
            true,
        ),
        ("resolved_suggestions_json = '{\"\": \"dismissed\"}'", false),
        ("resolved_suggestions_json = '{\"a\": \"later\"}'", false),
        (
            "side_session_notes_json = '[{\"at\": 9e15, \"report\": \"\", \"sessionId\": \"a\", \"title\": \"\"}]'",
            false,
        ),
        (
            "side_session_notes_json = '[{\"at\": 8e15, \"report\": \"\", \"sessionId\": \"a\", \"title\": \"\"}]'",
            true,
        ),
        (
            "declared_pull_requests_json =
                 '[{\"host\": \"h\", \"number\": 0, \"repository\": \"r\", \"state\": \"s\"}]'",
            false,
        ),
        (
            "declared_pull_requests_json =
                 '[{\"host\": \"h\", \"number\": 1.0, \"repository\": \"r\", \"state\": \"s\"}]'",
            true,
        ),
        (
            "declared_pull_requests_json =
                 '[{\"host\": \"h\", \"number\": 1, \"own\": 1, \"repository\": \"r\", \"state\": \"s\"}]'",
            false,
        ),
    ] {
        let mut machine = Machine::with(&[session("one")]);
        say_in_desktop(&machine, MACHINE, "one", "[]");
        machine.damage(&format!("UPDATE claude_desktop_sessions SET {change}"));
        let published = machine.publish("2026-11-02T11:00:00.000Z");
        let (name, skipped) = if is_kept {
            ("Title of one", 0)
        } else {
            ("claude one", 1)
        };
        assert_eq!(
            (machine.names(), published.desktop_titles_skipped),
            (vec![named("one", name)], skipped),
            "{change}"
        );
    }
}
