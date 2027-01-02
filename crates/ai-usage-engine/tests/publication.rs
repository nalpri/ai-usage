//! The report an engine serves once it is ready, whatever the store held before it.
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests below")]

#[path = "../../ai-usage-store-writer/tests/older_stores/mod.rs"]
mod older_stores;
mod story;
mod support;

use std::path::PathBuf;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::PROTOCOL_VERSION;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::output::Output;
use ai_usage_control::source_control::PublicationOutcome;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreSnapshot;
use jiff::SignedDuration;
use older_stores::OlderStores;
use rusqlite::Connection;
use serde_json::{Value, json};
use support::{Machine, answering};
use tokio_util::sync::CancellationToken;

const STORE: &str = "store/usage.sqlite";
const FRESH_REPORT: Command = Command::CollectFreshReport {
    harness: None,
    include_cursor: false,
};
const FAILURE: &str = "usage-engine publicationFailure=invalid-input detail=\"The store has more than the 50000 Sessions \
                       a report can have\"\n";

/// Asks an engine that serves.
async fn ask(machine: &Machine, command: Command) -> Result<Output, ErrorCode> {
    let run = Execution::new(command, 5);
    let ended = machine.client().complete(&run, &CancellationToken::new()).await;
    ended.map(|completed| completed.output).map_err(|error| error.code())
}

/// Has an engine do nothing but this command, which fails. Returns its answer and what it said.
async fn once(machine: &Machine, command: &Value) -> (Value, String) {
    let request = json!({ "command": command, "commandId": "command-1", "protocolVersion": PROTOCOL_VERSION });
    let ran = machine.run(&["once", &request.to_string()]).await;
    let said = String::from_utf8(ran.stderr).unwrap();
    assert_eq!(ran.status.code(), Some(1), "{said}");
    (serde_json::from_slice(&ran.stdout).unwrap(), said)
}

/// Codex worked on a branch an hour ago, and used so many tokens for it.
fn codex_worked(machine: &Machine, id: &str, tokens: u64) -> PathBuf {
    let began = Clock::from_environment().unwrap().now() - SignedDuration::from_hours(1);
    let git = json!({ "branch": "feature/a", "repository_url": "git@github.com:garden/allotment.git" });
    let used = json!({ "input_tokens": tokens, "cached_input_tokens": 0, "output_tokens": 0, "total_tokens": tokens });
    let of = json!({ "id": id, "cwd": "/work", "git": git, "originator": "codex_cli_rs", "source": "cli",
                     "thread_source": "user" });
    let records = [
        ("session_meta", of),
        (
            "turn_context",
            json!({ "turn_id": "turn-1", "model": "gpt-5", "cwd": "/work" }),
        ),
        ("event_msg", json!({ "type": "user_message", "message": "Begin" })),
        (
            "event_msg",
            json!({ "type": "token_count",
                              "info": { "total_token_usage": used, "last_token_usage": used } }),
        ),
    ];
    let line = |(kind, payload)| {
        format!(
            "{}\n",
            json!({ "timestamp": format!("{began:.3}"), "type": kind, "payload": payload })
        )
    };
    let directory = machine.path("home/.codex/sessions/2026/05/01");
    std::fs::create_dir_all(&directory).unwrap();
    let history = directory.join(format!("rollout-2026-05-01T10-00-00-{id}.jsonl"));
    std::fs::write(&history, records.map(line).concat()).unwrap();
    history
}

