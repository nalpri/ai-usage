//! The engine as a program: what it answers, what it stores and what it leaves behind.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "an answer nobody expects fails its test"
)]

mod support;

use std::fs::{File, Permissions};
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::event::Payload;
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::CommandId;
use ai_usage_control::output::Output;
use ai_usage_control::source_control::{Availability, LastOutcome, Lifecycle, Policy, PublicationOutcome, SourceEntry};
use ai_usage_store::StoreSnapshot;
use rustix::process::Signal;
use serde_json::{Value, json};
use support::{ACCOUNT, LONGEST, Machine, answering};
use tokio_util::sync::CancellationToken;

const CODEX: SourceId = SourceId::CodexUsageLimits;
const FAILED: &str = "Usage engine failed to start or complete its command.\nusage-engine startupFailureKind=";
/// A client that asks for nothing, ignores polite requests, and so does what it started.
const STUBBORN: &str = "trap '' TERM; leave_behind; arrive; stay";

#[tokio::test]
async fn a_quota_and_the_clients_are_read_and_stored_and_lead_to_no_report() {
    let machine = Machine::new(&answering());
    let engine = machine.serve().await;
    let entry = machine.ran(SourceId::ExecutorsCapabilities).await;
    assert_eq!(entry.last_outcome, LastOutcome::Success, "{entry:?}");
    assert_eq!((entry.input_count, entry.output_count), (Some(2), Some(2)));
    let entry = machine.ran(CODEX).await;
    assert_eq!(entry.last_outcome, LastOutcome::Success, "{entry:?}");
    assert_eq!((entry.input_count, entry.output_count), (Some(1), Some(1)));

    let status = machine.status().await;
    let publication = &status.source_control.publication;
    // The report of the start is still the one that is served.
    assert_eq!((publication.revision.is_some(), publication.dirty), (true, false));
    assert_eq!(publication.last_outcome, PublicationOutcome::NotRun);
    assert_eq!((publication.requested_generation, publication.dirty_generation), (0, 0));
    assert_eq!(status.store_schema_version, Some(5));
    for entry in &status.source_control.sources {
        let expected = if [CODEX, SourceId::ExecutorsCapabilities].contains(&entry.id) {
            Availability::Detected
        } else {
            Availability::NotDetected
        };
        assert_eq!(entry.availability, expected, "{}", entry.id);
    }

    assert_eq!(engine.stop().await, (Some(0), String::new()));
    machine.has_no_client_left().await;
    let left: Vec<_> = std::fs::read_dir(machine.path("store"))
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .collect();
    assert_eq!(left, ["usage.sqlite"]);
    assert!(!machine.path("state/rendezvous.json").exists());
}

/// The clients of the providers are started in the last one, which is made again private when it is not.
#[tokio::test]
async fn the_directories_of_an_engine_are_closed_to_others() {
    let machine = Machine::new(&answering());
    let helpers = machine.path("state/quota-helpers");
    let mode = |path: &Path| path.metadata().unwrap().permissions().mode() & 0o777;
    assert_eq!(machine.serve().await.stop().await.0, Some(0));
    for directory in ["state", "state/inbox", "state/quota-helpers"] {
        assert_eq!(mode(&machine.path(directory)), 0o700, "{directory}");
    }
    std::fs::set_permissions(&helpers, Permissions::from_mode(0o755)).unwrap();
    assert_eq!(machine.serve().await.stop().await.0, Some(0));
    assert_eq!(mode(&helpers), 0o700);
}

