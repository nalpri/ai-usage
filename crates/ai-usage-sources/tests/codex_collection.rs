//! How a collection of Codex goes: what it reads again, what it keeps for the next time, and what it says when something
//! is in its way. `codex_sessions.rs` holds what it makes of the histories.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, Permissions};
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_sources::codex_sessions::{Budget, CodexCollection, CodexPlaces, collect};
use ai_usage_sources::input::HistoryFault;
use rusqlite::{Connection, Row};
use serde_json::json;
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const NOW: Instant = Instant::from_ms(1_790_000_000_000).unwrap();

struct Home {
    directory: TempDir,
    places: CodexPlaces,
}

impl Home {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let places = CodexPlaces::below(directory.path());
        fs::create_dir_all(&places.sessions).unwrap();
        Self { directory, places }
    }

    fn path(&self, id: &str) -> PathBuf {
        self.places.sessions.join(format!("rollout-{id}.jsonl"))
    }

    /// Always with the same date, so that only the caller says when a file changed.
    fn write(&self, id: &str, model: &str) -> PathBuf {
        let path = self.path(id);
        fs::write(&path, history(id, model)).unwrap();
        set_modified(&path, 1_780_000_000);
        path
    }

    fn collect(&self) -> CodexCollection {
        self.collect_within(&Budget::default())
    }

    fn collect_within(&self, budget: &Budget) -> CodexCollection {
        collect(&self.places, budget, NOW, &CancellationToken::new()).unwrap()
    }

    fn cached(&self) -> BTreeSet<PathBuf> {
        self.entries().into_keys().collect()
    }

    /// The files of the cache with their places in it. A file that is read again gets another one.
    fn entries(&self) -> BTreeMap<PathBuf, i64> {
        let cache = Connection::open(&self.places.cache).unwrap();
        let mut statement = cache.prepare("SELECT path, rowid FROM readings").unwrap();
        let read = |row: &Row<'_>| Ok((PathBuf::from(row.get::<_, String>(0)?), row.get(1)?));
        let entries = statement.query_map((), read).unwrap();
        entries.collect::<Result<_, _>>().unwrap()
    }
}

fn set_modified(path: &Path, seconds: u64) {
    let modified: SystemTime = UNIX_EPOCH + Duration::from_secs(seconds);
    let file = File::options().write(true).open(path).unwrap();
    file.set_modified(modified).unwrap();
}

