//! What each language publishes of the same store: the same served report, but for the id of its revision.

use std::cell::Cell;
use std::collections::BTreeMap;
use std::convert::Infallible;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use ai_usage_config::files::ConfigFiles;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::served::{
    Findings, Publication, PublicationOutcome, PublishError, ReportSettings, publish, retain,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::TempDir;

use crate::older_stores::{Contents, contents_of};
use crate::{ask_typescript, reading};

const NOW: &str = "2026-11-02T11:00:00.000Z";
const OURS: &str = "store of rust";
const THEIRS: &str = "store of typescript";

/// A home with a configuration, and places where Sessions worked.
struct Machine {
    directory: TempDir,
}

impl Machine {
    fn new(config: &Value) -> Self {
        let machine = Self {
            directory: TempDir::new().unwrap(),
        };
        machine.configure(config);
        // A repository with a worktree beside it.
        let worktree = machine.path("repository/.git/worktrees/tree");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join("commondir"), "../..\n").unwrap();
        fs::create_dir(machine.path("tree")).unwrap();
        fs::write(machine.path("tree/.git"), format!("gitdir: {}\n", worktree.display())).unwrap();
        machine
    }

    fn configure(&self, config: &Value) {
        let file = self.config().home_config();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, config.to_string()).unwrap();
    }

    fn path(&self, name: &str) -> PathBuf {
        self.directory.path().canonicalize().unwrap().join(name)
    }

    fn config(&self) -> ConfigFiles {
        ConfigFiles::new(&self.path("home"), &self.path("installation"))
    }

    fn settings(&self) -> ReportSettings {
        ReportSettings::of(&self.config().read_effective().unwrap())
    }

    fn store(&self, name: &str) -> PathBuf {
        self.path(name).join("usage.sqlite")
    }

    /// Fills a store for each language with the same rows, and tells how many of them there are.
    fn fill(&self, seed: u32, count: u32, more: Value) -> u64 {
        make_private(&self.path(OURS));
        make_private(&self.path(THEIRS));
        let mut asked = json!({
            "count": count,
            "dbPath": self.store(OURS),
            "readings": [reading(10, 20), reading(20, 30)],
            "seed": seed,
            "trees": [self.path("tree"), self.path("repository")],
        });
        if let (Value::Object(asked), Value::Object(more)) = (&mut asked, more) {
            asked.extend(more);
        }
        let made = ask_typescript("fill", &asked);
        fs::copy(self.store(OURS), self.store(THEIRS)).unwrap();
        made["local"].as_u64().unwrap() + made["peer"].as_u64().unwrap()
    }

    fn publish_in_typescript(&self, now: &str) -> Value {
        ask_typescript(
            "publish",
            &json!({
                "dbPath": self.store(THEIRS),
                "home": self.path("home"),
                "installation": self.path("installation"),
                "now": now,
            }),
        )
    }

    fn publish(&self, now: &str) -> Result<Publication, PublishError<Infallible>> {
        self.publish_with(|| self.settings(), now)
    }

    fn publish_with(
        &self,
        settings: impl Fn() -> ReportSettings,
        now: &str,
    ) -> Result<Publication, PublishError<Infallible>> {
        let now = now.parse().unwrap();
        let mut writer = StoreWriter::open(&self.store(OURS), &Clock::from_environment().unwrap()).unwrap();
        publish(&mut writer, || Ok(settings()), now, &mut Findings::default())
    }

    /// Deletes the reports that nobody reads any more, and gives the text of a failure.
    fn retain(&self, now: &str) -> Option<String> {
        let mut writer = StoreWriter::open(&self.store(OURS), &Clock::from_environment().unwrap()).unwrap();
        let failure = retain(&mut writer, now.parse().unwrap()).err()?;
        Some(failure.to_string())
    }

    /// Has a statement run in both stores.
    fn execute(&self, statement: &str) {
        for store in [OURS, THEIRS] {
            let store = Connection::open(self.store(store)).unwrap();
            assert_ne!(store.execute(statement, []).unwrap(), 0, "{statement}");
        }
    }

    /// Publishes in both languages, and finds the same rows in both stores. The texts of two refusals are returned.
    fn publish_twice(&self, now: &str) -> Result<Publication, (String, String)> {
        let theirs = self.publish_in_typescript(now);
        let ours = self.publish(now);
        let retention = ours.as_ref().ok().and_then(|_| self.retain(now));
        assert_same_rows(&contents(&self.store(OURS)), &contents(&self.store(THEIRS)));
        let is_inside = |store: &str| store.replace(&self.path("").display().to_string(), "");
        let ours = ours.map_err(|error| {
            let theirs = theirs["failure"].as_str().unwrap();
            (is_inside(&error.to_string()), is_inside(theirs))
        })?;
        let without = |text: &str, store| text.replace(&self.store(store).display().to_string(), "");
        assert_eq!(
            retention.map(|failure| without(&failure, OURS)),
            theirs["retention"].as_str().map(|failure| without(failure, THEIRS)),
            "{now}"
        );
        assert_eq!(
            json!([
                ours.row_count,
                ours.rows_bytes,
                ours.desktop_titles_skipped,
                format!("{:.3}", ours.published_at),
                ours.outcome == PublicationOutcome::New,
                ours.outcome == PublicationOutcome::Renewed,
            ]),
            json!([
                theirs["rowCount"],
                theirs["rowsBytes"],
                theirs.get("claudeDesktopTitlesSkipped").unwrap_or(&json!(0)),
                theirs["publishedAt"],
                theirs["changed"],
                theirs["renewed"],
            ])
        );
        Ok(ours)
    }
}