#[tokio::test]
async fn a_command_asks_a_provider_and_its_end_is_told() {
    let machine = Machine::new(&answering());
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    let client = machine.client();
    let mut changes = client.changes();
    // The stream is there before the first command, so that it tells every end.
    let opened = changes.next().await;
    assert!(opened.is_ok_and(|event| matches!(event.payload, Payload::Status(_))));

    let asked = machine.conversations();
    let savings = SourceId::RtkSavings;
    let report = Command::CollectFreshReport {
        harness: None,
        include_cursor: true,
    };
    // How many sources the answer tells, with the report that is served.
    for (command, expected) in [
        (Command::RunSource { source_id: CODEX }, Ok(None)),
        // There is nothing to collect.
        (Command::RunSource { source_id: savings }, Err(ErrorCode::CommandFailed)),
        (Command::Publish, Ok(Some(0))),
        // Four harnesses and the savings.
        (report, Ok(Some(5))),
        (Command::DetectAll, Ok(None)),
        (Command::CollectFreshQuota, Ok(Some(3))),
    ] {
        let client = &client;
        let told = async |output: Output| {
            let served = client.status().await.unwrap().current_publication();
            if let Output::Publication { publication } = output {
                assert_eq!(Some(publication), served);
                return Some(0);
            }
            if let Output::Collection { publication, sources } = output {
                assert_eq!(Some(publication), served);
                return Some(sources.len());
            }
            assert_eq!(output, Output::None);
            None
        };
        let run = Execution::new(command.clone(), 5);
        let ended = client.complete(&run, &CancellationToken::new()).await;
        let ended = match ended {
            Ok(completed) => Ok(told(completed.output).await),
            Err(error) => Err(error.code()),
        };
        assert_eq!(ended, expected, "{command:?}");
        let completion = loop {
            let event = changes.next().await;
            let Ok(event) = event else { panic!("{event:?}") };
            if let Payload::CommandCompleted(completion) = event.payload {
                break completion;
            }
        };
        assert_eq!(completion.command, command.name());
        let outcome = match completion.outcome {
            Ok(output) => Ok(told(output).await),
            Err(error) => Err(error.code),
        };
        assert_eq!(outcome, expected, "{command:?}");
    }
    assert_eq!(machine.conversations(), asked + 3);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

#[tokio::test]
async fn a_source_stays_disabled_until_somebody_enables_it() {
    let machine = Machine::new(&answering());
    let config = machine.path("home/.config/ai-usage/config.json");
    let kept = || -> Value { serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap() };
    let set = async |enabled| {
        let command = Command::SetSourceEnabled {
            enabled,
            source_id: CODEX,
        };
        let run = Execution::new(command, 5);
        let ended = machine.client().complete(&run, &CancellationToken::new()).await;
        ended.map(|completed| completed.output).map_err(|error| error.code())
    };
    let shown = async || {
        let status = machine.status().await;
        let of_codex = |entry: &SourceEntry| entry.id == CODEX;
        status.source_control.sources.into_iter().find(of_codex).unwrap()
    };
    std::fs::write(
        &config,
        r#"{"later": [1], "sourcePolicies": {"rtk.savings": {"enabled": false}}}"#,
    )
    .unwrap();
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    assert_eq!(set(false).await, Ok(Output::None));
    let disabled = json!({"codex.usage-limits": {"enabled": false}, "rtk.savings": {"enabled": false}});
    assert_eq!(kept(), json!({"later": [1], "sourcePolicies": disabled}));
    let entry = shown().await;
    assert_eq!((entry.policy, entry.next_due_at), (Policy::Disabled, None));
    assert_eq!(engine.stop().await, (Some(0), String::new()));

    let asked = machine.conversations();
    let engine = machine.serve().await;
    assert_eq!(shown().await.policy, Policy::Disabled);
    assert_eq!(machine.conversations(), asked);
    // It runs at once, and whoever enabled it waits for that.
    assert_eq!(set(true).await, Ok(Output::None));
    assert_eq!(machine.conversations(), asked + 1);
    assert_eq!(kept()["sourcePolicies"], json!({"rtk.savings": {"enabled": false}}));

    // What cannot be read is not written over, and the source stays as it is.
    std::fs::write(&config, "{").unwrap();
    assert_eq!(set(false).await, Err(ErrorCode::CommandFailed));
    assert_eq!(shown().await.policy, Policy::Enabled);
    assert_eq!(std::fs::read(&config).unwrap(), b"{");
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

#[tokio::test]
async fn a_provider_that_gives_no_answer_is_a_warning() {
    let machine = Machine::new("exit 3");
    let engine = machine.serve().await;
    let entry = machine.ran(CODEX).await;
    assert_eq!(
        (entry.last_outcome, entry.lifecycle),
        (LastOutcome::Warning, Lifecycle::Scheduled)
    );
    assert_eq!((entry.input_count, entry.warnings.len()), (Some(0), 1));

    // The next answer takes the warning away.
    machine.behaves(&answering());
    let run = Execution::new(Command::RunSource { source_id: CODEX }, 5);
    let ran = machine.client().complete(&run, &CancellationToken::new()).await;
    assert!(ran.is_ok(), "{ran:?}");
    let entry = machine.ran(CODEX).await;
    assert_eq!((entry.last_outcome, entry.input_count), (LastOutcome::Success, Some(1)));
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0));
    // The status told it, and no run failed.
    assert_eq!(said, "");
}