fn history(id: &str, model: &str) -> String {
    let at = "2026-05-01T10:00:00.000Z";
    let used = json!({ "input_tokens": 90, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": 100 });
    let info = json!({ "total_token_usage": used, "last_token_usage": used });
    let records = [
        (
            "session_meta",
            json!({ "id": id, "cwd": "/work/alpha", "source": "cli" }),
        ),
        ("event_msg", json!({ "type": "task_started", "turn_id": "t" })),
        ("turn_context", json!({ "turn_id": "t", "model": model })),
        ("event_msg", json!({ "type": "token_count", "info": info })),
        ("event_msg", json!({ "type": "task_complete", "turn_id": "t" })),
    ];
    let lines =
        records.map(|(kind, payload)| format!(r#"{{"timestamp":"{at}","type":"{kind}","payload":{payload}}}"#) + "\n");
    lines.concat()
}

fn models(collection: CodexCollection) -> Vec<String> {
    collection.flatten().map(|row| row.model).collect()
}

fn operations(collection: &CodexCollection) -> Vec<&'static str> {
    collection.warnings.iter().map(|warning| warning.operation).collect()
}

#[test]
fn a_file_is_read_again_only_when_it_changed() {
    let home = Home::new();
    let path = home.write("a", "gpt-5.5");
    let expected: Vec<UsageRow> = home.collect().flatten().collect();
    let entries = home.entries();
    assert_eq!(home.collect().flatten().collect::<Vec<_>>(), expected);
    assert_eq!(home.entries(), entries);
    // It has the size and the date that it had.
    home.write("a", "gpt-5.2");
    assert_eq!(models(home.collect()), ["gpt-5.2"]);
    // Another file takes its place, as old and as long.
    let other = home.directory.path().join("other");
    fs::write(&other, history("a", "gpt-5.1")).unwrap();
    set_modified(&other, 1_780_000_000);
    fs::rename(&other, &path).unwrap();
    assert_eq!(models(home.collect()), ["gpt-5.1"]);
}

/// Of one Session, with a list and a call that name a Skill, and the same of another one without a date.
fn rollout_with_skill(skill: &str, lost: &str) -> String {
    let list = |skill: &str| {
        let text = format!("### Available skills\n- {skill}: Does it. (file: /opt/skills/{skill}/SKILL.md)");
        json!({ "type": "message", "role": "developer", "content": [{ "type": "input_text", "text": text }] })
    };
    let read = |skill: &str| {
        let arguments = json!({ "cmd": format!("cat /opt/skills/{skill}/SKILL.md") }).to_string();
        json!({ "type": "function_call", "name": "exec_command", "call_id": skill, "arguments": arguments })
    };
    let dated = [list(skill), read(skill)].map(|payload| {
        json!({ "timestamp": "2026-05-01T10:00:00.000Z", "type": "response_item", "payload": payload }).to_string()
    });
    let undated =
        [list(lost), read(lost)].map(|payload| json!({ "type": "response_item", "payload": payload }).to_string());
    history("a", "gpt-5.5") + &dated.join("\n") + "\n" + &undated.join("\n") + "\n"
}

#[test]
fn what_the_cache_knows_tells_the_same_of_the_skills() {
    let home = Home::new();
    for (name, skill, lost) in [("first", "alpha", "gamma"), ("second", "beta", "delta")] {
        let path = home.path(name);
        fs::write(&path, rollout_with_skill(skill, lost)).unwrap();
        set_modified(&path, 1_780_000_000);
    }
    let first = home.collect();
    let told: BTreeSet<(&str, &str)> = first
        .skill_evidence
        .observations
        .iter()
        .map(|told| (told.tier.as_str(), told.skill.as_str()))
        .collect();
    let expected = ["exposed", "inferred"].map(|tier| [(tier, "alpha"), (tier, "beta")]);
    assert_eq!(told, expected.into_iter().flatten().collect());
    assert_eq!(first.skill_evidence.observations.len(), 4);
    for missed in [first.skill_evidence.exposures, first.skill_evidence.invocations] {
        assert_eq!((missed.rejected, missed.is_cut), (2, false));
    }

    let entries = home.entries();
    let second = home.collect();
    assert_eq!(home.entries(), entries);
    assert_eq!(second.skill_evidence, first.skill_evidence);
    assert_eq!(second.warnings, first.warnings);
}

/// More than one file may tell, of one kind only.
#[test]
fn a_list_and_the_commands_each_say_that_there_were_more() {
    const TOO_MANY: usize = 4097;
    let entries = (0..TOO_MANY).map(|index| format!("- s{index}: Does it. (file: /opt/skills/s{index}/SKILL.md)"));
    let listed = format!("### Available skills\n{}", entries.collect::<Vec<_>>().join("\n"));
    let list = json!({ "type": "message", "role": "developer", "content": [{ "type": "input_text", "text": listed }] });
    let read = (0..TOO_MANY).map(|index| {
        let arguments = json!({ "cmd": format!("cat /opt/skills/s{index}/SKILL.md") }).to_string();
        json!({ "type": "function_call", "name": "exec_command", "call_id": index.to_string(), "arguments": arguments })
    });
    for (payloads, cut) in [(vec![list], (true, false)), (read.collect(), (false, true))] {
        let home = Home::new();
        let lines = payloads.iter().map(|payload| {
            json!({ "timestamp": "2026-05-01T10:00:00.000Z", "type": "response_item", "payload": payload }).to_string()
                + "\n"
        });
        fs::write(home.path("a"), history("a", "gpt-5.5") + &lines.collect::<String>()).unwrap();
        let collection = home.collect();
        let evidence = &collection.skill_evidence;
        assert_eq!((evidence.exposures.is_cut, evidence.invocations.is_cut), cut);
        assert_eq!(evidence.observations.len(), TOO_MANY - 1);
        assert_eq!(operations(&collection), ["skillObservationTruncated"]);
    }
}

#[test]
fn a_file_that_grows_is_read_whole() {
    let home = Home::new();
    let path = home.write("a", "gpt-5.5");
    let text = fs::read_to_string(&path).unwrap();
    let before_the_end = text.trim_end().rsplit_once('\n').unwrap().0;
    // The last record is written in part only.
    fs::write(&path, format!("{before_the_end}\n{{\"timestamp\":\"2026-05-01T10:00")).unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!((rows[0].tok_in, rows[0].partial), (90, Some(true)));
    fs::write(&path, &text).unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!((rows[0].tok_in, rows[0].partial), (90, Some(false)));
}

#[test]
fn a_session_keeps_its_row_when_codex_compresses_and_archives_its_file() {
    let home = Home::new();
    let plain = home.write("a", "gpt-5.5");
    let expected: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!(expected.len(), 1);
    let compressed = zstd::encode_all(fs::read(&plain).unwrap().as_slice(), 3).unwrap();

    // Both are there for a moment, and the archive is not whole yet.
    let archive = home.places.sessions.join("rollout-a.jsonl.zst");
    fs::write(&archive, &compressed[..20]).unwrap();
    let both = home.collect();
    assert_eq!(operations(&both), Vec::<&str>::new());
    assert_eq!(both.flatten().collect::<Vec<_>>(), expected);

    fs::remove_file(&plain).unwrap();
    fs::write(&archive, &compressed).unwrap();
    assert_eq!(home.collect().flatten().collect::<Vec<_>>(), expected);

    fs::create_dir(&home.places.archived_sessions).unwrap();
    let archived = home.places.archived_sessions.join("rollout-a.jsonl.zst");
    fs::rename(&archive, &archived).unwrap();
    assert_eq!(home.collect().flatten().collect::<Vec<_>>(), expected);
    assert_eq!(home.cached(), BTreeSet::from([archived]));
}

/// The cache names Skills, so it says nothing of a file that is gone or that nobody can read.
/// Its first lines are read before the damage is found. Half of a Session would have the numbers of a whole one.
#[test]
fn a_history_whose_archive_is_damaged_at_its_end_gives_no_session() {
    let home = Home::new();
    let whole = home.write("whole", "gpt-5.5");
    let padding = format!("{{\"text\":\"{}\"}}\n", "p".repeat(1000)).repeat(96);
    let text = history("damaged", "gpt-5.5") + &padding;
    let length = u32::try_from(text.len()).unwrap();
    let damaged = home.places.sessions.join("rollout-damaged.jsonl.zst");
    let archive = [
        // A single segment with the size of its content in four bytes, a block as it is, and one that is no zstd.
        &[0x28, 0xb5, 0x2f, 0xfd, 0xa0][..],
        &(length + 16).to_le_bytes(),
        &(length << 3).to_le_bytes()[..3],
        text.as_bytes(),
        &[8 << 3 | 2 << 1 | 1, 0, 0],
        &[0xff; 8],
    ];
    fs::write(&damaged, archive.concat()).unwrap();
    for _ in 0..2 {
        let collection = home.collect();
        assert_eq!(operations(&collection), ["unreadableHistoryFile"]);
        let [told] = <[_; 1]>::try_from(collection.warnings.clone()).unwrap();
        assert_eq!(told.rejected_records, Some(1));
        assert!(told.detail.contains("rollout-damaged.jsonl.zst"), "{}", told.detail);
        assert!(collection.retired_session_ids.is_empty());
        let ids = collection.flatten().filter_map(|row| row.source.source_session_id);
        assert_eq!(ids.collect::<Vec<_>>(), ["whole"]);
        assert_eq!(home.cached(), BTreeSet::from([whole.clone()]));
    }
}

#[test]
fn the_cache_keeps_nothing_of_the_last_file() {
    let home = Home::new();
    let path = home.write("a", "gpt-5.5");
    home.collect();
    assert_eq!(home.cached(), BTreeSet::from([path.clone()]));
    fs::set_permissions(&path, Permissions::from_mode(0o000)).unwrap();
    assert_eq!(operations(&home.collect()), ["unreadableHistoryFile"]);
    assert_eq!(home.cached(), BTreeSet::new());

    fs::set_permissions(&path, Permissions::from_mode(0o600)).unwrap();
    home.collect();
    assert_eq!(home.cached(), BTreeSet::from([path.clone()]));
    fs::remove_file(&path).unwrap();
    assert_eq!(operations(&home.collect()), Vec::<&str>::new());
    assert_eq!(home.cached(), BTreeSet::new());

    // Where nothing was read, there is nothing to forget.
    fs::remove_file(&home.places.cache).unwrap();
    home.collect();
    assert!(!home.places.cache.exists());
}

#[test]
fn a_file_that_may_come_back_stays_in_the_cache() {
    let home = Home::new();
    let first = home.write("a", "gpt-5.5");
    let second = home.write("b", "gpt-5.5");
    set_modified(&second, 1_780_000_005);
    fs::create_dir(&home.places.archived_sessions).unwrap();
    let archived = home.places.archived_sessions.join("rollout-c.jsonl");
    fs::write(&archived, history("c", "gpt-5.5")).unwrap();
    assert_eq!(home.collect().flatten().count(), 3);
    let all = BTreeSet::from([first.clone(), second.clone(), archived.clone()]);
    assert_eq!(home.cached(), all);

    // The archived ones cannot be listed, so this one may still be there.
    let aside = home.directory.path().join("aside");
    fs::rename(&home.places.archived_sessions, &aside).unwrap();
    symlink(&aside, &home.places.archived_sessions).unwrap();
    let collection = home.collect();
    assert_eq!(operations(&collection), ["unlistedHistoryDirectory"]);
    assert_eq!(collection.flatten().count(), 2);
    assert_eq!(home.cached(), all);
    fs::remove_file(&home.places.archived_sessions).unwrap();

    // Too many files: the ones that are left out are still there.
    let one = Budget {
        files: 1,
        ..Budget::default()
    };
    let collection = home.collect_within(&one);
    assert_eq!(operations(&collection), ["historyFileBudget"]);
    assert_eq!(collection.flatten().count(), 1);
    assert_eq!(home.cached(), all);

    fs::remove_file(&first).unwrap();
    assert_eq!(home.collect().flatten().count(), 1);
    assert_eq!(home.cached(), BTreeSet::from([second]));
}

#[test]
fn a_cache_that_cannot_be_used_costs_time_and_nothing_else() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let expected: Vec<UsageRow> = home.collect().flatten().collect();
    let cache = &home.places.cache;
    let mode = fs::metadata(cache).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);

    let connection = Connection::open(cache).unwrap();
    let refusal = "CREATE TRIGGER full BEFORE INSERT ON readings BEGIN SELECT RAISE(ABORT, 'full'); END; \
                   UPDATE readings SET reading = x'7b7d'";
    connection.execute_batch(refusal).unwrap();
    drop(connection);
    let collection = home.collect();
    assert_eq!(operations(&collection), ["collectionCache.unwritable"]);
    assert_eq!(collection.flatten().collect::<Vec<_>>(), expected);

    // One that is damaged is made again, and helps the next time.
    let mut damaged = fs::read(cache).unwrap();
    damaged[100..].fill(0);
    fs::write(cache, damaged).unwrap();
    assert_eq!(operations(&home.collect()), ["collectionCache.unreadable"]);
    let kept = home.entries();
    assert!(!kept.is_empty());
    assert!(operations(&home.collect()).is_empty());
    assert_eq!(home.entries(), kept);

    fs::write(cache, "no database").unwrap();
    let collection = home.collect();
    assert_eq!(operations(&collection), ["collectionCache.unreadable"]);
    assert_eq!(collection.flatten().collect::<Vec<_>>(), expected);
    assert_eq!(fs::read(cache).unwrap(), b"no database");

    // Whatever it leads to is not written to.
    let elsewhere = home.directory.path().join("elsewhere");
    fs::rename(cache, &elsewhere).unwrap();
    symlink(&elsewhere, cache).unwrap();
    assert_eq!(operations(&home.collect()), ["collectionCache.unreadable"]);
    assert_eq!(fs::read(&elsewhere).unwrap(), b"no database");
}

#[test]
fn a_file_is_read_again_under_other_limits() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    assert_eq!(operations(&home.collect()), Vec::<&str>::new());
    let short = Budget {
        record_bytes: 100,
        ..Budget::default()
    };
    assert_eq!(operations(&home.collect_within(&short)), ["oversizedHistoryLine"]);
    assert_eq!(operations(&home.collect()), Vec::<&str>::new());
}