fn make_private(directory: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    fs::create_dir(directory).unwrap();
    fs::set_permissions(directory, fs::Permissions::from_mode(0o700)).unwrap();
}

/// Every row of the store, with a number in place of the name of each revision.
fn contents(store: &Path) -> BTreeMap<String, Vec<String>> {
    let Contents { rows, .. } = contents_of(store);
    let revisions = rows.get("served_report_revisions").into_iter().flatten();
    let revisions: Vec<String> = revisions
        .map(|row| row.split(", ").next().unwrap().to_owned())
        .collect();
    let numbered = |row: String| {
        let revisions = revisions.iter().enumerate();
        revisions.fold(row, |row, (number, revision)| {
            row.replace(revision, &format!("'revision {number}'"))
        })
    };
    rows.into_iter()
        .map(|(table, rows)| {
            let mut rows: Vec<String> = rows.into_iter().map(numbered).collect();
            // Some tables are in the order of the names of the revisions.
            rows.sort();
            (table, rows)
        })
        .collect()
}

fn assert_same_rows(ours: &BTreeMap<String, Vec<String>>, theirs: &BTreeMap<String, Vec<String>>) {
    let tables = |rows: &BTreeMap<String, Vec<String>>| rows.keys().cloned().collect::<Vec<_>>();
    assert_eq!(tables(ours), tables(theirs));
    let mut differences = Vec::new();
    for (table, theirs) in theirs {
        let ours = &ours[table];
        assert_eq!(ours.len(), theirs.len(), "{table}");
        let rows = ours.iter().zip(theirs).enumerate();
        let other = rows.filter(|(_, (ours, theirs))| ours != theirs);
        differences.extend(other.map(|(row, (ours, theirs))| {
            let place = first_difference(ours, theirs);
            format!(
                "{table}, row {row}: ours is {}\n  and theirs {}",
                around(ours, place),
                around(theirs, place)
            )
        }));
    }
    let shown = differences
        .iter()
        .take(12)
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(differences.is_empty(), "{} rows differ\n{shown}", differences.len());
}

fn first_difference(left: &str, right: &str) -> usize {
    left.chars()
        .zip(right.chars())
        .take_while(|(left, right)| left == right)
        .count()
}

fn around(text: &str, place: usize) -> String {
    text.chars().skip(place.saturating_sub(60)).take(160).collect()
}

