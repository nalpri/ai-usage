//! A synthetic store, as the browser suites have it written.
//!
//! `cargo test --package ai-usage-seams --all-features`: without the `verification` feature there is no seam to test.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]
#![allow(
    clippy::indexing_slicing,
    reason = "an answer without the member that a test reads fails it"
)]

use std::io::Write as _;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

use ai_usage_store::StoreSnapshot;
use serde_json::{Value, json};
use tempfile::TempDir;

const NOW: &str = "2026-07-15T12:00:00.000Z";
const JOB: &str = "20000000-0000-4000-8000-000000000001";
const MACHINE: &str = "machine-one";

/// A home of its own, and the store in it.
struct Place {
    home: TempDir,
}

impl Place {
    fn new() -> Self {
        Self {
            home: TempDir::new().unwrap(),
        }
    }

    fn store(&self) -> PathBuf {
        self.home.path().join("usage-store.sqlite")
    }

    fn call(&self, input: &Value) -> Output {
        let mut seam = Command::new(env!("CARGO_BIN_EXE_ai-usage-seams"))
            .arg("write-store")
            .env_clear()
            .env("AI_USAGE_HOME", self.home.path())
            .env("AI_USAGE_ROOT_DIR", self.home.path())
            .env("HOME", self.home.path())
            .env("TZ", "Europe/Paris")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        seam.stdin
            .take()
            .unwrap()
            .write_all(input.to_string().as_bytes())
            .unwrap();
        seam.wait_with_output().unwrap()
    }

    fn write(&self, steps: &Value) -> Value {
        let output = self.call(&json!({ "dbPath": self.store(), "steps": steps }));
        assert!(output.status.success(), "{output:?}");
        serde_json::from_slice(&output.stdout).unwrap()
    }

    fn count(&self, rows: &str) -> i64 {
        StoreSnapshot::open(&self.store())
            .unwrap()
            .read("count", |connection| {
                Ok(connection.query_row(&format!("SELECT COUNT(*) FROM {rows}"), [], |row| row.get(0))?)
            })
            .unwrap()
    }
}

fn row(id: &str) -> Value {
    json!({
        "calls": 4, "costActual": null, "costApprox": 0.4, "costKnown": true, "date": "2026-07-15T07:00:00.000Z",
        "durationMs": 1_800_000, "endDate": "2026-07-15T07:30:00.000Z", "harness": "Codex", "linesAdded": 12,
        "linesDeleted": 3, "model": "gpt-5.4", "name": "Rebuild the parser", "project": "atlas",
        "provider": "Codex API", "source": { "harnessKey": "codex", "sourceSessionId": id }, "tokCr": 0, "tokCw": 0,
        "tokIn": 3000, "tokOut": 1000, "tools": 6, "turns": 2,
    })
}

fn name_machine() -> Value {
    json!({ "step": "name-machine", "machine": { "id": MACHINE, "label": "Machine one" }, "updatedAt": NOW })
}

fn import_rows(ids: &[&str]) -> Value {
    let rows: Vec<_> = ids.iter().map(|id| row(id)).collect();
    json!({ "step": "import-rows", "importedAt": NOW, "machine": { "id": MACHINE, "label": "Machine one" }, "rows": rows })
}

fn publish_report() -> Value {
    json!({ "step": "publish-report", "publishedAt": NOW })
}

#[test]
fn a_report_has_the_rows_of_this_machine_and_of_the_file_of_another_one() {
    let place = Place::new();
    let bundle = json!({
        "generatedAt": NOW, "machine": { "id": "machine-two", "label": "Machine two" }, "rows": [], "version": 3,
        "warnings": [],
    });
    let merge = json!({ "step": "merge-bundle", "bundle": bundle, "confirmedAt": NOW, "localMachine": MACHINE });
    let written = place.write(&json!([
        name_machine(),
        import_rows(&["parser", "lexer"]),
        merge,
        publish_report()
    ]));
    assert_eq!(written["answers"][0], json!({ "changed": true }));
    assert_eq!(
        written["answers"][1],
        json!({ "inserted": 2, "unchanged": 0, "updated": 0 })
    );
    assert_eq!(written["answers"][2], json!({ "inserted": 0 }));
    assert_eq!(written["answers"][3]["rowCount"], 2);
    let revision = written["answers"][3]["revision"].as_str().unwrap();
    assert_eq!(
        place.count(&format!("served_report_current WHERE revision = '{revision}'")),
        1
    );

    // It is the same report until the configuration of the home is another one.
    let again = place.write(&json!([publish_report()]));
    assert_eq!(again["answers"][0]["revision"], revision);
    let private = place.home.path().join(".config/ai-usage");
    std::fs::create_dir_all(&private).unwrap();
    std::fs::write(
        private.join("config.json"),
        r#"{"projectAliases":[{"match":["atlas"],"name":"Atlas"}]}"#,
    )
    .unwrap();
    let other = place.write(&json!([publish_report()]));
    assert_ne!(other["answers"][0]["revision"], revision);
}

