//! A session whose last commit can be reviewed: its checkout, the settings of somebody who lets it be reviewed, and what
//! the sources would have found out. Claude Code is a script here.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::path::{Path, PathBuf};
use std::process::Command;

use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_store::StoreSnapshot;
use ai_usage_store::reviews::{Query, query_review_attempts};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::executors::record_observations;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, import_batch};
use jiff::{SignedDuration, Timestamp};
use serde_json::{Value, json};

/// The session, as the client that recorded it calls it.
pub const SESSION: &str = "cli-1";
/// The same one in Claude Desktop.
pub const DESKTOP: &str = "local_engine_one";
pub const TITLE: &str = "Fixture: investigate the launcher";
/// What the client answers.
pub const FINDING: &str = "Finding 1: packages/a.ts:7 (low) the summary ignores an empty diff.";
/// The account that the fake app server of Codex is signed in to.
pub const CODEX_ACCOUNT: &str = "0ba6bd87ec7119cf";

/// Tells the test that the client has begun. It is the test that ends the engine, never the client: whoever started a
/// client may be gone, and its parent is then a process of the host.
pub const BEGAN: &str = "echo > \"$HOME/began\"\n";
/// Says that the review has begun.
pub const INIT: &str = r#"say '{"type":"system","subtype":"init","session_id":"native-engine-1"}'
"#;
/// Hands in the review.
pub const RESULT: &str = r#"say '{"type":"result","subtype":"success","is_error":false,"duration_ms":2222,"num_turns":4,"session_id":"native-engine-1","result":"Finding 1: packages/a.ts:7 (low) the summary ignores an empty diff."}'
"#;

/// Waits until the test makes this file in the home, or takes the home away.
pub fn until(file: &str) -> String {
    format!("until [ -e \"$HOME/{file}\" ]; do [ -d \"$HOME\" ] || exit 9; sleep 0.01; done\n")
}

/// Does this, then waits for the file as [`until`] does, but starts nothing meanwhile. It is for a client whose processes
/// are counted: a shell that starts a program is there twice until that is one of its own, each time with its mark. So
/// another shell looks for the file, and is there before anything is done.
pub fn alone_until(file: &str, what: &str) -> String {
    let looks = until(file);
    format!(
        r#"/bin/sh -c 'echo > "$1"
{looks}' - "$HOME/alone-$$" &
until [ -e "$HOME/alone-$$" ]; do [ -d "$HOME" ] || exit 9; sleep 0.01; done
{what}wait
"#
    )
}

/// What Claude Code answers when it is asked for itself, and what it does with a review: it reads all that it is given,
/// and counts how often it was started.
pub fn claude(review: &str) -> String {
    format!(
        r#"case "$*" in
--version) say '2.1.306 (Claude Code)'; exit ;;
--help) say '--print --output-format --verbose --session-id --setting-sources --tools --strict-mcp-config --permission-mode --allowedTools --disallowedTools --model --effort --safe-mode'; exit ;;
'auth status') cat "$HOME/account"; exit ;;
app-server*) exit 3 ;;
esac
cat > "$HOME/prompt"
printf '%s\n' "$*" >> "$HOME/launches"
echo $$ >> "$HOME/reviewers"
{review}"#
    )
}

/// The same one, which only says what it can do once the test lets it `answer`. That is asked right before a review starts.
pub fn answers_late(review: &str) -> String {
    let late = format!("--help) echo > \"$HOME/asked\"\n{}say '", until("answer"));
    claude(review).replacen("--help) say '", &late, 1)
}

/// The route of a declared account of this machine.
pub fn route(machine: &str, harness: ExecutorHarness) -> String {
    format!("declared:{}", json!([machine, harness, "personal"]))
}

/// Runs the installed Git without the settings of whoever runs the tests, always at the same time.
pub fn git(directory: &Path, arguments: &[&str]) -> String {
    let mut git = Command::new("git");
    for variable in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
        git.env_remove(variable);
    }
    for who in ["AUTHOR", "COMMITTER"] {
        git.env(format!("GIT_{who}_NAME"), "Fixture")
            .env(format!("GIT_{who}_EMAIL"), "fixture@example.invalid")
            .env(format!("GIT_{who}_DATE"), "2026-10-20T08:00:00Z");
    }
    let git = git
        .args(arguments)
        .current_dir(directory)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(git.status.success(), "{arguments:?} {git:?}");
    String::from_utf8(git.stdout).unwrap().trim_end().to_owned()
}

/// Makes a checkout there with two commits. The second one is to be reviewed.
pub fn check_out(directory: &Path) {
    std::fs::create_dir_all(directory).unwrap();
    git(directory, &["init", "-q", "-b", "main"]);
    for (text, subject) in [("one\n", "first"), ("one\ntwo\n", "second")] {
        std::fs::write(directory.join("a.txt"), text).unwrap();
        git(directory, &["add", "a.txt"]);
        git(directory, &["commit", "-q", "-m", subject]);
    }
}