fn configuration() -> Value {
    json!({
        "projectAliases": [
            { "match": ["*/É"], "name": "Accent" },
            { "match": ["nothing-*"], "name": "Nobody" },
            { "match": ["STRASSE", "ΣΑΣ*"], "name": "Streets" },
        ],
        "projectGroups": [
            { "id": "repository", "name": "Repository", "sources": [{ "project": "repository" }] },
            { "id": "both", "name": "Both \"machines\"", "sources": [
                { "machineId": "machine-one", "project": "a" }, { "project": "nowhere" },
            ] },
            { "id": "none", "name": "None", "sources": [{ "project": "nobody", "sourcePath": "/nowhere" }] },
        ],
    })
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_report_is_published_the_same_in_both_languages() {
    for (seed, count, config) in [(1, 0, json!({})), (2, 150, json!({})), (3, 400, configuration())] {
        let machine = Machine::new(&config);
        let made = machine.fill(seed, count, json!({}));
        let published = machine.publish_twice(NOW).unwrap();
        assert_eq!(published.outcome, PublicationOutcome::New);
        assert!(published.row_count <= made);
    }
}

/// The days and hours of a report are those of the host, whose zone may have an older name than reports use, and one that
/// its own database lacks.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_host_in_another_zone_publishes_the_same_in_both_languages() {
    let zones = tempfile::tempdir().unwrap();
    std::fs::write(zones.path().join("UTC"), "TZif").unwrap();
    let mut test = Command::new(std::env::current_exe().unwrap());
    test.args(["--exact", "--include-ignored"])
        .arg("reports::a_report_is_published_the_same_in_both_languages")
        .env("TZ", "Asia/Calcutta")
        .env("TZDIR", zones.path());
    let ran = test.output().unwrap();
    let said = String::from_utf8_lossy(&ran.stdout);
    assert!(ran.status.success() && said.contains("1 passed"), "{said}");
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_report_is_renewed_replaced_and_deleted_at_the_same_time_in_both_languages() {
    let machine = Machine::new(&json!({}));
    machine.fill(4, 60, json!({}));
    let first = machine.publish_twice(NOW).unwrap();
    let later = machine.publish_twice("2026-11-02T11:03:00.000Z").unwrap();
    assert_eq!(
        (later.outcome, later.published_at),
        (PublicationOutcome::Unchanged, first.published_at)
    );
    let renewed = machine.publish_twice("2026-11-02T11:04:00.000Z").unwrap();
    assert_eq!(
        (renewed.outcome, &renewed.revision),
        (PublicationOutcome::Renewed, &first.revision)
    );
    // The clock was set back.
    let earlier = machine.publish_twice("2026-11-02T10:00:00.000Z").unwrap();
    assert_eq!(earlier.outcome, PublicationOutcome::Unchanged);

    // The first one is kept for its readers until 11:09.
    machine.configure(&configuration());
    let replaced = machine.publish_twice("2026-11-02T11:05:00.000Z").unwrap();
    assert_eq!(replaced.outcome, PublicationOutcome::New);
    let revisions = |machine: &Machine| contents(&machine.store(OURS))["served_report_revisions"].len();
    assert_eq!(revisions(&machine), 2);
    machine.publish_twice("2026-11-02T11:08:59.999Z").unwrap();
    assert_eq!(revisions(&machine), 2);
    machine.publish_twice("2026-11-02T11:09:00.000Z").unwrap();
    assert_eq!(revisions(&machine), 1);

    // More than are kept, in less time than they are.
    for second in 1..5 {
        machine.configure(&json!({"projectAliases": [{"match": ["a"], "name": format!("Name {second}")}]}));
        machine
            .publish_twice(&format!("2026-11-02T11:10:0{second}.000Z"))
            .unwrap();
    }
    assert_eq!(revisions(&machine), 3);
}

/// A clock that was set back leaves reports of a time to come. They count among the three that are kept.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn as_many_reports_are_kept_after_the_clock_was_set_back_in_both_languages() {
    let kept_after = |times: &[&str]| {
        let machine = Machine::new(&json!({}));
        machine.fill(4, 20, json!({}));
        let publish = |(number, now): (usize, &&str)| {
            machine.configure(&json!({"projectAliases": [{"match": ["a"], "name": format!("Name {number}")}]}));
            machine.publish_twice(&format!("2026-11-02T{now}.000Z")).unwrap();
            contents(&machine.store(OURS))["served_report_revisions"].len()
        };
        times.iter().enumerate().map(publish).collect::<Vec<_>>()
    };
    // The one that gives way is of the time before.
    let a_moment = ["11:00:00", "11:01:00", "11:02:00", "11:01:30", "11:01:40", "11:01:50"];
    assert_eq!(kept_after(&a_moment), [1, 2, 3, 3, 3, 3]);
    // It is of a time to come, and stays with all of them until its time has come.
    let an_hour = ["11:00:00", "11:01:00", "11:02:00", "10:00:00", "10:07:00", "11:03:00"];
    assert_eq!(kept_after(&an_hour), [1, 2, 3, 4, 5, 3]);
}