#[test]
fn a_task_is_written_and_then_changed_by_its_id() {
    let place = Place::new();
    let change =
        |command: Value| json!({ "step": "change-task", "command": command, "machineId": MACHINE, "now": NOW });
    let written = place.write(&json!([change(json!({
        "commandId": "10000000-0000-4000-8000-000000000001", "intent": "change", "links": [], "objective": null,
        "op": "create", "projectLabel": "atlas", "title": "Announce the release",
    }))]));
    assert_eq!(written["answers"][0]["ok"], true);
    let waits = place.write(&json!([change(json!({
        "acknowledgedRemainders": [], "commandId": "10000000-0000-4000-8000-000000000002", "expectedRevision": 1,
        "op": "set-follow-state", "reason": null, "threadId": written["answers"][0]["threadId"], "to": "waiting",
        "waitingFor": "The words of the team", "waitingOn": null,
    }))]));
    assert_eq!(waits["answers"][0]["ok"], true);
    assert_eq!(place.count("work_threads WHERE follow_state = 'waiting'"), 1);
}

#[test]
fn what_was_seen_outside_is_stored() {
    let place = Place::new();
    let quota = json!({
        "accountScope": null, "machineId": MACHINE, "machineLabel": null, "plan": null, "windows": [],
        "observedAt": NOW, "providerGeneratedAt": null, "providerKey": "codex", "providerLabel": "Codex",
        "source": { "confidence": "authoritative", "key": "codex-app-server", "mode": "poll" }, "state": "ok",
    });
    let pull_request = json!({
        "accountLabel": null, "baseRef": "main", "checksRollup": "success", "createdAt": NOW, "discoveryRole": "author",
        "draft": false, "headRef": "one-payment", "host": "github.com", "machineId": MACHINE, "mergeable": "MERGEABLE",
        "mergedAt": null, "number": 1487, "observedAt": NOW, "outcome": "observed", "outcomeMessage": null,
        "repository": "example/shop", "reviewDecision": "REVIEW_REQUIRED", "state": "OPEN",
        "title": "Take one payment", "unresolvedReviewThreads": 0, "updatedAt": NOW,
        "url": "https://github.com/example/shop/pull/1487",
    });
    let desktop = json!({
        "accountDirectory": "account", "archived": false, "cliSessionId": "currency", "createdAt": NOW,
        "cwd": "/fixture/atlas", "desktopSessionId": "local_currency", "fileModifiedAt": NOW,
        "filePath": "fixture/local_currency.json", "format": "claude-desktop-session-v1", "lastActivityAt": NOW,
        "machineId": MACHINE, "observedAt": NOW, "organizationDirectory": "organization",
        "title": "Choose the currency", "titleSource": "auto",
        "turnSummary": {
            "detail": "Two currencies are in the orders.", "needsAction": "Which one?", "status": "blocked",
            "summarizesUuid": "turn-one",
        },
    });
    let all = json!({ "rejected": 0, "truncated": false });
    let written = place.write(&json!([
        { "step": "import-quota", "importedAt": NOW, "items": [{ "observation": quota }] },
        { "step": "import-pull-requests", "observations": [pull_request] },
        {
            "step": "import-desktop-sessions", "collectedAt": NOW, "machineId": MACHINE, "observations": [desktop],
            "completeness": {
                "filesParsed": 1, "filesSeen": 1, "rejected": 0, "truncated": false, "unsupported": 0,
            },
        },
        {
            "step": "import-skills", "completeness": { "exposure": all, "invocation": all }, "harnessKey": "codex",
            "importedAt": NOW, "machineId": MACHINE,
        },
    ]));
    assert_eq!(
        written,
        json!({ "answers": [{ "inserted": 1, "unchanged": 0 }, { "stored": 1 }, { "stored": 1 }, { "changed": true }] })
    );
    for rows in [
        "provider_quota_observations",
        "pull_request_observations WHERE state = 'OPEN'",
        "claude_desktop_sessions WHERE needs_action = 'Which one?'",
        "skill_observation_collection_state WHERE invocation_truncated = 0",
    ] {
        assert_eq!(place.count(rows), 1, "{rows}");
    }
}

