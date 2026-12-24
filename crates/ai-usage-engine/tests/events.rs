//! What an engine writes to the log of events, and what becomes of an engine that cannot write it.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

#[path = "../../ai-usage-store-writer/tests/older_stores/mod.rs"]
mod older_stores;
mod story;
mod support;

use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use older_stores::OlderStores;
use rustix::process::Signal;
use support::{Engine, Machine, answering};

fn machine() -> Machine {
    let stores = OlderStores::load();
    let machine = Machine::new(&answering());
    stores.build(
        stores.released_ones().last().unwrap(),
        &machine.path("store/usage.sqlite"),
    );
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
        let lines: Vec<&str> = said.lines().filter(|line| line.contains(" log")).collect();
        let [first, last] = lines.as_slice() else {
            unreachable!("{said}");
        };
        assert_eq!(*first, "usage-engine logFailure=append-failure dropped=0 failed=1");
        assert!(last.starts_with("usage-engine logLosses dropped=0 failed="), "{last}");
    }
}

/// Whenever it happens, and the next engine goes on in the same file.
#[tokio::test]
async fn an_engine_that_is_killed_leaves_whole_lines() {
    let machine = machine();
    let mut written = 0;
    for round in 0..8 {
        let engine = machine.start(&["serve", "--port", "0"]);
        tokio::time::sleep(Duration::from_millis(40 * round)).await;
        engine.signal(Signal::KILL);
        engine.ended().await;
        // It may have been killed before it wrote any.
        let events = story::events(&machine).len();
        assert!(events >= written);
        written = events;
        // Nobody else is there to hold it. A lock that is left behind would count for half a minute.
        drop(std::fs::remove_file(machine.path("logs/wide-events.lock")));
    }
    assert_ne!(written, 0);
}