/// A report of settings that are not those of the configuration any more is served to nobody.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_configuration_that_changes_meanwhile_is_the_one_of_the_report() {
    let machine = Machine::new(&json!({}));
    machine.fill(4, 20, json!({}));
    let settings = |number: u32| {
        machine.configure(&json!({"projectAliases": [{"match": ["a"], "name": format!("Name {number}")}]}));
        machine.settings()
    };
    let reads = Cell::new(0);
    let changing_until = |last: u32| {
        reads.set(0);
        let reads = &reads;
        move || {
            reads.set(reads.get() + 1);
            settings(reads.get().min(last))
        }
    };
    machine.publish_with(changing_until(2), NOW).unwrap();
    assert_eq!(reads.get(), 3);
    let published = contents(&machine.store(OURS));
    assert_eq!(published["served_report_revisions"].len(), 1);
    assert!(published["served_report_local_context"][0].contains("Name 2"));

    // It is not made again for ever.
    let refused = machine
        .publish_with(changing_until(100), "2026-11-02T11:01:00.000Z")
        .unwrap_err();
    assert!(refused.to_string().contains("The configuration changed"), "{refused}");
    assert_eq!(reads.get(), 4);
    assert_eq!(contents(&machine.store(OURS)), published);
}

/// Readers go on with the report before.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn what_no_reader_could_read_is_refused_in_both_languages() {
    // A review whose Session is not in the report.
    let machine = Machine::new(&json!({}));
    machine.fill(10, 60, json!({"origins": ["classifier"]}));
    let (ours, theirs) = machine.publish_twice(NOW).unwrap_err();
    assert_eq!(ours.replace(OURS, THEIRS), theirs);
    assert!(theirs.contains("has no resolvable parent session"), "{theirs}");

    // A sum of durations that is no whole number of milliseconds.
    let machine = Machine::new(&json!({}));
    machine.fill(2, 20, json!({"durations": [1.5]}));
    let (ours, theirs) = machine.publish_twice(NOW).unwrap_err();
    assert!(ours.contains("durationMs"), "{ours}");
    assert!(
        theirs.contains("Report payload contains invalid required fields"),
        "{theirs}"
    );

    // Costs whose sum is larger than any number, and names that an overview cannot show.
    let segment = json!({
        "costApprox": 1e308, "costKnown": true, "model": "o3", "tokCr": 0, "tokCw": 0, "tokIn": 1, "tokOut": 0,
    });
    for (change, expected) in [
        (json!({"modelSegments": [segment]}), "it is no finite number"),
        (
            json!({"cost": {"_tag": "ActualCost", "amount": 1e308}}),
            "no sum of its cost_actual",
        ),
        (json!({"costQuota": 1e308}), "no sum of its cost_quota"),
        (json!({"harness": " Codex "}), "whose name an overview cannot show"),
    ] {
        let machine = Machine::new(&json!({}));
        machine.fill(2, 20, json!({"change": change}));
        let (ours, theirs) = machine.publish_twice(NOW).unwrap_err();
        assert!(ours.contains(expected), "{change}: {ours}\n{theirs}");
    }
}

