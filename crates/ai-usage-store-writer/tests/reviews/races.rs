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

#[test]
fn waiting_admission_sees_the_holder_committed_while_it_waited() {
    for job_waits in [false, true] {
        let (_temp, mut first) = store();
        let mut second = open(first.path());
        let barrier = Barrier::new(2);
        let mut a = attempt("waiting", "/a");
        a.idempotency_key = "waiting".into();
        let j = job("waiting", "/a");
        std::thread::scope(|scope| {
            let waiting = first
                .transaction("fixture", |db| {
                    let start = &barrier;
                    let handle = scope.spawn(move || {
                        start.wait();
                        if job_waits {
                            json!(request_delegation_job(&mut second, &j, LIMITS).unwrap())
                        } else {
                            json!(request_review_attempt(&mut second, &a).unwrap())
                        }
                    });
                    barrier.wait();
                    std::thread::sleep(Duration::from_millis(50));
                    assert!(!handle.is_finished());
                    db.execute(
                        "INSERT INTO review_attempts (
                        attempt_id,machine_id,idempotency_key,action,target_harness,source_session_id,checkout_path,
                        candidate_id,executor_harness,state,requested_at,updated_at,base_sha,head_sha
                    ) VALUES ('holder','desk','holder','read-only-review','claude','one','/a',
                        'candidate','claude-code','requested',?1,?1,?2,?3)",
                        (super::AT, "a".repeat(40), "b".repeat(40)),
                    )?;
                    Ok(handle)
                })
                .unwrap();
            let result = waiting.join().unwrap();
            assert_eq!(result["kind"], "target-reserved");
            assert_eq!(result["holder"]["id"], "holder");
        });
    }
}

fn race_input(side: &str, is_job: bool, path: &str) -> serde_json::Value {
    if is_job {
        let mut j = super::sample("job");
        j["jobId"] = json!(side);
        j["idempotencyKey"] = json!(format!("race-key-{side}"));
        j["checkoutPath"] = json!(path);
        j["request"]["checkout"]["path"] = json!(path);
        json!({"job":j,"limits":{"maxAttempts":2,"maxConcurrent":1}})
    } else {
        let mut a = super::sample("attempt");
        a["attemptId"] = json!(side);
        a["idempotencyKey"] = json!(format!("race-key-{side}"));
        a["target"]["checkoutPath"] = json!(path);
        json!({"attempt":a})
    }
}

fn admit(w: &mut StoreWriter, input: &serde_json::Value) -> serde_json::Value {
    if let Some(j) = input.get("job") {
        json!(request_delegation_job(w, &super::decode(j), super::decode(&input["limits"])).unwrap())
    } else {
        json!(request_review_attempt(w, &super::decode(&input["attempt"])).unwrap())
    }
}