#[test]
fn a_collection_that_was_cancelled_goes_on_where_it_stopped() {
    const SESSIONS: usize = 1500;
    let home = Home::new();
    for index in 0..SESSIONS {
        home.write(&format!("{index:04}"), "gpt-5.5");
    }
    // It has to be cancelled between the first file and the last one, and nobody knows how long that takes here.
    let mut wait = Duration::from_millis(1);
    let stopped_at = (0..100).find_map(|_| {
        let cancellation = CancellationToken::new();
        let stopped = std::thread::scope(|scope| {
            let collection = scope.spawn(|| collect(&home.places, &Budget::default(), NOW, &cancellation));
            std::thread::sleep(wait);
            cancellation.cancel();
            collection.join().unwrap()
        });
        if let Err(failure) = &stopped {
            assert!(matches!(failure.fault, HistoryFault::Cancelled));
        }
        let entries = if home.places.cache.exists() {
            home.entries()
        } else {
            BTreeMap::new()
        };
        if entries.len() == SESSIONS {
            fs::remove_file(&home.places.cache).unwrap();
            wait /= 2;
            return None;
        }
        if entries.is_empty() {
            wait += wait / 2 + Duration::from_micros(10);
        }
        (!entries.is_empty()).then_some(entries)
    });
    let read = stopped_at.expect("a collection that is cancelled keeps nothing of what it read");
    assert_eq!(home.collect().flatten().count(), SESSIONS);
    let all = home.entries();
    assert_eq!(all.len(), SESSIONS);
    for (path, place) in read {
        assert_eq!(all.get(&path), Some(&place), "{} was read again", path.display());
    }
}