/// Nothing that Claude Desktop says of a Session is used when one part of it breaks a rule.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_desktop_session_that_breaks_a_rule_names_nothing_in_both_languages() {
    let changes = [
        "account_directory = ' '",
        "branch = printf('%257s', 'x')",
        "completed_turns = 1.5",
        "completed_turns = NULL",
        "created_at = 'yesterday'",
        "created_at = '2026-10-19T08:00:00'",
        "cwd = ''",
        "file_path = printf('%4097s', 'x')",
        "format = 'claude-desktop-session-v2'",
        "latest_user_frame_at = 'soon'",
        "latest_user_frame_at = '2026-10-19'",
        "title = printf('%257s', 'x')",
        "title = x'00'",
        "title_source = 'person'",
        "worktree_path = ''",
        // Nothing is said of a turn without its status, nor of an origin without its Session.
        "status_detail = printf('%513s', 'x')",
        "status_category = 'completed'",
        "status_category = 'completed', status_detail = '', summarizes_uuid = 'x'",
        "status_category = 'running', status_detail = ''",
        "spawned_from_title = printf('%257s', 'x')",
        "spawned_from_session_id = ' '",
        "spawned_from_session_id = 'local_1', spawned_from_side_session = 1",
        "prior_cli_session_ids_json = 'null'",
        "prior_cli_session_ids_json = '['",
        "prior_cli_session_ids_json = '[\"session-5\", \"\"]'",
        "prior_cli_session_ids_json = '[]'",
        "written_branches_json = '{}'",
        "written_branches_json = '[\"main\", 1]'",
        "open_suggestions_json = '[{\"id\": \"a\", \"title\": \"b\", \"later\": 1, \"createdAt\": 0}]'",
        "open_suggestions_json = '[{\"id\": \"a\"}]'",
        "open_suggestions_json = '[{\"id\": \"a\", \"title\": \"b\", \"expiresAt\": true}]'",
        "resolved_suggestions_json = '{\"a\": \"dismissed\", \" \": \"started_notified\"}'",
        "resolved_suggestions_json = '{\"\": \"dismissed\"}'",
        "resolved_suggestions_json = '{\"a\": \"later\"}'",
        "side_session_notes_json = '[{\"at\": 9e15, \"report\": \"\", \"sessionId\": \"a\", \"title\": \"\"}]'",
        "side_session_notes_json = '[{\"at\": 8e15, \"report\": \"\", \"sessionId\": \"a\", \"title\": \"\"}]'",
        "declared_pull_requests_json = '[{\"host\": \"h\", \"number\": 0, \"repository\": \"r\", \"state\": \"s\"}]'",
        "declared_pull_requests_json = '[{\"host\": \"h\", \"number\": 1.0, \"repository\": \"r\", \"state\": \"s\"}]'",
        "declared_pull_requests_json = '[{\"host\": \"h\", \"number\": 1, \"own\": 1, \"repository\": \"r\", \"state\": \"s\"}]'",
    ];
    let machine = Machine::new(&json!({}));
    machine.fill(6, 200, json!({"change": {"name": "", "titleSource": "id"}}));
    machine.execute("UPDATE claude_desktop_sessions SET title = 'Title ' || id");
    for (id, change) in (1..).zip(changes) {
        machine.execute(&format!("UPDATE claude_desktop_sessions SET {change} WHERE id = {id}"));
    }
    let published = machine.publish_twice(NOW).unwrap();
    assert_eq!(published.desktop_titles_skipped, 26);
}

