//! A machine for an engine of either language, with a session that may be reviewed.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::os::unix::fs::symlink;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::{Command, ReviewAction, ReviewTarget};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use jiff::SignedDuration;
use rusqlite::Connection;
use rustix::process::{Pid, test_kill_process};
use serde_json::{Map, Value, json};

use crate::reviewed::{self, SESSION, claude, route};
use crate::support::{LONGEST, Machine};

/// The id of every machine of `support`.
pub const MACHINE: &str = "10000000-0000-4000-8000-000000000001";
const CLAUDE: ExecutorHarness = ExecutorHarness::ClaudeCode;

/// Its Claude Code does this with a review, and nothing keeps a review from it. No source runs by itself.
pub fn reviewable(review: &str) -> Machine {
    let machine = Machine::new("");
    machine.install("claude");
    machine.behaves_always(&claude(review));
    let path = std::env::var_os("PATH").unwrap();
    for name in ["git", "ps"] {
        let mut places = std::env::split_paths(&path).map(|directory| directory.join(name));
        // One host has no `ps`, and shows its processes in another way.
        if let Some(program) = places.find(|program| program.is_file()) {
            symlink(program, machine.path("programs").join(name)).unwrap();
        }
    }
    let (work, checkout) = reviewed::work(&root(&machine));
    reviewed::check_out(&checkout);
    let mut settings = reviewed::settings(CLAUDE, &work);
    let off = SourceId::ALL.map(|source| (source.as_str().to_owned(), json!({ "enabled": false })));
    settings["sourcePolicies"] = Value::Object(Map::from_iter(off));
    has_settings(&machine, &settings);

    let clock = Clock::from_environment().unwrap();
    let ago = |minutes| clock.now() - SignedDuration::from_mins(minutes);
    let mut writer = StoreWriter::open(&machine.path(machine.database), &clock).unwrap();
    reviewed::sees(&mut writer, MACHINE, CLAUDE, None, ago(2));
    reviewed::reads_limits(&mut writer, MACHINE, CLAUDE, &[], ago(3));
    reviewed::works_in(&mut writer, MACHINE, checkout.to_str().unwrap());
    machine
}

/// Without a link on the way, as an engine names what is below it.
pub fn root(machine: &Machine) -> PathBuf {
    machine.path("").canonicalize().unwrap()
}

pub fn has_settings(machine: &Machine, settings: &Value) {
    std::fs::write(machine.path("home/.config/ai-usage/config.json"), settings.to_string()).unwrap();
}

/// Asks this route for a review of the session.
pub fn review_with(candidate_id: String) -> Command {
    Command::StartReviewAttempt {
        action: ReviewAction::ReadOnlyReview,
        candidate_id,
        target: ReviewTarget {
            desktop_session_id: None,
            harness: "claude".to_owned(),
            source_session_id: SESSION.to_owned(),
        },
    }
}

pub fn review() -> Command {
    review_with(route(MACHINE, CLAUDE))
}

/// Lets a client go on that waits for this.
pub fn lets(machine: &Machine, file: &str) {
    std::fs::write(machine.path("home").join(file), "").unwrap();
}

/// Every review of the machine, the newest one first.
pub fn rows(machine: &Machine) -> Vec<Value> {
    reviewed::attempts(&machine.path(machine.database))
}

/// The newest review once it is in this state.
pub async fn is(machine: &Machine, state: &str) -> Value {
    let deadline = Instant::now() + LONGEST;
    loop {
        let newest = rows(machine).into_iter().next();
        if let Some(row) = newest.as_ref().filter(|row| row["state"] == state) {
            return row.clone();
        }
        assert!(Instant::now() < deadline, "the review is not {state}: {newest:?}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// The process of the review that was started last.
pub fn reviewer(machine: &Machine) -> u32 {
    machine.noted("reviewers").last().unwrap().parse().unwrap()
}

/// Fails when the process is still there after a while.
pub async fn is_gone(pid: u32) {
    let deadline = Instant::now() + LONGEST;
    while test_kill_process(Pid::from_raw(pid.cast_signed()).unwrap()).is_ok() {
        assert!(Instant::now() < deadline, "the client {pid} is still there");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Keeps every engine from writing, for as long as it is there.
pub fn holds_the_store(machine: &Machine) -> Connection {
    let store = Connection::open(machine.path(machine.database)).unwrap();
    store.busy_timeout(LONGEST).unwrap();
    store.execute_batch("BEGIN IMMEDIATE").unwrap();
    store
}