/// The settings of somebody who lets one account review whatever is below `work`.
pub fn settings(harness: ExecutorHarness, work: &Path) -> Value {
    json!({
        "delegation": {
            "routes": [{ "accountScope": "personal", "context": "personal", "harness": harness }],
        },
        "routing": {
            "executors": [{
                "accountScope": "personal",
                "authorization": "allowed",
                "capabilities": ["read-only-review"],
                "declaredAt": "2026-10-21T08:00:00.000Z",
                "harness": harness,
                "quality": "review-capable",
                "subscription": "verified",
                "targets": [{ "kind": "any-local-session" }],
            }],
            "reviewTargets": [{ "checkoutPath": work, "label": "fixture" }],
        },
    })
}

/// Stores that this client is there and signed in.
pub fn sees(writer: &mut StoreWriter, machine: &str, harness: ExecutorHarness, account: Option<&str>, at: Timestamp) {
    let observation = ExecutorObservation {
        account_fingerprint: account.map(str::to_owned),
        auth_evidence: "a fixture".to_owned(),
        auth_method: None,
        auth_state: AuthState::LoggedIn,
        binary_path: Some("/nowhere/client".to_owned()),
        harness,
        machine_id: machine.to_owned(),
        observed_at: Instant::from(at),
        outcome: ObservationOutcome::Observed,
        version: Some("2.1.306 (Claude Code)".to_owned()),
    };
    assert_eq!(record_observations(writer, &[observation]).unwrap(), 1);
}

/// Stores that there is enough left of what this client may use, unless other limits say something else.
pub fn reads_limits(
    writer: &mut StoreWriter,
    machine: &str,
    harness: ExecutorHarness,
    others: &[Value],
    at: Timestamp,
) {
    let (provider, label) = match harness {
        ExecutorHarness::ClaudeCode => ("claude", "Claude"),
        ExecutorHarness::Codex => ("codex", "Codex"),
    };
    let mut windows = others.to_vec();
    windows.push(json!({
        "blocked": false,
        "group": "5h",
        "id": "five_hour",
        "label": "5h",
        "limitSeconds": 18_000,
        "remainingPercent": 70,
        "resetsAt": Instant::from(at + SignedDuration::from_hours(3)).to_string(),
        "scope": "global",
        "usedPercent": 30,
    }));
    let observation = json!({
        "accountScope": null,
        "machineId": machine,
        "machineLabel": "Engine Machine",
        "observedAt": Instant::from(at).to_string(),
        "plan": "max",
        "providerGeneratedAt": null,
        "providerKey": provider,
        "providerLabel": label,
        "source": { "confidence": "authoritative", "key": "fixture-quota", "mode": "poll" },
        "state": if others.is_empty() { "ok" } else { "partial" },
        "windows": windows,
    });
    let batch = QuotaBatch {
        items: vec![QuotaItem {
            observation: ExactJson::read(&observation.to_string()).unwrap(),
            source_event_key: Some(format!("fixture-{at}")),
        }],
        cursors: Vec::new(),
        imported_at: at,
    };
    assert_eq!(import_batch(writer, &batch).unwrap().inserted, 1);
}

/// Stores the session, which works in this directory.
pub fn works_in(writer: &mut StoreWriter, machine: &str, directory: &str) {
    let write = "INSERT INTO claude_desktop_sessions (
            machine_id, desktop_session_id, account_directory, organization_directory, cli_session_id,
            prior_cli_session_ids_json, file_path, file_modified_at, observed_at, format, content_hash, title,
            title_source, created_at, last_activity_at, archived, cwd, written_branches_json, open_suggestions_json,
            resolved_suggestions_json, declared_pull_requests_json, side_session_notes_json, first_imported_at,
            last_imported_at)
        VALUES (?1, ?2, 'account-a', 'org-a', ?3, '[]', 'fixture.json', ?6, ?6, 'claude-desktop-session-v1', 'hash', ?4,
            'auto', ?6, ?6, 0, ?5, '[]', '[]', '{}', '[]', '[]', ?6, ?6)";
    let at = "2026-10-22T09:00:00.000Z";
    let stored = writer.transaction("fixture", |store| {
        Ok(store.execute(write, (machine, DESKTOP, SESSION, TITLE, directory, at))?)
    });
    assert_eq!(stored.unwrap(), 1);
}

/// Every review that the store has, the newest one first.
pub fn attempts(database: &Path) -> Vec<Value> {
    let store = StoreSnapshot::open(database).unwrap();
    query_review_attempts(&store, &Query::default()).unwrap().attempts
}

/// The directory that `settings` lets be reviewed, and the checkout in it.
pub fn work(root: &Path) -> (PathBuf, PathBuf) {
    let work = root.join("work");
    let checkout = work.join("checkout");
    (work, checkout)
}
