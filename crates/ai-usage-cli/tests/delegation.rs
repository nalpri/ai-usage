//! Inputs at the process boundary, including the pipe the operator keeps open.
#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a fixture that cannot be made fails its test"
)]
mod support;
use std::fs::write;
use std::io::{Seek as _, Write as _};
use std::process::{Child, Stdio};
use std::time::{Duration, Instant};
use support::{Answer, INSTANCE, LONGEST, Machine};

fn before_eof(mut child: Child) -> Answer {
    let began = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if began.elapsed() >= LONGEST {
            drop(child.kill());
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    Answer::of(child.wait_with_output().unwrap())
}

#[test]
fn a_worker_refuses_to_delegate_even_with_an_empty_depth_and_no_request_file() {
    let machine = Machine::new();
    for line in [
        "delegation qualify --request absent",
        &format!("delegation start --request absent --key synthetic-key --qualification {INSTANCE} --route r"),
    ] {
        let output = machine
            .command(line)
            .env("AI_USAGE_DELEGATION_DEPTH", "")
            .output()
            .unwrap();
        assert_eq!(
            Answer::of(output),
            Answer::failed(
                "This process runs as a delegated worker (AI_USAGE_DELEGATION_DEPTH is set); a worker never delegates. Keep the task."
            )
        );
    }
}

/// Wait for the process to open its end, without leaving a blocked writer if it refuses the pipe.
fn pipe_writer(machine: &Machine, child: &mut Child) -> std::fs::File {
    use rustix::fs::{Mode, OFlags, open};
    let began = Instant::now();
    loop {
        if let Ok(fd) = open(
            machine.at("work/pipe"),
            OFlags::WRONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        ) {
            return fd.into();
        }
        assert!(child.try_wait().unwrap().is_none(), "request pipe refused");
        if began.elapsed() >= LONGEST {
            drop(child.kill());
            drop(child.wait());
            panic!("request pipe was not opened");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn pipe(machine: &Machine) {
    use rustix::fs::{CWD, Mode, mkfifoat};
    mkfifoat(CWD, machine.at("work/pipe"), Mode::RWXU).unwrap();
}

#[test]
fn an_idle_request_pipe_can_be_interrupted() {
    use rustix::process::{Pid, Signal, kill_process};
    let machine = Machine::new();
    pipe(&machine);
    let mut child = machine
        .command("delegation qualify --request pipe")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let writer = pipe_writer(&machine, &mut child);
    kill_process(Pid::from_raw(i32::try_from(child.id()).unwrap()).unwrap(), Signal::INT).unwrap();
    assert_eq!(
        before_eof(child),
        Answer {
            code: Some(130),
            stdout: String::new(),
            stderr: "Error: The delegation command was cancelled.\n".into()
        }
    );
    drop(writer);
}

#[test]
fn both_request_sources_stop_at_the_first_excess_byte() {
    let machine = Machine::new();
    let cases: serde_json::Value = serde_json::from_str(include_str!("golden/work.json")).unwrap();
    let mut input = format!("\u{feff}{}", cases["files"]["request"].as_str().unwrap()).into_bytes();
    input.resize(65536, b' ');
    let file = machine.at("work/request");
    write(&file, &input).unwrap();
    let line = "delegation qualify --request";
    let missing = machine.run(&format!("{line} request"));
    assert!(missing.stderr.starts_with("Error: No usage engine is running"));
    let stdin = std::fs::File::open(&file).unwrap();
    assert_eq!(
        Answer::of(machine.command(&format!("{line} -")).stdin(stdin).output().unwrap()),
        missing
    );
    let large = Answer::failed("The delegation request exceeds 64 KiB.");
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_len(64 * 1024 * 1024)
        .unwrap();
    assert_eq!(machine.run(&format!("{line} request")), large);
    let mut input_file = std::fs::File::open(&file).unwrap();
    let stdin = input_file.try_clone().unwrap();
    let output = machine.command(&format!("{line} -")).stdin(stdin).output().unwrap();
    assert_eq!(Answer::of(output), large);
    assert_eq!(input_file.stream_position().unwrap(), 65537);

    let mut child = machine
        .command(&format!("{line} -"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut pipe = child.stdin.take().unwrap();
    input.push(0xff);
    pipe.write_all(&input).unwrap();

    assert_eq!(before_eof(child), large);
    drop(pipe);
    write(&file, [0xff]).unwrap();
    assert_eq!(
        machine.run(&format!("{line} request")),
        Answer::failed("The delegation request is not a UTF-8 JSON document.")
    );
}

#[test]
fn standard_input_and_worker_refusals_match_the_reference() {
    let cases: serde_json::Value = serde_json::from_str(include_str!("golden/work.json")).unwrap();
    let mut compared = 0;
    for answer in cases["answers"].as_array().unwrap() {
        let Some(source) = answer["source"].as_str() else {
            continue;
        };
        let machine = Machine::new();
        let file = machine.at("work/large");
        let mut command = machine.command("");
        command.args(
            answer["args"]
                .as_array()
                .unwrap()
                .iter()
                .map(|arg| arg.as_str().unwrap()),
        );
        if source == "link" || source == "broken-link" {
            write(machine.at("work/request"), cases["files"]["request"].as_str().unwrap()).unwrap();
            std::os::unix::fs::symlink(
                if source == "link" { "request" } else { "absent" },
                machine.at("work").join(source),
            )
            .unwrap();
        } else if source == "pipe" {
            pipe(&machine);
        } else if source == "worker" {
            command.env("AI_USAGE_DELEGATION_DEPTH", "1");
        } else {
            if source == "stdin" {
                write(&file, cases["files"]["request"].as_str().unwrap()).unwrap();
            } else {
                write(&file, vec![0; 65537]).unwrap();
            }
            if source != "file" {
                command.stdin(std::fs::File::open(&file).unwrap());
            }
        }
        let shown = if source == "pipe" {
            let mut child = command.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
            pipe_writer(&machine, &mut child)
                .write_all(cases["files"]["request"].as_str().unwrap().as_bytes())
                .unwrap();
            before_eof(child)
        } else {
            Answer::of(command.output().unwrap())
        };
        assert_eq!(shown.code.map(i64::from), answer["code"].as_i64());
        assert_eq!(shown.stdout, answer["stdout"]);
        assert_eq!(shown.stderr, answer["stderr"], "{} {source}", answer["args"]);
        compared += 1;
    }
    assert_eq!(compared, 20);
}

#[test]
fn stored_reads_ignore_a_broken_rendezvous_and_a_worker_can_still_cancel() {
    let machine = Machine::new();
    let cancel = format!("delegation cancel {INSTANCE}");
    let missing = machine.run(&cancel);
    assert!(missing.stderr.starts_with("Error: No usage engine is running"));
    let file = machine.at("work/not-a-directory");
    write(&file, "fixture").unwrap();
    let output = machine
        .command(&cancel)
        .env("AI_USAGE_ENGINE_STATE_DIR", &file)
        .output()
        .unwrap();
    assert_eq!(Answer::of(output), missing);
    write(machine.at("state/rendezvous.json"), "broken").unwrap();
    let refused = Answer::failed("The usage engine could not answer the delegation command.");
    assert_eq!(
        Answer::of(
            machine
                .command(&cancel)
                .env("AI_USAGE_DELEGATION_DEPTH", "1")
                .output()
                .unwrap()
        ),
        refused
    );
    assert!(!machine.paths().database.exists());
    machine.found();
    let before = std::fs::read(machine.paths().database).unwrap();
    assert_eq!(machine.run("delegation list").stdout, "Delegation jobs (0)\n  none\n");
    assert_eq!(
        machine.run(&format!("delegation status {INSTANCE}")),
        Answer::failed("No delegation job has this id.")
    );
    let context = machine.run("work context --checkout .");
    assert!(context.stdout.starts_with("Retrieved data:"));
    assert_eq!(before, std::fs::read(machine.paths().database).unwrap());
}

#[test]
fn invalid_text_in_a_request_is_never_repeated() {
    let machine = Machine::new();
    let cases: serde_json::Value = serde_json::from_str(include_str!("golden/work.json")).unwrap();
    let mut request: serde_json::Value = serde_json::from_str(cases["files"]["request"].as_str().unwrap()).unwrap();
    request["objective"] = serde_json::json!("private\u{1b}[2J");
    write(machine.at("work/request"), request.to_string()).unwrap();
    let result = machine.run("delegation qualify --request request --json");
    assert_eq!(
        result,
        Answer::failed(
            "The delegation request is invalid:\n  objective: must be a non-blank printable string of at most 2000 characters"
        )
    );
}

#[test]
fn an_unreadable_stdin_has_a_portable_diagnostic() {
    let machine = Machine::new();
    let command = machine
        .command("delegation qualify --request -")
        .stdin(std::fs::File::open(machine.at("work")).unwrap())
        .output()
        .unwrap();
    assert_eq!(
        Answer::of(command),
        Answer::failed("The delegation request is not a UTF-8 JSON document.")
    );
}
