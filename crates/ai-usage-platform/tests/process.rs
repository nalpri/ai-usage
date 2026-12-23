//! Child processes that misbehave, and what is left of them.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use std::path::Path;
use std::time::{Duration, Instant};

use ai_usage_platform::process::bounded::{Completed, ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::interactive::InteractiveProcess;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use rustix::process::{Pid, test_kill_process};
use tokio_util::sync::CancellationToken;

const PLENTY: ProcessLimits = ProcessLimits {
    output_bytes: 1024 * 1024,
    time: Duration::from_secs(20),
};

fn shell(script: &str) -> ProcessCommand {
    ProcessCommand {
        program: "/bin/sh".into(),
        arguments: vec!["-c".to_owned(), script.to_owned()],
        directory: None,
        environment: Environment::of_this_process().bounded(),
    }
}

async fn run_shell(script: &str, limits: ProcessLimits) -> Result<Completed<String>, ProcessError> {
    run(&shell(script), limits, &CancellationToken::new(), |_| None).await
}

/// Waits until the processes whose numbers a script wrote are gone. An orphan is reaped by the system, a moment later.
async fn are_gone(file: &Path, count: usize) -> bool {
    let text = std::fs::read_to_string(file).unwrap();
    let pids: Vec<Pid> = text
        .split_whitespace()
        .map(|pid| Pid::from_raw(pid.parse().unwrap()).unwrap())
        .collect();
    assert_eq!(pids.len(), count, "{text}");
    let deadline = Instant::now() + Duration::from_secs(5);
    while pids.iter().any(|pid| test_kill_process(*pid).is_ok()) {
        if Instant::now() > deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    true
}

async fn is_written(file: &Path, lines: usize) {
    while std::fs::read_to_string(file).is_ok_and(|text| text.lines().count() < lines) || !file.exists() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn a_program_that_ends_gives_its_output_and_its_code() {
    let completed = run_shell("printf 'one\\ntwo'; exit 3", PLENTY).await;
    assert_eq!(
        completed,
        Ok(Completed {
            exit_code: 3,
            output: "one\ntwo".to_owned(),
            judged_errors: None,
        })
    );
}

#[tokio::test]
async fn an_output_in_many_parts_is_whole() {
    let script = "i=0; while [ $i -lt 20000 ]; do echo line-$i; i=$((i+1)); done";
    let output = run_shell(script, PLENTY).await.unwrap().output;
    assert_eq!(output.lines().count(), 20_000);
    assert!(output.ends_with("line-19999\n"));
}

#[tokio::test]
async fn a_child_gets_the_environment_and_the_directory_it_is_given() {
    let directory = tempfile::tempdir().unwrap();
    let mut command = shell("printf '%s|%s|%s' \"${CARGO_MANIFEST_DIR-none}\" \"$NAMED\" \"$(pwd -P)\"");
    command.environment = command.environment.with("NAMED", "given");
    command.directory = Some(directory.path().to_owned());
    let completed = run(&command, PLENTY, &CancellationToken::new(), |_| None::<()>)
        .await
        .unwrap();
    let place = directory.path().canonicalize().unwrap();
    assert_eq!(completed.output, format!("none|given|{}", place.display()));
}

#[tokio::test]
async fn short_diagnostics_are_judged_and_long_ones_are_not() {
    for (length, expected) in [(4096, Some(4096)), (4097, None)] {
        let script = format!("head -c {length} /dev/zero | tr '\\0' x >&2");
        let completed = run(&shell(&script), PLENTY, &CancellationToken::new(), |errors| {
            Some(errors.len())
        })
        .await
        .unwrap();
        assert_eq!(completed.judged_errors, expected);
        assert_eq!(completed.output, "");
    }
}

#[tokio::test]
async fn a_program_that_cannot_start_is_unavailable() {
    let mut command = shell("true");
    command.program = "/nowhere/tool".into();
    let missing = run(&command, PLENTY, &CancellationToken::new(), |_| None::<()>).await;
    assert_eq!(missing, Err(ProcessError::Unavailable));

    let mut command = shell("true");
    command.directory = Some("/nowhere".into());
    let homeless = run(&command, PLENTY, &CancellationToken::new(), |_| None::<()>).await;
    assert_eq!(homeless, Err(ProcessError::Unavailable));
}

#[tokio::test]
async fn an_end_that_gives_no_text_is_a_failure() {
    let bytes = run_shell("printf '\\377\\376'", PLENTY).await;
    assert_eq!(bytes, Err(ProcessError::Undecodable));
    let killed = run_shell("echo started; kill -KILL $$", PLENTY).await;
    assert_eq!(killed, Err(ProcessError::Signalled));
}

/// Each script writes its own number and the one of a descendant, which ignores polite requests.
const WITH_DESCENDANT: &str = "(trap '' TERM; while :; do sleep 1; done) & echo $! $$ > pids;";

#[tokio::test]
async fn nothing_is_left_of_a_program_that_passes_a_limit() {
    for (script, time, expected) in [
        ("sleep 60", 300, ProcessError::TimedOut),
        ("trap '' TERM; while :; do sleep 1; done", 300, ProcessError::TimedOut),
        (
            "while :; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done",
            20_000,
            ProcessError::OutputLimit,
        ),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let mut command = shell(&format!("{WITH_DESCENDANT} {script}"));
        command.directory = Some(directory.path().to_owned());
        let limits = ProcessLimits {
            output_bytes: 64 * 1024,
            time: Duration::from_millis(time),
        };
        let ended = run(&command, limits, &CancellationToken::new(), |_| None::<()>).await;
        assert_eq!(ended, Err(expected), "{script}");
        assert!(are_gone(&directory.path().join("pids"), 2).await, "{script}");
    }
}

#[tokio::test]
async fn an_output_that_a_descendant_holds_is_not_a_short_success() {
    let directory = tempfile::tempdir().unwrap();
    let mut command = shell(&format!("{WITH_DESCENDANT} echo line; exit 0"));
    command.directory = Some(directory.path().to_owned());
    let ended = run(&command, PLENTY, &CancellationToken::new(), |_| None::<()>).await;
    assert_eq!(ended, Err(ProcessError::OutputHeld));
    assert!(are_gone(&directory.path().join("pids"), 2).await);
}

/// A descendant that goes on writing does not hold the caller for ever.
#[tokio::test]
async fn a_descendant_that_goes_on_writing_is_not_waited_for() {
    let started = Instant::now();
    let ended = run_shell("(while :; do echo tick; sleep 0.2; done) & exit 0", PLENTY).await;
    assert_eq!(ended, Err(ProcessError::OutputHeld));
    assert!(
        (4..10).contains(&started.elapsed().as_secs()),
        "{:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn nothing_is_left_when_nobody_waits_any_more() {
    let directory = tempfile::tempdir().unwrap();
    let pids = directory.path().join("pids");
    let mut command = shell(&format!("{WITH_DESCENDANT} sleep 60"));
    command.directory = Some(directory.path().to_owned());

    let cancellation = CancellationToken::new();
    let (ended, ()) = tokio::join!(run(&command, PLENTY, &cancellation, |_| None::<()>), async {
        is_written(&pids, 1).await;
        cancellation.cancel();
    });
    assert_eq!(ended, Err(ProcessError::Cancelled));
    assert!(are_gone(&pids, 2).await);

    std::fs::remove_file(&pids).unwrap();
    let ended = run(&command, PLENTY, &cancellation, |_| None::<()>).await;
    assert_eq!(ended, Err(ProcessError::Cancelled));
    assert!(!pids.exists(), "a cancelled caller started the program");

    let cancellation = CancellationToken::new();
    tokio::select! {
        _ = run(&command, PLENTY, &cancellation, |_| None::<()>) => panic!("the program ended"),
        () = is_written(&pids, 1) => {}
    }
    assert!(are_gone(&pids, 2).await, "a dropped wait left its program");
}

#[tokio::test]
async fn a_conversation_goes_line_by_line() {
    let script = "while read -r line; do echo \"got $line\"; echo; done; printf 'the end'";
    let mut process = InteractiveProcess::start(&shell(script), 1024).unwrap();
    for word in ["one", "two"] {
        process.send(word).await.unwrap();
        assert_eq!(process.next_line().await, Ok(Some(format!("got {word}").into_bytes())));
        assert_eq!(process.next_line().await, Ok(Some(Vec::new())));
    }
    process.stop(Duration::from_secs(5), Duration::ZERO).await;
}

#[tokio::test]
async fn a_wait_that_is_given_up_loses_no_part_of_a_line() {
    let script = "printf 'one '; read -r line; echo \"$line\"";
    let mut process = InteractiveProcess::start(&shell(script), 1024).unwrap();
    let patience = Duration::from_millis(300);
    assert!(tokio::time::timeout(patience, process.next_line()).await.is_err());
    process.send("two").await.unwrap();
    assert_eq!(process.next_line().await, Ok(Some(b"one two".to_vec())));
}

#[tokio::test]
async fn a_program_that_ends_ends_the_conversation() {
    let mut process = InteractiveProcess::start(&shell("printf 'a\\nb'"), 1024).unwrap();
    assert_eq!(process.next_line().await, Ok(Some(b"a".to_vec())));
    assert_eq!(process.next_line().await, Ok(Some(b"b".to_vec())));
    assert_eq!(process.next_line().await, Ok(None));
    while process.send("anybody").await.is_ok() {}
    assert_eq!(process.send("anybody").await, Err(ProcessError::Closed));
}

/// The whole conversation counts, in short lines or in one that never ends.
#[tokio::test]
async fn a_conversation_has_a_limit() {
    for script in [
        "while :; do echo 0123456789; done",
        "while :; do printf 0123456789; done",
    ] {
        let mut process = InteractiveProcess::start(&shell(script), 100_000).unwrap();
        let mut read = 0;
        let error = loop {
            match process.next_line().await {
                Ok(line) => read += line.unwrap().len() + 1,
                Err(error) => break error,
            }
        };
        assert_eq!(error, ProcessError::OutputLimit);
        assert!(read <= 100_000, "{read}");
        process.stop(Duration::ZERO, Duration::from_secs(1)).await;
    }
}

#[tokio::test]
async fn a_program_may_finish_once_its_input_is_closed() {
    let directory = tempfile::tempdir().unwrap();
    let mut command = shell("while read -r line; do :; done; sleep 0.1; echo done > finished");
    command.directory = Some(directory.path().to_owned());
    let process = InteractiveProcess::start(&command, 1024).unwrap();
    process.stop(Duration::from_secs(10), Duration::ZERO).await;
    assert!(directory.path().join("finished").exists());
}

#[tokio::test]
async fn a_stubborn_program_is_killed_with_its_descendants() {
    let directory = tempfile::tempdir().unwrap();
    let pids = directory.path().join("pids");
    let mut command = shell(&format!("trap '' TERM; {WITH_DESCENDANT} while :; do sleep 1; done"));
    command.directory = Some(directory.path().to_owned());

    let process = InteractiveProcess::start(&command, 1024).unwrap();
    is_written(&pids, 1).await;
    let started = Instant::now();
    let patience = Duration::from_millis(200);
    process.stop(patience, patience).await;
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(are_gone(&pids, 2).await);

    std::fs::remove_file(&pids).unwrap();
    let process = InteractiveProcess::start(&command, 1024).unwrap();
    is_written(&pids, 1).await;
    drop(process);
    assert!(are_gone(&pids, 2).await, "a dropped conversation left its program");
}
