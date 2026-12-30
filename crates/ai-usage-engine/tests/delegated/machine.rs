//! A machine for an engine of either language, with a checkout that work can be handed out in to either client.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::panic,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::time::{Duration, Instant};

use ai_usage_control::command::{Command, QualificationPurpose};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use jiff::SignedDuration;
use serde_json::{Map, Value, json};

use crate::delegated::{self, TABLES, both};
use crate::machine::{MACHINE, has_settings, reviewable, root};
use crate::reviewed::{claude, git, reads_limits, route, sees};
use crate::support::{LONGEST, Machine};

const CODEX: ExecutorHarness = ExecutorHarness::Codex;

/// Both clients, and what either of them does with a job.
pub fn clients(work: &str) -> String {
    both(&claude(work))
}

/// Its clients do this with a job, and nothing keeps one from them. No source runs by itself. The checkout has three
/// commits.
pub fn delegable(work: &str) -> Machine {
    let machine = reviewable("");
    machine.behaves_always(&clients(work));
    let mut settings = settings(&machine);
    let mut declared = settings["routing"]["executors"][0].clone();
    declared["harness"] = json!(CODEX);
    settings["routing"]["executors"].as_array_mut().unwrap().push(declared);
    let codex = json!({ "accountScope": "personal", "context": "professional", "harness": CODEX });
    settings["delegation"]["routes"].as_array_mut().unwrap().push(codex);
    has_settings(&machine, &settings);

    let clock = Clock::from_environment().unwrap();
    let ago = |minutes| clock.now() - SignedDuration::from_mins(minutes);
    let mut writer = StoreWriter::open(&machine.path(machine.database), &clock).unwrap();
    sees(&mut writer, MACHINE, CODEX, None, ago(2));
    reads_limits(&mut writer, MACHINE, CODEX, &[], ago(3));

    let checkout = root(&machine).join("work/checkout");
    std::fs::write(checkout.join("a.txt"), "one\ntwo\nthree\n").unwrap();
    git(&checkout, &["commit", "-q", "-a", "-m", "third"]);
    machine
}

pub fn settings(machine: &Machine) -> Value {
    serde_json::from_slice(&std::fs::read(machine.path("home/.config/ai-usage/config.json")).unwrap()).unwrap()
}

/// Asks for a review of this commit.
pub fn request(machine: &Machine, commit: &str) -> Map<String, Value> {
    delegated::request(&root(machine).join("work/checkout"), commit)
}

pub fn qualify(request: Map<String, Value>) -> Command {
    Command::QualifyDelegation {
        purpose: QualificationPurpose::Delegation,
        request,
    }
}

/// Asks for a job by the name that whoever asks has for it.
pub fn start(name: &str, request: Map<String, Value>, selection: Map<String, Value>) -> Command {
    Command::StartDelegation {
        idempotency_key: format!("caller:{name}"),
        request,
        selection,
    }
}

/// The route of this client on the machine.
pub fn route_of(harness: ExecutorHarness) -> String {
    route(MACHINE, harness)
}

/// Every job of the machine, the oldest one first.
pub fn jobs(machine: &Machine) -> Vec<Map<String, Value>> {
    delegated::rows(&machine.path(machine.database), TABLES[0])
}

/// The job once it is in this state.
pub async fn is_job(machine: &Machine, id: &str, state: &str) -> Map<String, Value> {
    let deadline = Instant::now() + LONGEST;
    loop {
        let job = jobs(machine).into_iter().find(|job| job["job_id"] == id);
        let job = job.unwrap_or_else(|| panic!("there is no job {id}"));
        if job["state"] == state {
            return job;
        }
        assert!(Instant::now() < deadline, "the job is not {state}: {job:?}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// The jobs that have a private directory.
pub fn directories(machine: &Machine) -> Vec<String> {
    machine.names_in("state/delegation")
}

/// Waits until no job has a private directory any more: that goes last, once everything is told of a job.
pub async fn has_no_directory(machine: &Machine) {
    let deadline = Instant::now() + LONGEST;
    while !directories(machine).is_empty() {
        assert!(Instant::now() < deadline, "{:?} are still there", directories(machine));
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}
