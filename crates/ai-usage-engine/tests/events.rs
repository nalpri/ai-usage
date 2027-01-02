//! What an engine writes to the log of events, and what becomes of an engine that cannot write it.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

#[path = "../../ai-usage-store-writer/tests/older_stores/mod.rs"]
mod older_stores;
mod story;
mod support;

use std::collections::BTreeSet;
use std::io::{ErrorKind, Write as _};
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::Command;
use ai_usage_control::execution::Execution;
use ai_usage_platform::clock::Clock;
use older_stores::OlderStores;
use rustix::process::Signal;
use support::{Engine, LONGEST, Machine, answering};
use tokio_util::sync::CancellationToken;

fn machine() -> Machine {
    let stores = OlderStores::load();
    let machine = Machine::new(&answering());
    let store = machine.path("store/usage.sqlite");
    stores.build(stores.released_ones().last().unwrap(), &store);
    let store = rusqlite::Connection::open(store).unwrap();
    store.execute_batch(story::OLD_SKILLS).unwrap();
    story::spoil_registry(&machine);
    machine
}

/// The lines up to each command, the first ones of a list in any order. A publication and a run that a command asks for
/// go on together.
fn by_command<'a>(lines: impl IntoIterator<Item = &'a str>) -> Vec<Vec<&'a str>> {
    let lines: Vec<&str> = lines.into_iter().collect();
    let parts = lines.split_inclusive(|line| line.starts_with("engine.command"));
    parts
        .map(|part| {
            let mut part = part.to_vec();
            part.sort_unstable();
            part
        })
        .collect()
}

/// `tests/live.rs` compares the same with what the TypeScript engine tells.
#[tokio::test]
async fn an_engine_tells_what_it_does() {
    let machine = machine();
    let engine = machine.serve().await;
    story::tell(&machine, engine).await;
    let told: Vec<String> = story::events(&machine).iter().map(story::summary).collect();
    let found = by_command(told.iter().map(String::as_str));
    let expected = by_command(include_str!("story/events.txt").lines());
    for (found, expected) in found.iter().zip(&expected) {
        assert_eq!(found, expected);
    }
    assert_eq!(found.len(), expected.len());
}

#[tokio::test]
async fn the_log_says_nothing_of_whoever_uses_the_machine() {
    let machine = machine();
    let engine = machine.serve().await;
    story::tell(&machine, engine).await;
    let logged: String = machine
        .names_in("logs")
        .iter()
        .map(|name| std::fs::read_to_string(machine.path("logs").join(name)).unwrap())
        .collect();
    let root = machine.path("");
    let personal = [
        root.to_str().unwrap().trim_end_matches('/'),
        "10000000-0000-4000-8000-000000000001",
        "Machine one",
        "account-one",
        "person@example.test",
    ];
    for text in personal {
        assert!(!logged.contains(text), "{text}");
    }
}

/// An engine that writes its events there.
async fn serve(machine: &Machine, log: &PathBuf) -> Engine {
    let mut engine = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
    engine.args(["serve", "--port", "0"]).env("AI_USAGE_LOG_DIR", log);
    engine.stdout(Stdio::null());
    machine.ready(machine.start_program(engine)).await
}

#[tokio::test]
async fn an_engine_that_cannot_write_its_log_does_everything_else() {
    let machine = machine();
    let sealed = machine.path("sealed");
    std::fs::create_dir(&sealed).unwrap();
    std::fs::set_permissions(&sealed, std::fs::Permissions::from_mode(0o500)).unwrap();
    std::fs::write(machine.path("file"), "").unwrap();
    for place in [sealed.join("logs"), machine.path("file")] {
        let engine = serve(&machine, &place).await;
        assert!(machine.ran(SourceId::CodexUsageLimits).await.last_success_at.is_some());
        assert!(machine.status().await.source_control.publication.revision.is_some());
        let (code, said) = engine.stop().await;
        assert_eq!(code, Some(0));
        let lines: Vec<&str> = said.lines().filter(|line| line.starts_with("[wide-event")).collect();
        let [first, last] = lines.as_slice() else {
            unreachable!("{said}");
        };
        assert_eq!(
            *first,
            "[wide-event:file] append-failure Wide-event file append failed. dropped=0 failed=1"
        );
        let summary = "[wide-event] delivery summary file(dropped=0,failed=";
        assert!(last.starts_with(summary), "{last}");
        assert!(last.ends_with(",circuit=closed) console(dropped=0,failed=0)"), "{last}");
    }
}