struct Participant(std::process::Child);
impl Drop for Participant {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn wait_until(deadline: Instant, mut ready: impl FnMut() -> bool) {
    while !ready() {
        assert!(Instant::now() < deadline, "TypeScript/Rust race timed out");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// Far longer than one race takes, also where starting a process is slow.
const LONGEST: Duration = Duration::from_secs(60);

fn cross_process_race(rust_job: bool, bun_job: bool, pool: bool, first: Option<&str>) {
    let deadline = Instant::now() + LONGEST;
    let (temp, mut w) = store();
    let dir = temp.path();
    let rust = race_input("rust", rust_job, "/a");
    let bun = race_input("bun", bun_job, if pool { "/b" } else { "/a" });
    let spawn = |cmd: &mut Command, input: &serde_json::Value| {
        Participant(
            cmd.current_dir(dir)
                .env("HOME", dir)
                .env("REVIEW_RACE_REQUEST", input.to_string())
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap(),
        )
    };
    let mut native = spawn(
        Command::new(std::env::current_exe().unwrap()).args([
            "--ignored",
            "--nocapture",
            "--exact",
            "races::typescript_and_rust_replay_after_commit",
        ]),
        &rust,
    );
    let mut script = Command::new("bun");
    script
        .arg("--no-env-file")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/typescript/review-race.js"));
    let mut reference = spawn(&mut script, &bun);
    wait_until(deadline, || {
        assert!(native.0.try_wait().unwrap().is_none());
        assert!(reference.0.try_wait().unwrap().is_none());
        dir.join("bun.ready").exists() && dir.join("rust.ready").exists()
    });
    // Keep the simultaneous start as well as deterministic wins by each implementation.
    if let Some(side) = first {
        std::fs::write(dir.join(format!("{side}.start")), "").unwrap();
        wait_until(deadline, || {
            assert!(native.0.try_wait().unwrap().is_none());
            assert!(reference.0.try_wait().unwrap().is_none());
            dir.join(format!("{side}.committed")).exists()
        });
    }
    std::fs::write(dir.join("start"), "").unwrap();
    wait_until(deadline, || {
        for (name, child) in [("rust", &mut native), ("bun", &mut reference)] {
            if let Some(status) = child.0.try_wait().unwrap() {
                assert!(
                    status.success(),
                    "{name} exited with {status} (rust_job {rust_job}, bun_job {bun_job}, pool {pool})"
                );
            }
        }
        ["rust", "bun"]
            .iter()
            .all(|side| dir.join(format!("{side}.committed")).exists() || dir.join(format!("{side}.reply")).exists())
    });
    assert_ne!(
        dir.join("rust.committed").exists(),
        dir.join("bun.committed").exists(),
        "exactly one writer must commit"
    );
    let (winner, loser, request, process, other) = if dir.join("rust.committed").exists() {
        ("rust", "bun", &rust, &mut native, &mut reference)
    } else {
        ("bun", "rust", &bun, &mut reference, &mut native)
    };
    if let Some(side) = first {
        assert_eq!(winner, side);
    }
    assert!(!dir.join(format!("{winner}.reply")).exists());
    process.0.kill().unwrap();
    wait_until(deadline, || {
        process.0.try_wait().unwrap().is_some() && other.0.try_wait().unwrap().is_some()
    });
    assert!(other.0.wait().unwrap().success());
    assert_eq!(
        std::fs::read_to_string(dir.join(format!("{loser}.reply"))).unwrap(),
        if pool { "pool-busy" } else { "target-reserved" }
    );
    let check_holder = |w: &StoreWriter| {
        let held = query_review_reservations(&snapshot(w), "desk").unwrap();
        assert_eq!(held.holders.len(), 1);
        assert_eq!(held.holders[0].id, winner);
    };
    check_holder(&w);
    // Replay the dead process's exact request through both implementations.
    let mut replay = spawn(script.arg("replay"), request);
    wait_until(deadline, || replay.0.try_wait().unwrap().is_some());
    assert!(replay.0.wait().unwrap().success());
    let reference: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("bun.replay")).unwrap()).unwrap();
    assert_eq!(reference["kind"], "reused");
    let id = if request.get("job").is_some() {
        &reference["job"]["jobId"]
    } else {
        &reference["attempt"]["attemptId"]
    };
    assert_eq!(id, winner);
    check_holder(&w);
    assert_eq!(admit(&mut w, request), reference);
    check_holder(&w);
}

#[test]
#[ignore = "needs Bun and the TypeScript dependencies"]
fn typescript_and_rust_replay_after_commit() {
    if let Ok(input) = std::env::var("REVIEW_RACE_REQUEST") {
        let deadline = Instant::now() + LONGEST;
        let directory = std::env::current_dir().unwrap();
        assert!(directory.starts_with(std::env::temp_dir().canonicalize().unwrap()));
        assert!(directory.join("store.sqlite").is_file());
        let mut w = open(&directory.join("store.sqlite"));
        let request = serde_json::from_str(&input).unwrap();
        std::fs::write("rust.ready", "").unwrap();
        wait_until(deadline, || {
            Path::new("start").exists() || Path::new("rust.start").exists()
        });
        let reply = admit(&mut w, &request);
        if reply["kind"] == "inserted" {
            std::fs::write("rust.committed", "").unwrap();
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
            panic!("Winner was never stopped");
        }
        std::fs::write("rust.reply", reply["kind"].as_str().unwrap()).unwrap();
        return;
    }
    for (rust_job, bun_job) in [(false, false), (true, true), (false, true), (true, false)] {
        for pool in [false, true] {
            for first in [None, Some("rust"), Some("bun")] {
                cross_process_race(rust_job, bun_job, pool, first);
            }
        }
    }
}