/// What readers look for: the current revision when it is complete and of the version of the projection they know.
fn served(machine: &Machine) -> Option<(String, u64)> {
    let store = StoreSnapshot::open(&machine.path(STORE)).unwrap();
    let rows = store.read("readServedPublication", |store| {
        let mut statement = store.prepare(
            "SELECT revisions.revision,
                    (SELECT COUNT(*) FROM served_report_rows AS rows WHERE rows.revision = revisions.revision)
             FROM served_report_current AS current JOIN served_report_revisions AS revisions USING (revision)
             WHERE revisions.complete = 1 AND revisions.projection_schema_version = 18",
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    });
    rows.unwrap().pop()
}

fn active_rows(machine: &Machine) -> u64 {
    let store = Connection::open(machine.path(STORE)).unwrap();
    let count = "SELECT COUNT(*) FROM usage_rows WHERE status = 'active'";
    store.query_row(count, [], |row| row.get(0)).unwrap()
}

#[tokio::test]
async fn an_engine_starts_on_every_released_store_and_serves_a_report_of_it() {
    let stores = OlderStores::load();
    let released: Vec<_> = stores.released_ones().collect();
    assert_eq!(released.len(), 20);
    let mut rows = 0;
    for case in released {
        let machine = Machine::new("exit 3");
        stores.build(case, &machine.path(STORE));
        let engine = machine.serve().await;
        let status = machine.status().await;
        let publication = status.current_publication();
        assert!(publication.is_some(), "{}", case.name);
        let served = served(&machine).unwrap();
        assert_eq!(publication.unwrap().revision.as_str(), served.0, "{}", case.name);
        assert_eq!(served.1, active_rows(&machine), "{}", case.name);
        assert_eq!(engine.stop().await.0, Some(0), "{}", case.name);
        rows += served.1;
    }
    assert!(rows > 0);
}

/// No status tells a larger count. A client that could not read one would hear nothing more of the engine.
#[tokio::test]
async fn a_history_with_more_sessions_than_a_status_can_tell_is_told_as_the_most() {
    let machine = Machine::new(&answering());
    let history = machine.path("home/.claude/history.jsonl");
    std::fs::create_dir_all(history.parent().unwrap()).unwrap();
    let request = |id: u32| {
        format!("{{\"display\":\"Begin\",\"project\":\"/work\",\"sessionId\":\"{id}\",\"timestamp\":1777629600000}}\n")
    };
    std::fs::write(history, (0..50_001).map(request).collect::<String>()).unwrap();
    let engine = machine.serve().await;
    let entry = machine.ran(SourceId::ClaudeSessions).await;
    assert_eq!((entry.input_count, entry.output_count), (Some(50_000), Some(50_000)));
    assert_eq!(active_rows(&machine), 50_001);
    assert_eq!(ask(&machine, Command::Publish).await, Err(ErrorCode::CommandFailed));
    let publication = machine.status().await.source_control.publication;
    assert!(publication.last_failure.unwrap().contains("50,000 Sessions"));
    let (code, said) = engine.stop().await;
    assert_eq!((code, said.matches(FAILURE).count()), (Some(0), 1), "{said}");
}

/// The first two are just as much as a report can have.
#[tokio::test]
async fn sessions_that_add_up_to_more_than_a_count_can_be_are_told_at_every_command() {
    let most = 9_007_199_254_740_991;
    let machine = Machine::new("exit 3");
    codex_worked(&machine, "small", 110);
    let engine = machine.serve().await;
    ask(&machine, FRESH_REPORT).await.unwrap();
    assert_eq!(engine.stop().await.0, Some(0));
    let before = served(&machine).unwrap();
    codex_worked(&machine, "large", most - 110);
    let one_more = codex_worked(&machine, "one more", 1);
    let command = json!({ "command": "collect-fresh-report", "harness": null, "includeCursor": false });
    // The first command reads them, and the second one finds nothing new.
    for _ in 0..2 {
        let (answer, said) = once(&machine, &command).await;
        assert_eq!(said.matches("publicationFailure=invalid-input").count(), 1, "{said}");
        assert!(said.contains(&format!("more than the {most} that")), "{said}");
        let reason = answer["completion"]["error"]["message"].as_str().unwrap();
        assert!(reason.contains("a count of 9,007,199,254,740,991"), "{reason}");
        assert_eq!(served(&machine).unwrap(), before);
    }
    assert_eq!(active_rows(&machine), 3);

    std::fs::remove_file(one_more).unwrap();
    let store = Connection::open(machine.path(STORE)).unwrap();
    let without_it = "DELETE FROM usage_rows WHERE source_session_id = 'one more'";
    assert_eq!(store.execute(without_it, []).unwrap(), 1);
    let changed = "UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'";
    assert_eq!(store.execute(changed, []).unwrap(), 1);
    let engine = machine.serve().await;
    let publication = machine.status().await.source_control.publication;
    assert_eq!(
        (publication.last_outcome, publication.last_failure),
        (PublicationOutcome::NotRun, None)
    );
    assert_eq!(served(&machine).unwrap().1, 2);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// Readers go on with the report before. What an engine cannot do now, it does not try all the time.
#[tokio::test]
async fn a_store_with_more_sessions_than_a_report_can_have_is_told_and_left_until_it_changes() {
    let stores = OlderStores::load();
    let machine = Machine::new(&answering());
    let newest = stores.released_ones().last().unwrap();
    stores.build(newest, &machine.path(STORE));
    assert_eq!(machine.serve().await.stop().await.0, Some(0));
    let before = served(&machine).unwrap();
    let store = Connection::open(machine.path(STORE)).unwrap();
    // The JSON has digests of itself, so it stays the same. Only the key tells the copies apart.
    let copies = "WITH RECURSIVE numbers (number) AS (
                    SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < 50001
                  )
                  INSERT INTO usage_rows (
                    origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority, row_key,
                    content_hash, row_json, machine_label, status, active_date, project, model, token_total,
                    first_seen_at, last_seen_at, updated_at
                  )
                  SELECT origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority,
                         'copy-' || number, content_hash, row_json, machine_label, status, active_date,
                         project, model, token_total, first_seen_at, last_seen_at, updated_at
                  FROM usage_rows, numbers WHERE source_session_id = 'session-plain'";
    assert_eq!(store.execute(copies, []).unwrap(), 50_001);
    // Whoever writes rows says that they are whole, which a trigger takes back from each new one, and that there are some.
    let whole = "UPDATE usage_rows SET fleet_metadata_valid = 1 WHERE row_key LIKE 'copy-%'";
    assert_eq!(store.execute(whole, []).unwrap(), 50_001);
    let changed = "UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'";
    assert_eq!(store.execute(changed, []).unwrap(), 1);

    // An engine for one command tries at its start, and again when it is to publish. It says why once. The report before is
    // no answer to whoever wants one of now, also when no source had anything new.
    for command in [
        json!({ "command": "publish" }),
        json!({ "command": "collect-fresh-report", "harness": null, "includeCursor": false }),
    ] {
        let (answer, said) = once(&machine, &command).await;
        assert_eq!(said.matches(FAILURE).count(), 1, "{said}");
        let reason = &answer["status"]["sourceControl"]["publication"]["lastFailure"];
        assert!(reason.as_str().unwrap().contains("50,000 Sessions"), "{answer}");
        assert_eq!(&answer["completion"]["error"]["message"], reason);
    }

    // The start finds the report as it was, and the command reads the Session that is one too many.
    let too_many = i64::try_from(active_rows(&machine) - 50_000).unwrap();
    let fewer = "DELETE FROM usage_rows WHERE row_key IN (
                   SELECT row_key FROM usage_rows WHERE row_key LIKE 'copy-%' LIMIT ?)";
    store.execute(fewer, [too_many]).unwrap();
    // Else the start would make a report of the 50,000 that are left.
    let unchanged = "UPDATE usage_store_metadata SET value = (
                       SELECT usage_store_generation
                       FROM served_report_current JOIN served_report_revisions USING (revision)
                     ) WHERE key = 'generation'";
    assert_eq!(store.execute(unchanged, []).unwrap(), 1);
    let history = machine.path("home/.claude/history.jsonl");
    std::fs::create_dir_all(history.parent().unwrap()).unwrap();
    let request = r#"{"display":"Begin","project":"/work","sessionId":"one","timestamp":1777629600000}"#;
    std::fs::write(&history, request).unwrap();
    let command = json!({ "command": "collect-fresh-report", "harness": "claude", "includeCursor": false });
    let (answer, said) = once(&machine, &command).await;
    assert_eq!(active_rows(&machine), 50_001);
    let reason = answer["completion"]["error"]["message"].as_str();
    assert!(
        reason.is_some_and(|reason| reason.contains("50,000 Sessions")),
        "{answer}"
    );
    assert_eq!(said.matches(FAILURE).count(), 1, "{said}");
    assert!(!said.contains("commandFailure"), "{said}");
    std::fs::remove_file(history).unwrap();

    codex_worked(&machine, "branch", 110);
    let engine = machine.serve().await;
    let publication = machine.status().await.source_control.publication;
    assert_eq!(publication.last_outcome, PublicationOutcome::Failed);
    assert!(publication.last_failure.unwrap().contains("50,000 Sessions"));
    assert!(publication.pending_demand);
    assert_eq!(publication.revision.unwrap().as_str(), before.0);
    let tasks = || -> u64 {
        let of_the_branch = "SELECT COUNT(*) FROM work_threads WHERE origin_key LIKE 'branch:%@feature/a'";
        store.query_row(of_the_branch, [], |row| row.get(0)).unwrap()
    };
    // An engine that tries again would have done it by now.
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    assert_eq!(ask(&machine, FRESH_REPORT).await, Err(ErrorCode::CommandFailed));
    // Whoever wants quotas gets them.
    let quotas = ask(&machine, Command::CollectFreshQuota).await;
    assert!(matches!(quotas, Ok(Output::Collection { .. })), "{quotas:?}");
    // This one names no report. That there is no new one is in the status.
    assert_eq!(ask(&machine, Command::RunAllEnabled).await, Ok(Output::None));
    let publication = machine.status().await.source_control.publication;
    assert!(publication.last_failure.unwrap().contains("50,000 Sessions"));
    // The branch waits for a report that has its Session.
    assert_eq!(active_rows(&machine), 50_002);
    assert_eq!(tasks(), 0);

    store
        .execute("DELETE FROM usage_rows WHERE row_key LIKE 'copy-%'", [])
        .unwrap();
    assert_eq!(store.execute(changed, []).unwrap(), 1);
    let Ok(Output::Collection { publication: fresh, .. }) = ask(&machine, FRESH_REPORT).await else {
        panic!("no report");
    };
    let publication = machine.status().await.source_control.publication;
    assert_eq!(publication.revision.as_ref(), Some(&fresh.revision));
    assert_eq!(publication.last_outcome, PublicationOutcome::Success);
    assert_eq!(publication.last_failure, None);
    assert!(!publication.pending_demand);
    let after = served(&machine).unwrap();
    assert_eq!(
        (publication.revision.unwrap().as_str(), after.1),
        // With those that the commands read.
        (after.0.as_str(), before.1 + 2)
    );
    assert_eq!(tasks(), 1);
    drop(store);

    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0));
    assert_eq!(said, FAILURE);
}