/// One that waited in vain says what became of the engine and what it left.
async fn until(machine: &Machine, engine: &mut Engine, is_so: impl Fn() -> bool) {
    let deadline = Instant::now() + LONGEST;
    loop {
        // What an engine did last can be seen once it has ended.
        let is_over = engine.has_ended() || Instant::now() >= deadline;
        if is_so() {
            return;
        }
        if is_over {
            let left = ["logs", "state", "store"].map(|directory| {
                let names = machine.names_in(directory).into_iter();
                let sizes = names.map(|name| {
                    let file = std::fs::symlink_metadata(machine.path(directory).join(&name));
                    (name, file.map(|file| file.len()).ok())
                });
                (directory, sizes.collect::<Vec<_>>())
            });
            let (has_ended, said) = (engine.has_ended(), engine.errors());
            unreachable!("has ended: {has_ended}, left: {left:?}, said: {said}");
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Tells the engine to stop, and waits until nothing is left to it but its last words.
async fn stop_all_but_the_words(machine: &Machine, engine: &mut Engine) {
    // It gives its lease back when all else is done.
    let lease = machine.path("store/usage.sqlite.engine.lock");
    assert!(lease.exists());
    engine.signal(Signal::TERM);
    until(machine, engine, || !lease.exists()).await;
}

/// Another program holds the log for longer than an engine for one command takes.
#[tokio::test]
async fn an_engine_waits_for_its_last_events() {
    let machine = machine();
    std::fs::create_dir(machine.path("logs")).unwrap();
    let lock = machine.path("logs/wide-events.lock");
    std::fs::write(&lock, format!("{}\n0\n", std::process::id())).unwrap();
    let publish = r#"{"command":{"command":"publish"},"commandId":"one","protocolVersion":5}"#;
    let answer = machine.path("answer");
    let mut engine = machine.start_with(&["once", publish], std::fs::File::create(&answer).unwrap());
    // It has done everything else once its answer is there.
    until(&machine, &mut engine, || {
        std::fs::read(&answer).unwrap().ends_with(b"\n")
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!engine.has_ended());
    std::fs::remove_file(&lock).unwrap();
    assert_eq!(engine.ended().await.0, Some(0));
    let events = story::events(&machine);
    assert_eq!(events.last().unwrap()["boundary"], "engine.command");
}

/// The log is stuck, and whoever stops the engine will not wait for it.
#[tokio::test]
async fn a_second_signal_ends_an_engine_that_waits_for_its_log() {
    let machine = machine();
    let mut engine = machine.serve().await;
    machine.ran(SourceId::CodexUsageLimits).await;
    // The engine may still be writing, or not have begun to. It removes its lock when it finishes.
    let lock = machine.path("logs/wide-events.lock");
    until(&machine, &mut engine, || {
        let mut file = match std::fs::File::create_new(&lock) {
            Ok(file) => file,
            Err(error) if matches!(error.kind(), ErrorKind::AlreadyExists | ErrorKind::NotFound) => return false,
            Err(error) => panic!("cannot take the log lock: {error}"),
        };
        writeln!(file, "{}\n0", std::process::id()).unwrap();
        true
    })
    .await;
    let publish = machine.client();
    let publish = publish
        .complete(&Execution::new(Command::Publish, 5), &CancellationToken::new())
        .await;
    assert!(publish.is_ok());
    stop_all_but_the_words(&machine, &mut engine).await;
    let since = Instant::now();
    tokio::time::sleep(Duration::from_millis(100)).await;
    engine.signal(Signal::TERM);
    assert_eq!(engine.ended().await.0, Some(143));
    assert!(since.elapsed() < Duration::from_secs(1), "{:?}", since.elapsed());
}

#[tokio::test]
async fn a_second_signal_ends_an_engine_whose_standard_error_nobody_reads() {
    let machine = machine();
    let (reader, mut writer) = std::io::pipe().unwrap();
    let mut engine = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
    engine.args(["serve", "--port", "0"]).stdout(Stdio::null());
    let engine = machine.start_program_with(engine, writer.try_clone().unwrap());
    let full = std::thread::spawn(move || drop(writer.write_all(&vec![b'.'; 1 << 24])));
    let mut engine = machine.ready(engine).await;
    machine.ran(SourceId::CodexUsageLimits).await;
    stop_all_but_the_words(&machine, &mut engine).await;
    let since = Instant::now();
    tokio::time::sleep(Duration::from_millis(100)).await;
    engine.signal(Signal::TERM);
    assert_eq!(engine.ended().await.0, Some(143));
    assert!(since.elapsed() < Duration::from_millis(900), "{:?}", since.elapsed());
    drop(reader);
    full.join().unwrap();
}

/// The largest file that a process may have is often set by whoever starts it. A write past it raises a signal that ends
/// a process which does not expect it.
#[tokio::test]
async fn a_file_of_the_log_that_may_not_grow_ends_nothing() {
    let machine = machine();
    std::fs::create_dir(machine.path("logs")).unwrap();
    let day = Clock::from_environment()
        .unwrap()
        .now()
        .strftime("%Y-%m-%d")
        .to_string();
    let file = machine.path("logs").join(format!("wide-events-{day}.ndjson"));
    // Shorter than an event.
    let size = 8192 * 512 - 100;
    let mut whole = vec![b' '; size - 1];
    whole.push(b'\n');
    std::fs::write(&file, &whole).unwrap();
    let mut engine = machine.program("/bin/sh");
    let publish = r#"{"command":{"command":"publish"},"commandId":"one","protocolVersion":5}"#;
    engine.args([
        "-c",
        "ulimit -f 8192; exec \"$0\" once \"$1\"",
        env!("CARGO_BIN_EXE_ai-usage-engine"),
        publish,
    ]);
    let output = tokio::task::spawn_blocking(move || engine.output())
        .await
        .unwrap()
        .unwrap();
    let said = String::from_utf8(output.stderr).unwrap();
    assert_eq!(output.status.code(), Some(0), "{said}");
    assert!(said.contains("[wide-event:file] append-failure "), "{said}");
    // What was written of a line is taken back.
    assert_eq!(std::fs::metadata(&file).unwrap().len(), size as u64);
    assert_eq!(machine.names_in("logs"), [file.file_name().unwrap().to_str().unwrap()]);
}

#[tokio::test]
async fn a_report_that_cannot_be_stored_says_what_failed() {
    let machine = machine();
    let store = rusqlite::Connection::open(machine.path("store/usage.sqlite")).unwrap();
    let refusal = "CREATE TRIGGER refusal BEFORE INSERT ON served_report_rows
                   BEGIN SELECT RAISE(ABORT, 'no report'); END";
    store.execute_batch(refusal).unwrap();
    let publish = r#"{"command":{"command":"publish"},"commandId":"one","protocolVersion":5}"#;
    let output = machine.run(&["once", publish]).await;
    let events = story::events(&machine);
    let failed = events.iter().find(|event| event["boundary"] == "publication").unwrap();
    let expected = r#"{"tag":"UsageStoreError","code":"storage-failure","operation":"publishServedReportRevision"}"#;
    assert_eq!(failed["error"].to_string(), expected);
    // The event has no place for what SQLite answered. Its text, which may hold what is stored, is nowhere.
    let said = String::from_utf8(output.stderr).unwrap();
    let why = "usage-engine store=write-failed reason=storage-failure operation=publishServedReportRevision \
               sqlite=SQLITE_CONSTRAINT";
    assert!(said.lines().any(|line| line == why), "{said}");
    assert!(!said.contains("no report"), "{said}");
    assert!(events.iter().all(|event| !event.to_string().contains("no report")));
}

/// The lines on standard error that are copies.
fn copies(machine: &Machine) -> Vec<String> {
    let said = std::fs::read_to_string(machine.path("errors")).unwrap();
    let own = support::own_words(&said);
    let mut own = own.lines().peekable();
    said.lines()
        .filter(|line| own.next_if_eq(line).is_none())
        .map(str::to_owned)
        .collect()
}

#[tokio::test]
async fn standard_error_gets_the_lines_of_the_log() {
    for (level, has_successes) in [(None, true), (Some("debug"), true), (Some("warn"), false)] {
        let machine = machine();
        let mut engine = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
        engine.args(["serve", "--port", "0"]).stdout(Stdio::null());
        engine.envs(level.map(|level| ("LOG_LEVEL", level)));
        let engine = machine.ready(machine.start_program(engine)).await;
        story::tell(&machine, engine).await;
        // Two that end at the same time may change places.
        let expected: BTreeSet<String> = story::events(&machine)
            .iter()
            .zip(story::lines(&machine))
            .filter(|(event, _)| has_successes || event["outcome"] != "success")
            .map(|(_, line)| line)
            .collect();
        assert!(!expected.is_empty());
        let copies = copies(&machine);
        assert_eq!(copies.len(), expected.len());
        assert_eq!(BTreeSet::from_iter(copies), expected, "{level:?}");
    }
}

#[tokio::test]
async fn a_collection_of_histories_is_told_with_its_failure() {
    const SESSIONS: SourceId = SourceId::CodexSessions;
    let machine = Machine::new(&answering());
    let sessions = machine.path("home/.codex/sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let engine = machine.serve().await;
    machine.ran(SESSIONS).await;
    std::fs::remove_dir(&sessions).unwrap();
    std::fs::write(&sessions, "").unwrap();
    let again = Execution::new(Command::RunSource { source_id: SESSIONS }, 5);
    let ended = machine.client().complete(&again, &CancellationToken::new()).await;
    assert!(ended.is_err());
    engine.stop().await;
    let events = story::events(&machine).into_iter();
    let told = events.filter(|event| event["annotations"]["sourceId"] == "codex.sessions");
    let told: Vec<_> = told
        .map(|event| {
            let notes = &event["annotations"];
            (
                event["outcome"].to_string(),
                notes["domainOutcome"].to_string(),
                notes["changed"].to_string(),
            )
        })
        .collect();
    let of = |outcome: &str, domain: &str, has_changed: bool| {
        (format!("{outcome:?}"), format!("{domain:?}"), has_changed.to_string())
    };
    // The first one stores that no Skill was missed, which nobody knew before.
    assert_eq!(told, [of("success", "success", true), of("failure", "failed", false)]);
}

#[tokio::test]
async fn nobody_has_to_read_standard_error() {
    let machine = machine();
    for (runs, is_closed) in [(1, true), (2, false)] {
        let (reader, mut writer) = std::io::pipe().unwrap();
        let mut engine = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
        engine.args(["serve", "--port", "0"]).stdout(Stdio::null());
        let engine = machine.start_program_with(engine, writer.try_clone().unwrap());
        let reader = (!is_closed).then_some(reader);
        // Whatever is read, there is no room for a line.
        let full = std::thread::spawn(move || drop(writer.write_all(&vec![b'.'; 1 << 24])));
        let engine = machine.ready(engine).await;
        assert!(machine.ran(SourceId::CodexUsageLimits).await.last_success_at.is_some());
        let (code, _) = engine.stop().await;
        assert_eq!(code, Some(0));
        let events = story::events(&machine).into_iter();
        let of_codex = events.filter(|event| event["annotations"]["sourceId"] == "codex.usage-limits");
        assert_eq!(of_codex.count(), runs, "the log has them all the same");
        drop(reader);
        full.join().unwrap();
    }
}

/// A provider that does not answer is less of a failure when there is an earlier reading to show.
#[tokio::test]
async fn a_stored_reading_that_nobody_can_read_counts_for_nothing() {
    for (is_damaged, observations, outcome) in [(false, 1, "degraded"), (true, 0, "failure")] {
        let machine = Machine::new(&answering());
        let read = Command::RunSource {
            source_id: SourceId::CodexUsageLimits,
        };
        let read = serde_json::to_value(read).unwrap();
        let ask = serde_json::json!({"command": read, "commandId": "one", "protocolVersion": 5}).to_string();
        assert_eq!(machine.run(&["once", &ask]).await.status.code(), Some(0));
        if is_damaged {
            let store = rusqlite::Connection::open(machine.path("store/usage.sqlite")).unwrap();
            let damage = "UPDATE provider_quota_observations SET reset_credits_json = '{'";
            assert_eq!(store.execute(damage, []).unwrap(), 1);
        }
        machine.behaves("exit 3");
        machine.run(&["once", &ask]).await;
        let events = story::events(&machine);
        let run = events.iter().rfind(|event| event["boundary"] == "source.run").unwrap();
        assert_eq!(run["annotations"]["inputCount"], observations);
        assert_eq!(run["annotations"]["outputCount"], observations);
        assert_eq!(run["services"][0]["children"][0]["outcome"], outcome);
    }
}

/// Whenever it happens, and the next engine goes on in the same file.
#[tokio::test]
async fn an_engine_that_is_killed_leaves_whole_lines() {
    let machine = machine();
    let bytes = || {
        let names = machine.names_in("logs").into_iter();
        let files = names.filter(|name| name.ends_with(".ndjson"));
        let sizes = files.map(|name| std::fs::metadata(machine.path("logs").join(name)).unwrap().len());
        sizes.sum::<u64>()
    };
    let mut written = 0;
    for round in 0..8 {
        // Before it writes anything, or as soon as so many bytes are there. They are counted from before its start: it
        // may have written everything already when this test goes on, and then nothing more comes for a long time.
        let enough = bytes() + 200 * round;
        let mut engine = machine.start(&["serve", "--port", "0"]);
        until(&machine, &mut engine, || bytes() >= enough).await;
        engine.signal(Signal::KILL);
        engine.ended().await;
        let events = story::events(&machine).len();
        assert!(events >= written + usize::from(round > 0));
        written = events;
        // Nobody else is there to hold it. A lock that is left behind would count for half a minute.
        drop(std::fs::remove_file(machine.path("logs/wide-events.lock")));
    }
}