#[tokio::test]
async fn an_engine_that_stops_takes_its_clients_with_it() {
    let machine = Machine::new(STUBBORN);
    let engine = machine.serve().await;
    machine.has("home/arrived").await;
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    machine.has_no_client_left().await;
}

/// Whichever question the client does not answer, when it is asked for itself and not for a quota.
#[tokio::test]
async fn an_engine_that_stops_does_not_wait_for_what_a_client_says_of_itself() {
    for question in ["--version", "login status"] {
        let machine = Machine::new("");
        machine.behaves_always(&format!(
            "case \"$*\" in
            '{question}') trap '' TERM; leave_behind; arrive; stay ;;
            --version) say 1.2 ;;
            esac"
        ));
        let engine = machine.serve().await;
        machine.has("home/arrived").await;
        let asked_at = Instant::now();
        assert_eq!(engine.stop().await, (Some(0), String::new()), "{question}");
        assert!(asked_at.elapsed() < Duration::from_secs(4), "{question}");
        machine.has_no_client_left().await;
        let store = rusqlite::Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let count = "SELECT count(*) FROM executor_observations";
        assert_eq!(store.query_row(count, [], |row| row.get::<_, u32>(0)).unwrap(), 0);
    }
}

#[tokio::test]
async fn the_second_signal_does_not_wait() {
    let machine = Machine::new(STUBBORN);
    let engine = machine.serve().await;
    machine.has("home/arrived").await;
    engine.signal(Signal::TERM);
    // Then the stop has begun, and it waits for the client.
    machine.has_no("state/rendezvous.json").await;
    engine.signal(Signal::INT);
    let expected = "Usage engine forced shutdown before cleanup was confirmed.\n";
    assert_eq!(engine.ended().await, (Some(130), expected.to_owned()));

    // Its lock stays, and the next engine recovers it.
    let locks = std::fs::read_dir(machine.path("store")).into_iter().flatten().flatten();
    let locks = locks.filter(|entry| entry.file_name().to_string_lossy().contains("lock"));
    assert_eq!(locks.count(), 1);
    machine.behaves(&answering());
    let next = machine.serve().await;
    assert_eq!(machine.ran(CODEX).await.last_outcome, LastOutcome::Success);
    assert_eq!(next.stop().await.0, Some(0));
}

/// The engine still waits for a command then, and has told no client to end. One that leads a group of its own hears nothing
/// of an engine that is gone but the end of its streams, which this one ignores.
#[tokio::test]
async fn the_second_signal_leaves_no_client_behind() {
    // An engine that goes without looking after them leaves one most of the time, but not each time.
    for _ in 0..8 {
        let machine = Machine::new(STUBBORN);
        let engine = machine.serve().await;
        machine.has("home/arrived").await;
        let enabling = Command::SetSourceEnabled {
            enabled: true,
            source_id: CODEX,
        };
        let admitted = machine.client().execute(&enabling, &CommandId::random()).await;
        assert!(admitted.is_ok_and(|result| result.admission.is_ok()));
        // It has changed the configuration, and waits for the source.
        machine.has("home/.config/ai-usage/config.json").await;
        engine.signal(Signal::TERM);
        machine.has_no("state/rendezvous.json").await;
        let insisted = Instant::now();
        engine.signal(Signal::INT);
        assert_eq!(engine.ended().await.0, Some(130));
        assert!(insisted.elapsed() < Duration::from_secs(3), "{:?}", insisted.elapsed());
        machine.has_no_client_left().await;
    }
}

/// Nobody insists by closing a terminal. Whoever sends two signals afterwards does.
#[tokio::test]
async fn an_engine_whose_terminal_was_closed_can_still_be_ended_at_once() {
    let machine = Machine::new(STUBBORN);
    let engine = machine.serve().await;
    machine.has("home/arrived").await;
    engine.signal(Signal::HUP);
    machine.has_no("state/rendezvous.json").await;
    engine.signal(Signal::TERM);
    engine.signal(Signal::INT);
    // Which of them it hears of last is not said.
    let (code, said) = engine.ended().await;
    let expected = "Usage engine forced shutdown before cleanup was confirmed.\n";
    assert!(matches!(code, Some(130 | 143)) && said == expected, "{code:?}: {said}");
}