/// The size that a file of the store has, or zero when it is not there.
fn size_of(machine: &Machine, name: &str) -> u64 {
    std::fs::metadata(machine.path(name)).map_or(0, |found| found.len())
}

/// A disk can be full in the middle of a write, and whoever starts an engine can limit the size of its files.
#[tokio::test]
async fn a_store_that_cannot_grow_stays_whole_and_goes_on_when_it_can() {
    let machine = Machine::new("exit 3");
    let collect = json!({ "command": { "command": "run-all-enabled" }, "commandId": "command-1",
                          "protocolVersion": PROTOCOL_VERSION })
    .to_string();
    codex_worked(&machine, "first", 5);
    let collected = machine.run(&["once", &collect]).await;
    assert_eq!(collected.status.code(), Some(0), "{collected:?}");
    let (first, sessions) = served(&machine).unwrap();
    assert_eq!(sessions, 1);

    for number in 0..300 {
        codex_worked(&machine, &format!("later-{number:03}"), 5);
    }
    // Room for some of them. The unit of the shell is 512 bytes.
    let largest = size_of(&machine, STORE).max(size_of(&machine, &format!("{STORE}-wal")));
    let limit = (largest + 128 * 1024).div_ceil(512);
    let mut limited = machine.program("/bin/sh");
    limited.args([
        "-c",
        &format!("trap '' XFSZ; ulimit -f {limit}; exec \"$0\" once \"$1\""),
        env!("CARGO_BIN_EXE_ai-usage-engine"),
        &collect,
    ]);
    let limited = tokio::process::Command::from(limited).kill_on_drop(true).output();
    let limited = tokio::time::timeout(support::LONGEST, limited).await.unwrap().unwrap();
    assert_eq!(limited.status.code(), Some(1), "{limited:?}");
    let answer: Value = serde_json::from_slice(&limited.stdout).unwrap();
    assert_eq!(answer["completion"]["state"], "failed");
    assert_eq!(answer["completion"]["error"]["code"], "command-failed");
    let said = support::own_words(std::str::from_utf8(&limited.stderr).unwrap());
    let failures: Vec<&str> = said
        .lines()
        .filter(|line| line.contains("store=write-failed"))
        .collect();
    let [failure] = failures.as_slice() else {
        panic!("{said}");
    };
    assert!(
        failure.starts_with("usage-engine store=write-failed reason=storage-failure "),
        "{failure}"
    );

    let store = Connection::open(machine.path(STORE)).unwrap();
    let whole: String = store.query_row("PRAGMA integrity_check", [], |row| row.get(0)).unwrap();
    assert_eq!(whole, "ok");
    drop(store);
    assert!(served(&machine).is_some_and(|(_, sessions)| sessions >= 1));

    let collected = machine.run(&["once", &collect]).await;
    assert_eq!(collected.status.code(), Some(0), "{collected:?}");
    let (last, sessions) = served(&machine).unwrap();
    assert_eq!((last == first, sessions, active_rows(&machine)), (false, 301, 301));
}