/// A later version may store what this one does not know, and a disk may lose what was stored.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_session_that_cannot_be_read_is_left_out_in_both_languages() {
    let damages = [
        ("row_json = '{}'", 16),
        ("row_json = '['", 16),
        ("row_json = json_set(row_json, '$.name', 'another name')", 16),
        ("row_json = json_set(row_json, '$.later', 'unknown')", 16),
        // These are read from the JSON.
        ("row_key = 'another key', content_hash = 'another hash'", 17),
    ];
    for (damage, left) in damages {
        let machine = Machine::new(&json!({}));
        assert_eq!(machine.fill(2, 20, json!({})), 17);
        machine.execute(&format!("UPDATE usage_rows SET {damage} WHERE rowid = 3"));
        assert_eq!(machine.publish_twice(NOW).unwrap().row_count, left, "{damage}");
    }
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn savings_that_cannot_be_read_are_left_out_in_both_languages() {
    let damages = [
        "schema_version = 2",
        "schema_version = 'x'",
        "content_hash = 'x'",
        "content_hash = x'00'",
        "payload_json = '{'",
        "payload_json = CAST(payload_json AS BLOB)",
    ];
    for damage in damages {
        let machine = Machine::new(&json!({}));
        machine.fill(2, 20, json!({}));
        let before = machine.publish_twice(NOW).unwrap().rows_bytes;
        machine.execute(&format!("UPDATE usage_row_enrichments SET {damage}"));
        machine.execute("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'");
        let after = machine.publish_twice("2026-11-02T11:00:10.000Z").unwrap().rows_bytes;
        assert!(after < before, "{damage}");
    }
}

/// Nothing changed since, but readers could not use the report.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_damaged_report_is_replaced_in_both_languages() {
    let damages = [
        "UPDATE served_report_rows SET source_row_json = '{}' WHERE ordinal = 3",
        "DELETE FROM served_report_rows WHERE ordinal = 3",
        "UPDATE served_report_rows SET row_json = '{}' WHERE ordinal = 3",
        "UPDATE served_report_rows SET row_json = json_set(row_json, '$.freshTokens', -1) WHERE ordinal = 3",
        "UPDATE served_report_rows SET row_json = json_remove(row_json, '$.sortDate') WHERE ordinal = 3",
        "UPDATE served_report_rows SET cost_approx = -1 WHERE ordinal = 3",
        "UPDATE served_report_rows SET fresh_tokens = -1 WHERE ordinal = 3",
        "UPDATE served_report_rows SET lines_added = -1 WHERE ordinal = 3",
        "UPDATE served_report_rows SET sort_ambiguous = 1.5 WHERE ordinal = 3",
        "UPDATE served_report_rows SET turns = -1 WHERE ordinal = 3",
        "UPDATE served_report_rows SET active_time = 1e308 WHERE ordinal = 3",
        "UPDATE served_session_model_segments SET cost_approx = -1 WHERE ordinal = 3",
        "UPDATE served_session_model_segments SET unpriced_fresh_tokens = 1.5 WHERE ordinal = 3",
        "UPDATE served_report_local_context SET machine_label = 'x'",
        "UPDATE served_report_revisions SET generated_at = 'x'",
        "UPDATE served_report_support SET support_json = '{}'",
        "DELETE FROM served_report_local_context",
        "UPDATE served_report_revisions SET projection_schema_version = 17",
        "UPDATE served_report_revisions SET row_count = row_count + 1",
        "DELETE FROM served_report_current",
    ];
    let machine = Machine::new(&json!({}));
    machine.fill(2, 20, json!({}));
    machine.publish_twice(NOW).unwrap();
    for (second, damage) in (10..).zip(damages) {
        machine.execute(damage);
        let published = machine
            .publish_twice(&format!("2026-11-02T11:00:{second}.000Z"))
            .unwrap();
        assert_eq!(published.outcome, PublicationOutcome::New, "{damage}");
    }
}

/// The queries that the TypeScript publisher tries notice one of these only when they meet that row.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_report_with_a_column_that_no_projection_writes_is_replaced() {
    let damages = [
        "served_report_rows SET cost_quota = 'x'",
        "served_report_rows SET tok_in = 1e308",
        "served_report_rows SET tok_cr = 1.5",
        "served_session_model_segments SET tok_out = -1",
    ];
    let machine = Machine::new(&json!({}));
    machine.fill(2, 20, json!({}));
    machine.publish_twice(NOW).unwrap();
    for (second, damage) in (10..).zip(damages) {
        machine.execute(&format!("UPDATE {damage} WHERE ordinal = 3"));
        let outcome = || {
            machine
                .publish(&format!("2026-11-02T11:00:{second}.000Z"))
                .unwrap()
                .outcome
        };
        assert_eq!(outcome(), PublicationOutcome::New, "{damage}");
        assert_eq!(outcome(), PublicationOutcome::Unchanged);
    }
}