#[test]
fn a_collection_that_is_cancelled_before_it_starts_says_so() {
    let home = Home::new();
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    let collected = collect(&home.places, &Budget::default(), NOW, &cancellation);
    assert!(matches!(collected.err().unwrap().fault, HistoryFault::Cancelled));
}

#[test]
fn a_name_that_is_too_long_is_none() {
    let home = Home::new();
    home.write("a", &"x".repeat(1024));
    let long = "x".repeat(1025);
    home.write("b", &long);
    let effort = format!(r#""model":"gpt-5.5","effort":"{long}""#);
    let text = history("c", "gpt-5.5").replace(r#""model":"gpt-5.5""#, &effort);
    fs::write(home.path("c"), text).unwrap();
    // This one has its model from the database of Codex.
    home.write("d", "codex");
    let codex = Connection::open(&home.places.databases[0]).unwrap();
    let schema =
        "CREATE TABLE threads (id, cwd, first_user_message, source, thread_source, model, created_at, updated_at);
        CREATE TABLE thread_spawn_edges (parent_thread_id, child_thread_id);";
    codex.execute_batch(schema).unwrap();
    codex
        .execute("INSERT INTO threads (id, model) VALUES ('d', ?)", [&long])
        .unwrap();
    let collection = home.collect();
    assert_eq!(collection.warnings.len(), 1);
    assert_eq!(collection.warnings[0].rejected_records, Some(2));
    let models: Vec<String> = models(collection);
    assert_eq!(models, ["x".repeat(1024).as_str(), "codex", "codex", "codex"]);
}

#[test]
fn a_record_with_a_name_that_is_too_long_counts_for_nothing() {
    let home = Home::new();
    let long = "x".repeat(1025);
    let record = |kind: &str, payload: &serde_json::Value| {
        format!(r#"{{"timestamp":"2026-05-01T10:00:00.000Z","type":"{kind}","payload":{payload}}}"#) + "\n"
    };
    // Nothing else tells that there was a Session.
    fs::write(home.path("a"), record("turn_context", &json!({ "model": long }))).unwrap();
    // A summary that another model wrote.
    let usage = json!({ "input_tokens": 990, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": 1000 });
    let summary = |model: &str| {
        let response = json!({
            "response_id": "r", "thread_id": "b", "turn_id": "t", "model": model, "usage": usage,
        });
        let summary = record("token_usage_record", &response)
            + &record("compacted", &json!({ "message": "", "compaction_response_id": "r" }));
        let text = history("b", "gpt-5.5");
        let (work, end) = text.trim_end().rsplit_once('\n').unwrap();
        fs::write(home.path("b"), format!("{work}\n{summary}{end}\n")).unwrap();
        let collection = home.collect();
        let operations = operations(&collection);
        let rows: Vec<UsageRow> = collection.flatten().collect();
        let used: Vec<_> = rows.iter().map(|row| (row.tok_in, row.partial)).collect();
        (operations, used)
    };
    assert_eq!(
        summary("gpt-5.1"),
        (vec!["malformedHistoryLine"], vec![(1080, Some(false))])
    );
    assert_eq!(
        summary(&long),
        (vec!["malformedHistoryLine", "metricValidation"], vec![(90, Some(true))])
    );
}

/// As many as the TypeScript application follows. The histories that are kept would be too long with them.
#[test]
fn a_session_has_so_many_tasks_at_once() {
    let home = Home::new();
    let path = home.write("a", "gpt-5.5");
    let mut text = fs::read_to_string(&path).unwrap();
    for (index, kind) in (0..1100).flat_map(|index| [(index, "task_started"), (index, "turn_context")]) {
        let kind = match kind {
            "task_started" => format!(r#""event_msg","payload":{{"type":"task_started","turn_id":"{index}"}}"#),
            _ => format!(r#""turn_context","payload":{{"turn_id":"{index}","model":"gpt-5.5"}}"#),
        };
        text += &format!("{{\"timestamp\":\"2026-05-01T10:00:01.000Z\",\"type\":{kind}}}\n");
    }
    fs::write(&path, text).unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!(rows[0].turns, 1025);
}

#[test]
fn nothing_is_written_where_codex_was_never_used() {
    let directory = TempDir::new().unwrap();
    let places = CodexPlaces::below(directory.path());
    assert!(!places.exists());
    let collection = collect(&places, &Budget::default(), NOW, &CancellationToken::new()).unwrap();
    assert!(collection.warnings.is_empty());
    assert_eq!(collection.count(), 0);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
}

#[test]
fn a_directory_that_cannot_be_listed_is_no_empty_one() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let aside = home.directory.path().join("aside");
    fs::rename(&home.places.sessions, &aside).unwrap();
    symlink(&aside, &home.places.sessions).unwrap();
    let failure = collect(&home.places, &Budget::default(), NOW, &CancellationToken::new())
        .err()
        .unwrap();
    assert_eq!(failure.path, home.places.sessions);
    assert!(matches!(failure.fault, HistoryFault::NotADirectory));
}

#[test]
fn the_rows_come_in_batches() {
    let home = Home::new();
    for index in 0..1001 {
        home.write(&format!("{index:04}"), "gpt-5.5");
    }
    let sizes: Vec<usize> = home.collect().map(|rows| rows.len()).collect();
    assert_eq!(sizes, [500, 500, 1]);
}

#[test]
fn the_database_of_codex_is_read_while_codex_writes_to_it() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let codex = Connection::open(&home.places.databases[0]).unwrap();
    let schema = "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
        CREATE TABLE threads (id, cwd, first_user_message, source, thread_source, model, created_at, updated_at);
        CREATE TABLE thread_spawn_edges (parent_thread_id, child_thread_id);
        INSERT INTO threads (id, first_user_message) VALUES ('a', 'The first request');";
    codex.execute_batch(schema).unwrap();
    // One that is not over is not seen, and nobody waits for it.
    codex
        .execute_batch("BEGIN IMMEDIATE; UPDATE threads SET first_user_message = 'Another'")
        .unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!(rows[0].name, "The first request");
    codex.execute_batch("COMMIT").unwrap();
    let rows: Vec<UsageRow> = home.collect().flatten().collect();
    assert_eq!(rows[0].name, "Another");
}

#[test]
fn a_database_that_is_a_link_is_not_read() {
    let home = Home::new();
    home.write("a", "gpt-5.5");
    let elsewhere = home.directory.path().join("elsewhere");
    Connection::open(&elsewhere).unwrap();
    symlink(&elsewhere, &home.places.databases[0]).unwrap();
    let collection = home.collect();
    assert_eq!(operations(&collection), ["codex.threadMetadata"]);
    assert_eq!(collection.flatten().count(), 1);
}