/// Old reports only take room. That one could not be deleted takes nothing back, and the log says it.
#[tokio::test]
async fn a_report_is_served_although_an_old_one_could_not_be_deleted() {
    let machine = Machine::new("exit 3");
    let collect = json!({ "command": { "command": "run-all-enabled" }, "commandId": "command-1",
                          "protocolVersion": PROTOCOL_VERSION })
    .to_string();
    codex_worked(&machine, "first", 5);
    assert_eq!(machine.run(&["once", &collect]).await.status.code(), Some(0));
    let (first, _) = served(&machine).unwrap();
    let store = Connection::open(machine.path(STORE)).unwrap();
    // One that nobody finished, in 1970.
    let columns = "SELECT group_concat(name) FROM pragma_table_info('served_report_revisions')
                   WHERE name NOT IN ('revision', 'complete', 'published_at', 'expires_at')";
    let columns: String = store.query_row(columns, [], |row| row.get(0)).unwrap();
    store
        .execute_batch(&format!(
            "INSERT INTO served_report_revisions ({columns}, revision, complete, published_at, expires_at)
               SELECT {columns}, 'old', 0, 0, 1 FROM served_report_revisions LIMIT 1;
             CREATE TRIGGER kept BEFORE DELETE ON served_report_revisions
               BEGIN SELECT RAISE(ABORT, 'no deletion'); END"
        ))
        .unwrap();
    drop(store);

    codex_worked(&machine, "second", 5);
    let collected = machine.run(&["once", &collect]).await;
    assert_eq!(collected.status.code(), Some(0), "{collected:?}");
    let (second, sessions) = served(&machine).unwrap();
    assert_eq!((second == first, sessions), (false, 2));
    let events = story::events(&machine);
    let of = |boundary: &str, phase: &str| {
        let is_it = |event: &&Value| event["boundary"] == boundary && event["annotations"]["phase"] == phase;
        events.iter().rfind(is_it).unwrap().clone()
    };
    let kept = of("retention", "publication");
    assert_eq!(
        (&kept["outcome"], &kept["error"]["code"]),
        (&json!("failure"), &json!("storage-failure"))
    );
}
