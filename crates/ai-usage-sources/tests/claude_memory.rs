//! The memory that a transcript takes, in a process of its own: its peak is the one of the process.
#![cfg(target_os = "linux")]
#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::fs;

use ai_usage_domain::text_order::TextOrder;
use ai_usage_sources::claude_sessions::transcript::Outcome;
use ai_usage_sources::claude_sessions::{Budget, read_transcript};
use jiff::tz::TimeZone;
use serde_json::json;
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const CALLS: usize = 2048;
const ID_BYTES: usize = 128 * 1024;
const MIB: usize = 1024 * 1024;

fn peak_bytes() -> usize {
    let status = fs::read_to_string("/proc/self/status").unwrap();
    let peak = status.lines().find_map(|line| line.strip_prefix("VmHWM:")).unwrap();
    let kibibytes: usize = peak.trim().trim_end_matches(" kB").parse().unwrap();
    kibibytes * 1024
}

/// The results of many calls in one record may name the same agent. A copy of its id for each of them would be 256 MiB.
#[test]
fn a_long_id_is_not_copied_for_each_launch() {
    let directory = TempDir::new().unwrap();
    let path = directory.path().join("session.jsonl");
    let time = "2026-08-20T10:00:00Z";
    let blocks = |of: &dyn Fn(String) -> serde_json::Value| (0..CALLS).map(|call| of(format!("t{call}"))).collect();
    let calls: Vec<_> = blocks(&|id| json!({ "type": "tool_use", "id": id, "name": "Agent", "input": {} }));
    let results: Vec<_> = blocks(&|id| json!({ "type": "tool_result", "tool_use_id": id }));
    let records = [
        json!({ "type": "user", "timestamp": time, "message": { "content": "Fix the login" } }),
        json!({ "type": "assistant", "timestamp": time, "message": { "content": calls } }),
        json!({
            "type": "user",
            "timestamp": time,
            "message": { "content": results },
            "toolUseResult": { "agentId": "x".repeat(ID_BYTES) },
        }),
    ];
    fs::write(&path, records.map(|record| format!("{record}\n")).concat()).unwrap();
    let before = peak_bytes();
    let (budget, order) = (Budget::default(), TextOrder::new().unwrap());
    let read = read_transcript(&path, &budget, &TimeZone::UTC, &order, &CancellationToken::new()).unwrap();
    let taken = peak_bytes() - before;
    let Outcome::Session(session) = read.outcome else {
        panic!("{read:?}");
    };
    assert_eq!(session.children.len(), 1);
    assert!(session.launches.launches.is_empty() && !session.launches.is_complete);
    assert!(taken < 64 * MIB, "{} MiB", taken / MIB);
}