#[test]
fn reviews_and_delegations_go_through_their_states() {
    let place = Place::new();
    let written = place.write(&json!([
        {
            "step": "request-review",
            "attempt": {
                "attemptId": "review-one", "candidateId": "codex", "declaration": null, "executorHarness": "codex",
                "idempotencyKey": "review-one", "launchSessionId": null, "machineId": MACHINE, "requestedAt": NOW,
                "reservation": {
                    "baseSha": "a".repeat(40), "headSha": "b".repeat(40), "maxConcurrent": 1, "poolId": "codex",
                },
                "state": "requested",
                "target": {
                    "checkoutOrigin": "served-session", "checkoutPath": "/fixture/atlas", "desktopSessionId": null,
                    "harness": "codex", "projectLabel": "atlas", "sessionTitle": null, "sourceSessionId": "parser",
                },
            },
        },
        {
            "step": "change-review", "attemptId": "review-one",
            "change": { "at": NOW, "patch": { "endedAt": NOW, "state": "lost" } },
        },
        {
            "step": "request-delegation", "limits": { "maxAttempts": 1, "maxConcurrent": 1 },
            "job": {
                "accountScope": "work", "action": "read-only-review", "checkoutPath": "/fixture/atlas",
                "context": "professional", "executorHarness": "claude-code", "idempotencyKey": "delegation-one",
                "jobId": JOB, "launchMarker": "50000000-0000-4000-8000-000000000001", "machineId": MACHINE,
                "modelRequested": "claude-opus-4-6", "poolId": "work",
                "request": {
                    "action": "read-only-review", "checkout": { "path": "/fixture/atlas" }, "constraints": [],
                    "criteria": [], "objective": "Look at the parser once more.", "schemaVersion": 1,
                    "scope": { "commit": "HEAD", "kind": "commit" }, "taskCategory": "correctness",
                },
                "requestDigest": "d".repeat(64), "requestedAt": NOW, "routeId": "work",
                "scope": {
                    "base": "first-parent", "baseRef": null, "baseSha": "b".repeat(40), "commitCount": 1,
                    "headRef": "HEAD", "headSha": "c".repeat(40), "kind": "commit",
                },
                "state": "requested", "taskCategory": "correctness",
            },
        },
        {
            "step": "change-delegation", "jobId": JOB,
            "change": { "at": NOW, "patch": { "startedAt": NOW, "state": "running" } },
        },
        {
            "step": "evaluate-delegation",
            "evaluation": {
                "author": "operator", "authorLabel": "web", "checks": [], "jobId": JOB,
                "kind": "acceptance", "note": null, "recordedAt": NOW, "verdict": "rejected",
            },
        },
    ]));
    let answers = &written["answers"];
    assert_eq!(answers[0]["kind"], "inserted", "{written}");
    assert_eq!(answers[1]["applied"], true, "{written}");
    assert_eq!(answers[2]["kind"], "inserted", "{written}");
    assert_eq!(answers[3]["applied"], true, "{written}");
    // There is nothing to judge yet.
    assert_eq!(answers[4]["kind"], "job-not-ended", "{written}");
}

#[test]
fn a_step_that_is_refused_is_named_and_ends_the_run() {
    let place = Place::new();
    let written = place.write(&json!([name_machine(), import_rows(&["parser"]), {
        "step": "import-rows", "importedAt": NOW, "machine": { "id": "", "label": "" }, "rows": [],
    }, publish_report()]));
    assert_eq!(written["step"], 2);
    let failure = written["failure"].as_str().unwrap();
    assert!(
        failure.starts_with("UsageStoreError: ") && failure.ends_with("Machine identity must be non-empty."),
        "{failure}"
    );
    assert_eq!(place.count("usage_rows"), 1);
    assert_eq!(place.count("served_report_revisions"), 0);
}

#[test]
fn a_step_that_nobody_knows_writes_nothing() {
    let place = Place::new();
    for steps in [
        json!([name_machine(), { "step": "forget-machine" }]),
        json!([name_machine(), { "step": "publish-report", "publishedAt": NOW, "revision": "one" }]),
    ] {
        let output = place.call(&json!({ "dbPath": place.store(), "steps": steps }));
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(!place.store().exists());
    }
}
