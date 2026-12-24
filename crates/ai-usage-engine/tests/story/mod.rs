//! The same things done with an engine of either language, and what it wrote of them to its log of events.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::pin::pin;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::source_control::Lifecycle;
use futures_util::future::{Either, select};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::support::{Engine, Machine};

/// For the store of the machine: two Skills that were offered long ago, which an engine forgets when it starts, and one
/// that was used then, which it keeps.
pub const OLD_SKILLS: &str =
    "WITH old (tier, name) AS (VALUES ('exposed', 'one'), ('exposed', 'two'), ('inferred', 'one')),
         day (at) AS (VALUES ('2020-01-01T00:00:00.000Z'))
    INSERT INTO skill_observations
      (harness_key, skill_name, tier, machine_id, session_id, observation_key, observed_at, first_observed_at,
       last_observed_at)
    SELECT 'codex', name, tier, 'machine', 'session', name, at, at, at FROM old, day;";

const CONFIGURATION: &str = "home/.config/ai-usage/config.json";
const CODEX: SourceId = SourceId::CodexUsageLimits;
const DESKTOP: SourceId = SourceId::ClaudeDesktopSessions;

fn enable(enabled: bool) -> Command {
    Command::SetSourceEnabled {
        enabled,
        source_id: CODEX,
    }
}

fn read(source_id: SourceId) -> Command {
    Command::RunSource { source_id }
}

async fn ask(machine: &Machine, command: Command) -> Result<(), ErrorCode> {
    let run = Execution::new(command, 5);
    let ended = machine.client().complete(&run, &CancellationToken::new()).await;
    ended.map(|_| ()).map_err(|error| error.code())
}

/// Puts a file in the place of the registry of Claude Desktop, so that every run of that source fails.
pub fn spoil_registry(machine: &Machine) {
    let registry = machine.path("home/.config/Claude/claude-code-sessions");
    std::fs::create_dir_all(registry.parent().unwrap()).unwrap();
    std::fs::write(registry, "").unwrap();
}

/// What happens to an engine that has just started on a machine whose Codex answers, with a registry that is spoilt. It is
/// stopped during a reading.
pub async fn tell(machine: &Machine, engine: Engine) {
    let failed = Err(ErrorCode::CommandFailed);
    machine.ran(CODEX).await;
    machine.ran(SourceId::ExecutorsCapabilities).await;
    machine.ran(DESKTOP).await;
    assert_eq!(ask(machine, read(DESKTOP)).await, failed);
    assert_eq!(ask(machine, enable(false)).await, Ok(()));
    assert_eq!(ask(machine, Command::Publish).await, Ok(()));
    assert_eq!(ask(machine, read(CODEX)).await, failed);
    assert_eq!(ask(machine, enable(true)).await, Ok(()));
    assert_eq!(ask(machine, read(SourceId::ClaudeUsageLimits)).await, failed);
    machine.behaves("exit 3");
    assert_eq!(ask(machine, read(CODEX)).await, Ok(()));

    std::fs::write(machine.path(CONFIGURATION), "{").unwrap();
    assert_eq!(ask(machine, enable(false)).await, failed);
    assert_eq!(ask(machine, Command::Publish).await, failed);
    std::fs::write(machine.path(CONFIGURATION), "{}").unwrap();
    assert_eq!(ask(machine, enable(false)).await, Ok(()));
    assert_eq!(ask(machine, enable(true)).await, Ok(()));

    machine.behaves("trap '' TERM; arrive; stay");
    let stopping = async {
        let is_reading = async || {
            let sources = machine.status().await.source_control.sources;
            sources
                .iter()
                .any(|entry| entry.id == CODEX && entry.lifecycle == Lifecycle::Running)
        };
        while !is_reading().await {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        engine.stop().await.0
    };
    // Whether whoever asked is still told is not the same in every engine.
    let asking = ask(machine, read(CODEX));
    let code = match select(pin!(asking), pin!(stopping)).await {
        Either::Left((asked, stopping)) => {
            assert!(asked.is_err());
            stopping.await
        }
        Either::Right((code, _)) => code,
    };
    assert_eq!(code, Some(0));
}

/// Every event in the log of the machine, in the order in which they were written.
pub fn events(machine: &Machine) -> Vec<Value> {
    lines(machine)
        .iter()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

/// The same as they are in the files.
pub fn lines(machine: &Machine) -> Vec<String> {
    let names = machine.names_in("logs").into_iter();
    let files = names.filter(|name| {
        std::path::Path::new(name)
            .extension()
            .is_some_and(|kind| kind == "ndjson")
    });
    let texts = files.map(|name| std::fs::read_to_string(machine.path("logs").join(name)).unwrap());
    texts
        .flat_map(|text| {
            assert!(text.ends_with('\n'), "{text}");
            text.lines().map(str::to_owned).collect::<Vec<_>>()
        })
        .collect()
}

/// Notes that are never the same twice.
const OF_THE_MOMENT: [&str; 4] = ["commandId", "publishedAt", "queueDelayMs", "revision"];

/// An event in one line: what it is of, how it ended, what it notes, why it failed, and its parts.
pub fn summary(event: &Value) -> String {
    let part = |part: &Value| {
        let mut notes = part["annotations"].as_object().cloned().unwrap_or_default();
        for name in OF_THE_MOMENT {
            if let Some(note) = notes.get_mut(name) {
                assert!(
                    note.is_u64() || note.as_str().is_some_and(|text| !text.is_empty()),
                    "{event}"
                );
                *note = Value::Null;
            }
        }
        let words = [&part["boundary"], &part["name"], &part["outcome"]];
        let words: Vec<&str> = words.into_iter().filter_map(Value::as_str).collect();
        format!("{} {}", words.join(" "), Value::Object(notes))
    };
    let mut line = part(event);
    if !event["error"].is_null() {
        line = format!("{line} because {}", event["error"]);
    }
    let mut parts: Vec<&Value> = event["services"].as_array().unwrap().iter().collect();
    while let Some(next) = parts.pop() {
        line = format!("{line} > {}", part(next));
        parts.extend(next["children"].as_array().into_iter().flatten());
    }
    line
}
