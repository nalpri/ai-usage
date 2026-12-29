//! Competing writers have opened independent connections before the barrier is lifted.
use super::{
    attempt,
    jobs::{LIMITS, job},
    open, snapshot, store,
};
use ai_usage_store::reviews::reservations::query_review_reservations;
use ai_usage_store_writer::{StoreWriter, delegations::request_delegation_job, reviews::request_review_attempt};
use serde_json::json;
use std::{
    path::Path,
    process::Command,
    sync::Barrier,
    time::{Duration, Instant},
};

fn compete(w: &mut StoreWriter, side: &str, case: &str) -> String {
    let path = if case.ends_with("pool") && side == "job" {
        "/b"
    } else {
        "/a"
    };
    let result = if (side == "attempt" && !case.starts_with("job-")) || case == "identity" {
        let mut a = attempt(side, path);
        a.idempotency_key = "same".into();
        json!(request_review_attempt(w, &a).unwrap())
    } else {
        let mut j = job(side, path);
        if case == "job-identity" {
            j.idempotency_key = "same-key".into();
        }
        json!(request_delegation_job(w, &j, LIMITS).unwrap())
    };
    result["kind"].as_str().unwrap().to_owned()
}

fn check_race(case: &str, mut outcomes: Vec<String>) {
    outcomes.sort();
    let other = match case {
        "pool" | "job-pool" => "pool-busy",
        "identity" | "job-identity" => "reused",
        _ => "target-reserved",
    };
    assert_eq!(outcomes, ["inserted", other]);
}

#[test]
fn two_connections_race_for_the_last_slot_and_for_the_target() {
    for case in ["pool", "target", "identity", "job-pool", "job-target", "job-identity"] {
        let (_temp, mut a) = store();
        let mut b = open(a.path());
        let barrier = Barrier::new(2);
        let results = std::thread::scope(|scope| {
            let first = scope.spawn(|| {
                barrier.wait();
                compete(&mut a, "attempt", case)
            });
            barrier.wait();
            vec![compete(&mut b, "job", case), first.join().unwrap()]
        });
        check_race(case, results);
        assert_eq!(
            query_review_reservations(&snapshot(&a), "desk").unwrap().holders.len(),
            1
        );
    }
}

fn wait_for(path: &Path) {
    let start = Instant::now();
    while !path.exists() {
        assert!(
            start.elapsed() < Duration::from_secs(30),
            "child process barrier timed out"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn two_processes_race_for_the_last_slot_and_for_the_target() {
    if let Ok(side) = std::env::var("REVIEW_RACE_SIDE") {
        assert!(matches!(side.as_str(), "attempt" | "job"));
        let directory = std::env::current_dir().unwrap();
        assert!(directory.starts_with(std::env::temp_dir().canonicalize().unwrap()));
        assert!(directory.join("store.sqlite").is_file());
        let mut w = open(&directory.join("store.sqlite"));
        std::fs::write(directory.join(format!("{side}.ready")), "").unwrap();
        wait_for(&directory.join("start"));
        let answer = compete(&mut w, &side, &std::env::var("REVIEW_CASE").unwrap());
        std::fs::write(directory.join(side), answer).unwrap();
        return;
    }
    for case in ["pool", "target", "identity", "job-pool", "job-target", "job-identity"] {
        let (temp, w) = store();
        let sides = ["attempt", "job"];
        let children = sides.map(|side| {
            Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "races::two_processes_race_for_the_last_slot_and_for_the_target",
                ])
                .stdout(std::process::Stdio::null())
                .env("REVIEW_RACE_SIDE", side)
                .env("REVIEW_CASE", case)
                .current_dir(temp.path())
                .spawn()
                .unwrap()
        });
        for side in sides {
            wait_for(&temp.path().join(format!("{side}.ready")));
        }
        std::fs::write(temp.path().join("start"), "").unwrap();
        for mut child in children {
            assert!(child.wait().unwrap().success());
        }
        check_race(
            case,
            sides
                .map(|side| std::fs::read_to_string(temp.path().join(side)).unwrap())
                .to_vec(),
        );
        assert_eq!(
            query_review_reservations(&snapshot(&w), "desk").unwrap().holders.len(),
            1
        );
    }
}
