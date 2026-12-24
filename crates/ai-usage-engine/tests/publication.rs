//! The report an engine serves once it is ready, whatever the store held before it.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

#[path = "../../ai-usage-store-writer/tests/older_stores/mod.rs"]
mod older_stores;
mod support;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::PROTOCOL_VERSION;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::source_control::PublicationOutcome;
use ai_usage_store::StoreSnapshot;
use older_stores::OlderStores;
use rusqlite::Connection;
use serde_json::{Value, json};
use support::{Machine, answering};
use tokio_util::sync::CancellationToken;

const STORE: &str = "store/usage.sqlite";
const FAILURE: &str = "usage-engine publicationFailure=invalid-input detail=\"The store has more than the 50000 Sessions \
                       a report can have\"\n";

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
    let run = Execution::new(Command::Publish, 5);
    let ended = machine.client().complete(&run, &CancellationToken::new()).await;
    assert_eq!(ended.unwrap_err().code(), ErrorCode::CommandFailed);
    let publication = machine.status().await.source_control.publication;
    assert!(publication.last_failure.unwrap().contains("50,000 Sessions"));
    let (code, said) = engine.stop().await;
    assert_eq!((code, said.matches(FAILURE).count()), (Some(0), 1), "{said}");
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
    // Whoever writes rows says so here.
    let changed = "UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'";
    assert_eq!(store.execute(changed, []).unwrap(), 1);

    // An engine for one command tries at its start and again for the command, and says why once.
    let request = json!({
        "command": {"command": "publish"}, "commandId": "command-1", "protocolVersion": PROTOCOL_VERSION,
    });
    let once = machine.run(&["once", &request.to_string()]).await;
    let said = String::from_utf8(once.stderr).unwrap();
    assert_eq!(said.matches(FAILURE).count(), 1, "{said}");
    let answer: Value = serde_json::from_slice(&once.stdout).unwrap();
    let reason = &answer["status"]["sourceControl"]["publication"]["lastFailure"];
    assert!(reason.as_str().unwrap().contains("50,000 Sessions"), "{answer}");
    assert_eq!(&answer["completion"]["error"]["message"], reason);

    let engine = machine.serve().await;
    let publication = machine.status().await.source_control.publication;
    assert_eq!(publication.last_outcome, PublicationOutcome::Failed);
    assert!(publication.last_failure.unwrap().contains("50,000 Sessions"));
    assert!(publication.pending_demand);
    assert_eq!(publication.revision.unwrap().as_str(), before.0);
    // An engine that tries again would have done it by now.
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;

    store
        .execute("DELETE FROM usage_rows WHERE row_key LIKE 'copy-%'", [])
        .unwrap();
    drop(store);
    let run = Execution::new(Command::Publish, 5);
    let ended = machine.client().complete(&run, &CancellationToken::new()).await;
    assert!(ended.is_ok(), "{ended:?}");
    let publication = machine.status().await.source_control.publication;
    assert_eq!(publication.last_outcome, PublicationOutcome::Success);
    assert_eq!(publication.last_failure, None);
    assert!(!publication.pending_demand);
    let after = served(&machine).unwrap();
    assert_eq!(
        (publication.revision.unwrap().as_str(), after.1),
        (after.0.as_str(), before.1)
    );

    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0));
    assert_eq!(said, FAILURE);
}
