//! Child processes that misbehave, and what is left of them.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use std::fs::{File, Permissions};
use std::io::Write as _;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::time::{Duration, Instant};

use ai_usage_platform::process::bounded::{Completed, ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::interactive::InteractiveProcess;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use rustix::process::{Pid, WaitId, WaitIdOptions, test_kill_process, waitid};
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

/// Waits for a script to write this many lines. One that never does fails the test.
async fn is_written(file: &Path, lines: usize) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while std::fs::read_to_string(file).map_or(0, |text| text.lines().count()) < lines {
        assert!(Instant::now() < deadline, "{} was not written", file.display());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Starts a script and waits until it wrote all it has to say, so that the first read gets it at once. A script alone
/// cannot promise that: many tools write each line for itself, and a slow machine shows it.
async fn have_said(says: &str, maximum: usize) -> InteractiveProcess {
    let directory = tempfile::tempdir().unwrap();
    let mut command = shell(&format!("{says}; echo > said; exec sleep 60"));
    command.directory = Some(directory.path().to_owned());
    let process = InteractiveProcess::start(&command, maximum).unwrap();
    is_written(&directory.path().join("said"), 1).await;
    process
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
async fn the_mark_before_a_text_is_no_part_of_it() {
    let output = async |script| run_shell(script, PLENTY).await.map(|completed| completed.output);
    assert_eq!(output(r"printf '\357\273\277[]'").await, Ok("[]".to_owned()));
    assert_eq!(
        output(r"printf '\357\273\277\357\273\277'").await,
        Ok("\u{feff}".to_owned())
    );
    // It counts among what is read all the same.
    let limited = async |output_bytes| {
        let limits = ProcessLimits { output_bytes, ..PLENTY };
        let completed = run_shell(r"printf '\357\273\277[]'", limits).await;
        completed.map(|completed| completed.output)
    };
    assert_eq!(limited(5).await, Ok("[]".to_owned()));
    assert_eq!(limited(4).await, Err(ProcessError::OutputLimit));
    let command = shell(r"printf '\357\273\277word' >&2");
    let judge = |errors: &str| Some(errors.to_owned());
    let completed = run(&command, PLENTY, &CancellationToken::new(), judge).await;
    assert_eq!(completed.unwrap().judged_errors.as_deref(), Some("word"));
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

/// What an update that is being installed looks like.
#[tokio::test]
async fn a_file_that_the_system_does_not_run_is_refused() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("tool");
    let mut command = shell("true");
    command.program.clone_from(&path);
    for (content, is_held) in [
        ("", false),
        ("true\n", false),
        ("\x7fELF", false),
        ("#!/bin/sh\n", true),
    ] {
        let mut file = File::create(&path).unwrap();
        file.write_all(content.as_bytes()).unwrap();
        file.set_permissions(Permissions::from_mode(0o755)).unwrap();
        let held = is_held.then_some(file);
        let refused = run(&command, PLENTY, &CancellationToken::new(), |_| None::<()>).await;
        assert_eq!(refused, Err(ProcessError::Refused), "{content:?}");
        drop(held);
    }
    std::fs::set_permissions(&path, Permissions::from_mode(0o644)).unwrap();
    let forbidden = run(&command, PLENTY, &CancellationToken::new(), |_| None::<()>).await;
    assert_eq!(forbidden, Err(ProcessError::Unavailable));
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
async fn nothing_is_left_of_a_program_that_writes_too_much() {
    let directory = tempfile::tempdir().unwrap();
    let mut command = shell(&format!(
        "{WITH_DESCENDANT} while :; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done"
    ));
    command.directory = Some(directory.path().to_owned());
    let limits = ProcessLimits {
        output_bytes: 64 * 1024,
        ..PLENTY
    };
    let ended = run(&command, limits, &CancellationToken::new(), |_| None::<()>).await;
    assert_eq!(ended, Err(ProcessError::OutputLimit));
    assert!(are_gone(&directory.path().join("pids"), 2).await);
}

/// Once the processes are there, the clock leaps to the next deadline whenever nothing else happens.
#[tokio::test]
async fn nothing_is_left_of_a_program_that_takes_too_long() {
    for script in ["sleep 60", "trap '' TERM; while :; do sleep 1; done"] {
        let directory = tempfile::tempdir().unwrap();
        let pids = directory.path().join("pids");
        let mut command = shell(&format!("{WITH_DESCENDANT} {script}"));
        command.directory = Some(directory.path().to_owned());
        let cancellation = CancellationToken::new();
        let (ended, ()) = tokio::join!(run(&command, PLENTY, &cancellation, |_| None::<()>), async {
            is_written(&pids, 1).await;
            tokio::time::pause();
        });
        tokio::time::resume();
        assert_eq!(ended, Err(ProcessError::TimedOut), "{script}");
        assert!(are_gone(&pids, 2).await, "{script}");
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
        process.send(word);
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
    process.send("two");
    assert_eq!(process.next_line().await, Ok(Some(b"one two".to_vec())));
}

#[tokio::test]
async fn a_program_that_ends_ends_the_conversation() {
    let mut process = InteractiveProcess::start(&shell("printf 'a\nb'"), 1024).unwrap();
    assert_eq!(process.next_line().await, Ok(Some(b"a".to_vec())));
    // It was cut before its end, so nobody knows whether this is all of it. Whoever wants it can have it.
    assert_eq!(process.next_line().await, Ok(None));
    assert_eq!(process.unfinished_line(), Some(b"b".to_vec()));
    assert_eq!(process.unfinished_line(), None);
    assert_eq!(process.next_line().await, Ok(None));
}

/// It still reads. Many questions, because each one could reach it or not by chance.
#[tokio::test]
async fn a_program_that_closed_its_output_is_told_nothing_more() {
    let directory = tempfile::tempdir().unwrap();
    let mut command = shell("echo last; exec >&-; while read -r line; do echo \"$line\"; done > heard");
    command.directory = Some(directory.path().to_owned());
    let mut process = InteractiveProcess::start(&command, 1024).unwrap();
    assert_eq!(process.next_line().await, Ok(Some(b"last".to_vec())));
    assert_eq!(process.next_line().await, Ok(None));
    for _ in 0..50 {
        process.send("anybody");
        assert_eq!(process.next_line().await, Ok(None));
    }
    process.stop(Duration::from_secs(10), Duration::ZERO).await;
    assert_eq!(std::fs::read_to_string(directory.path().join("heard")).unwrap(), "");
}

/// The end of its output and the refusal of the question are both there to be noticed. Which one is looked at first must
/// not be chance, so several programs are asked.
#[tokio::test]
async fn a_program_that_ended_is_not_said_to_refuse_a_question() {
    let options = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
    for _ in 0..8 {
        let mut process = InteractiveProcess::start(&shell("echo last"), 1024).unwrap();
        assert_eq!(process.next_line().await, Ok(Some(b"last".to_vec())));
        let pid = Pid::from_raw(process.pid().unwrap().try_into().unwrap()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(60);
        while matches!(waitid(WaitId::Pid(pid), options), Ok(None)) {
            assert!(Instant::now() < deadline, "the program did not end");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        // The end of the output is there now, and is known once the loop went round.
        tokio::time::sleep(Duration::from_millis(5)).await;
        process.send("anybody");
        assert_eq!(process.next_line().await, Ok(None));
    }
}

/// The question is longer than a pipe holds. A short one could still be written after the program closed its input: a
/// child that another test starts at that moment has a copy of every pipe until it runs its own program.
#[tokio::test]
async fn what_a_program_said_can_be_read_after_it_stopped_listening() {
    let mut process = InteractiveProcess::start(&shell("exec <&-; echo why; exec sleep 60"), 1024).unwrap();
    process.send(&"y".repeat(300_000));
    let both = [process.next_line().await, process.next_line().await];
    assert!(both.contains(&Err(ProcessError::Closed)), "{both:?}");
    assert!(both.contains(&Ok(Some(b"why".to_vec()))), "{both:?}");
}

/// Both pipes are full: the program does not read before all it wrote is read, and nothing is written meanwhile.
#[tokio::test]
async fn a_long_question_does_not_hold_the_answers() {
    let script = "head -c 300000 /dev/zero | tr '\\0' x; echo; read -r line; echo \"${#line}\"";
    let mut process = InteractiveProcess::start(&shell(script), 1024 * 1024).unwrap();
    process.send(&"y".repeat(300_000));
    assert_eq!(process.next_line().await.unwrap().unwrap().len(), 300_000);
    assert_eq!(process.next_line().await, Ok(Some(b"300000".to_vec())));
}

#[tokio::test]
async fn a_question_that_is_not_taken_ends_with_the_wait_for_its_answer() {
    let mut process = InteractiveProcess::start(&shell("sleep 60"), 1024).unwrap();
    process.send(&"y".repeat(300_000));
    let patience = Duration::from_millis(300);
    assert!(tokio::time::timeout(patience, process.next_line()).await.is_err());
    process.stop(Duration::ZERO, Duration::from_secs(5)).await;
}

#[tokio::test]
async fn a_line_that_was_received_with_another_one_needs_no_wait() {
    let mut process = have_said("printf 'a\\nb\\nc'", 1024).await;
    assert_eq!(process.received_line(), None);
    assert_eq!(process.next_line().await, Ok(Some(b"a".to_vec())));
    assert_eq!(process.received_line(), Some(b"b".to_vec()));
    assert_eq!(process.received_line(), None);
}

/// The limit is on what was received at once, not on what was read of it.
#[tokio::test]
async fn a_line_that_comes_with_too_much_is_not_read() {
    let mut process = have_said("printf 'fine\\n0123456789'", 10).await;
    assert_eq!(process.next_line().await, Err(ProcessError::OutputLimit));
}

/// What is asked for in between is not lost, and the program is told before anybody waits for it.
#[tokio::test]
async fn a_long_text_is_written_whole_on_request() {
    let script =
        "head -c 300000 /dev/zero | tr '\\0' x; echo; read -r line; echo \"${#line}\"; read -r line; echo $line";
    let mut process = InteractiveProcess::start(&shell(script), 1024 * 1024).unwrap();
    let end = process.send(&"y".repeat(300_000));
    assert!(process.sent() < end);
    process.flush().await;
    assert_eq!(process.sent(), end);
    assert_eq!(process.next_line().await.unwrap().unwrap().len(), 300_000);
    assert_eq!(process.next_line().await, Ok(Some(b"300000".to_vec())));
    assert_eq!(process.send("more"), end + 5);
    assert_eq!(process.next_line().await, Ok(Some(b"more".to_vec())));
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
async fn a_program_is_asked_to_end_before_it_is_killed() {
    let directory = tempfile::tempdir().unwrap();
    let mut command = shell("trap 'echo done > finished; exit 0' TERM; echo ready; while :; do sleep 0.05; done");
    command.directory = Some(directory.path().to_owned());
    let mut process = InteractiveProcess::start(&command, 1024).unwrap();
    assert_eq!(process.next_line().await, Ok(Some(b"ready".to_vec())));
    process.stop(Duration::ZERO, Duration::from_secs(10)).await;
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

/// The writer can fill every pipe while the shell waits for the question independently.
#[tokio::test]
async fn a_continuous_writer_still_receives_a_question() {
    let home = tempfile::tempdir().unwrap();
    let mut command = shell(
        r#"yes x &
        writer=$!
        read -r question
        kill "$writer"
        wait "$writer" 2>/dev/null
        echo "answer $question""#,
    );
    command.environment = Environment::default()
        .with("HOME", home.path())
        .with("PATH", std::env::var_os("PATH").unwrap());
    command.directory = Some(home.path().to_owned());
    let exchange = async {
        // How much comes before the writer is stopped is up to the machine.
        let mut process = InteractiveProcess::start(&command, usize::MAX).unwrap();
        assert_eq!(process.next_line().await.unwrap(), Some(b"x".to_vec()));
        process.send("hello");
        while let Some(line) = process.next_line().await.unwrap() {
            if line.ends_with(b"answer hello") {
                process.stop(Duration::ZERO, Duration::ZERO).await;
                return;
            }
        }
        panic!("no answer");
    };
    tokio::time::timeout(Duration::from_secs(60), exchange).await.unwrap();
}