#[tokio::test]
async fn an_engine_that_was_killed_is_replaced() {
    let machine = Machine::new(&answering());
    let killed = machine.serve().await;
    let before = machine.status().await;
    let id = killed.id();
    killed.signal(Signal::KILL);
    killed.ended().await;
    assert!(machine.path("state/rendezvous.json").exists());
    // It may have been writing an event, and then it leaves the lock of the log. That one counts for half a minute, during
    // which another engine says that it writes none. This one comes later.
    let lock = machine.path("logs/wide-events.lock");
    std::fs::write(&lock, format!("{id}\n0\n")).unwrap();
    let left = File::options().write(true).open(&lock).unwrap();
    left.set_modified(SystemTime::UNIX_EPOCH).unwrap();
    let next = machine.serve().await;
    assert_ne!(machine.status().await.instance_id(), before.instance_id());
    assert_eq!(next.stop().await, (Some(0), String::new()));
    assert!(!lock.exists());
}

/// The store has to be its own alone when it takes the write-ahead log away at its end.
#[tokio::test]
async fn an_engine_whose_store_is_open_elsewhere_ends_with_an_error_and_is_replaced() {
    let machine = Machine::new(&answering());
    let engine = machine.serve().await;
    let before = machine.status().await;
    // It read once, and does nothing any more.
    let store = rusqlite::Connection::open_with_flags(
        machine.path("store/usage.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let count = "SELECT count(*) FROM usage_rows";
    assert_eq!(store.query_row(count, [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    let unfinished = format!(
        "usage-engine store=close-failed reason=storage-failure operation=quiesceUsageStoreForShutdown \
         sqlite=SQLITE_BUSY\nusage-engine cleanupFailure=runtime\n{FAILED}startup-failure\n"
    );
    assert_eq!(engine.stop().await, (Some(1), unfinished));
    drop(store);
    let next = machine.serve().await;
    assert_ne!(machine.status().await.instance_id(), before.instance_id());
    assert_eq!(next.stop().await, (Some(0), String::new()));
}

#[tokio::test]
async fn there_is_one_engine_for_a_store() {
    let machine = Machine::new(&answering());
    let first = machine.serve().await;
    let instance = machine.status().await.instance_id().clone();
    let second = machine.start(&["serve", "--port", "0"]).ended().await;
    let contended = format!("{FAILED}writer-lock-contended startupPhase=writer-lease\n");
    assert_eq!(second, (Some(1), contended));
    assert_eq!(*machine.status().await.instance_id(), instance);
    assert_eq!(first.stop().await.0, Some(0));
}

#[tokio::test]
async fn a_machine_gets_its_identity_and_the_store_knows_it() {
    let machine = Machine::new(&answering());
    let identity = machine.path("home/.config/ai-usage/machine.json");
    assert!(std::fs::remove_file(&identity).is_ok());
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    assert_eq!(engine.stop().await, (Some(0), String::new()));

    let written: Value = serde_json::from_slice(&std::fs::read(&identity).unwrap_or_default()).unwrap_or_default();
    let store = StoreSnapshot::open(&machine.path("store/usage.sqlite"));
    let store = store.unwrap_or_else(|error| panic!("{error}"));
    let known = store.read("machine", |connection| {
        let of = "SELECT machine_id, machine_label, (SELECT COUNT(*) FROM provider_quota_latest_heads heads
                    WHERE heads.machine_id = usage_local_machine.machine_id) FROM usage_local_machine";
        Ok(connection.query_row(of, [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?)
    });
    let (id, label, readings): (String, String, i64) = known.unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        (written["id"].as_str(), written["label"].as_str()),
        (Some(&*id), Some(&*label))
    );
    assert_eq!(readings, 1);
}

#[tokio::test]
async fn a_command_that_a_stop_ends_is_told_so() {
    let machine = Machine::new(STUBBORN);
    let engine = machine.serve().await;
    machine.has("home/arrived").await;
    let client = machine.client();
    let mut changes = client.changes();
    let opened = changes.next().await;
    assert!(opened.is_ok_and(|event| matches!(event.payload, Payload::Status(_))));
    let id = CommandId::random();
    let admitted = client.execute(&Command::RunSource { source_id: CODEX }, &id).await;
    assert!(admitted.is_ok_and(|result| result.admission.is_ok()));
    let told = async {
        loop {
            let event = changes.next().await;
            let Ok(event) = event else { panic!("{event:?}") };
            if let Payload::CommandCompleted(completion) = event.payload {
                break completion.outcome.map_err(|error| error.code);
            }
        }
    };
    let (told, stopped) = tokio::join!(tokio::time::timeout(LONGEST, told), engine.stop());
    assert_eq!(told, Ok(Err(ErrorCode::Aborted)));
    assert_eq!(stopped, (Some(0), String::new()));
}

/// The engine waits for a command that changed something, and that one for a source. Neither waits for ever.
#[tokio::test]
async fn a_source_that_does_not_end_keeps_no_engine() {
    // Each answer comes in time, so the client is given up long after the engine is told to end, also on a slow machine.
    let answers = format!(
        "sleep 10; say '{{\"id\":1,\"result\":{{}}}}'; ask; ask; sleep 10; say '{{\"id\":2,\"result\":{ACCOUNT}}}'"
    );
    let machine = Machine::new(&format!("trap '' TERM; leave_behind; arrive; ask; {answers}; stay"));
    let engine = machine.serve().await;
    machine.has("home/arrived").await;
    let enabling = Command::SetSourceEnabled {
        enabled: true,
        source_id: CODEX,
    };
    let client = machine.client();
    let mut changes = client.changes();
    assert!(matches!(changes.next().await.unwrap().payload, Payload::Status(_)));
    let admitted = client.execute(&enabling, &CommandId::random()).await;
    assert!(admitted.is_ok_and(|result| result.admission.is_ok()));
    // It has changed the configuration, and waits for the source.
    machine.has("home/.config/ai-usage/config.json").await;
    let told = Instant::now();
    engine.signal(Signal::TERM);
    // Whoever asked for it is told so before the engine is gone.
    let ended = async {
        loop {
            if let Payload::CommandCompleted(completion) = changes.next().await.unwrap().payload {
                break completion.outcome.map_err(|error| error.code);
            }
        }
    };
    let ended = tokio::time::timeout(LONGEST, ended).await;
    assert_eq!(ended, Ok(Err(ErrorCode::CommandFailed)));
    assert_eq!(engine.ended().await, (Some(0), String::new()));
    assert!(told.elapsed() < LONGEST / 2, "{:?}", told.elapsed());
    machine.has_no_client_left().await;
}

#[tokio::test]
async fn a_setting_that_no_engine_takes_is_refused_before_anything_is_made() {
    let machine = Machine::new("");
    let mut engine = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
    let ended = engine.args(["serve", "--port", "0"]).env("LOG_LEVEL", "loud").output();
    let ended = ended.unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(ended.status.code(), Some(1));
    let said = String::from_utf8_lossy(&ended.stderr);
    assert_eq!(
        said,
        format!("{FAILED}startup-failure startupReason=log-level-invalid\n")
    );
    assert!(!machine.path("store").exists());

    // Whoever looks at the store writes no event.
    let mut look = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
    let ended = look.arg("check").env("LOG_LEVEL", "loud").output();
    let said = String::from_utf8_lossy(&ended.unwrap_or_else(|error| panic!("{error}")).stderr).into_owned();
    assert!(!said.contains("log-level-invalid"), "{said}");
}

#[tokio::test]
async fn an_engine_that_cannot_start_says_where_and_leaves_nothing() {
    let machine = Machine::new(&answering());
    let write = |name: &str, text: &str| {
        let written = std::fs::write(machine.path(name), text);
        assert!(written.is_ok(), "{written:?}");
    };
    let identity = "home/.config/ai-usage/machine.json";
    let known = std::fs::read_to_string(machine.path(identity)).unwrap_or_default();
    let validation = format!("{FAILED}startup-failure startupPhase=config-validation\n");
    let refused = async || machine.start(&["serve", "--port", "0"]).ended().await;

    write(identity, "{");
    assert_eq!(refused().await, (Some(1), validation.clone()));
    write(identity, r#"{"id":"","label":"Machine one"}"#);
    assert_eq!(refused().await, (Some(1), validation));
    write(identity, &known);

    write(
        "store/usage.sqlite",
        "this is no database, and it is long enough to be read as one, or so one would think",
    );
    let (code, said) = refused().await;
    assert_eq!(code, Some(1));
    // What SQLite answered comes before the two lines that whoever starts an engine looks for.
    let (why, said) = said.split_once('\n').unwrap();
    assert!(
        why.starts_with("usage-engine store=open-failed reason=") && why.ends_with(" sqlite=SQLITE_NOTADB"),
        "{why}"
    );
    let phase = format!("{FAILED}startup-failure startupPhase=store-initialization startupReason=");
    assert!(said.starts_with(&phase), "{said}");
    assert!(std::fs::remove_file(machine.path("store/usage.sqlite")).is_ok());

    // Nothing that was refused is in the way of the next one.
    assert_eq!(machine.serve().await.stop().await, (Some(0), String::new()));
}
