//! A command that is followed to its end, and one whose end nobody waits for.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::client::Timing;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::CommandId;
use ai_usage_control::output::Output;
use serde_json::{Value, json};
use support::{
    Answer, Engine, NEXT_INSTANCE, QUICK, accepted, cancelled, completed_event, events, json, open_events,
    open_events_after, published_event, respond, status, status_event,
};
use tokio_util::sync::CancellationToken;

fn detect_all() -> Execution {
    Execution {
        command_id: CommandId::parse("command-1").unwrap(),
        ..Execution::new(Command::DetectAll, 1)
    }
}

/// An engine that is ready, tells these events, and takes the command.
async fn engine(told: impl IntoIterator<Item = Value>, then: impl IntoIterator<Item = Answer>) -> Engine {
    let mut events = vec![status_event("status-1", 0, &status())];
    events.extend(told);
    let mut answers = vec![json(&status()), open_events(&events), json(&accepted("command-1"))];
    answers.extend(then);
    Engine::start(answers).await
}

/// The code and the message a command fails with.
async fn failure(engine: &Engine, execution: &Execution) -> (ErrorCode, String) {
    let client = engine.client(QUICK);
    let error = client.complete(execution, &CancellationToken::new()).await.unwrap_err();
    (error.code(), error.to_string())
}

const FOLLOWED: [&str; 3] = ["GET /v1/status", "GET /v1/events", "POST /v1/commands"];
const CANCELLED: &str = "DELETE /v1/commands/command-1";

#[tokio::test]
async fn the_events_are_open_before_the_command_is_sent() {
    let engine = engine(
        [
            published_event("event-1", 1),
            completed_event("run-all-enabled", "of-somebody-else", 2),
            completed_event("detect-all", "command-1", 3),
        ],
        [],
    )
    .await;
    let client = engine.client(QUICK);
    let completed = client.complete(&detect_all(), &CancellationToken::new()).await.unwrap();
    assert_eq!(completed.command_id.as_str(), "command-1");
    assert_eq!(completed.output, Output::None);
    assert_eq!(engine.requests(), FOLLOWED);
}

/// The engine closes the events before it answers. It answers once somebody asks for them again, and tells them after that.
#[tokio::test]
async fn the_events_are_followed_while_the_engine_admits_the_command() {
    let first = status_event("status-1", 0, &status());
    let engine = Engine::start([
        json(&status()),
        events(std::slice::from_ref(&first)),
        Answer::OnceFollowedAgain(respond(200, "application/json", accepted("command-1").to_string())),
        json(&status()),
        open_events_after(
            Duration::from_millis(200),
            &[first, completed_event("detect-all", "command-1", 1)],
        ),
    ])
    .await;
    // The answer waits for the client to ask again. Whoever asks once more gets no events, and would wait for them.
    let patience = Duration::from_secs(60);
    let execution = Execution {
        timeout: patience,
        ..detect_all()
    };
    let client = engine.client(Timing {
        request: patience,
        event_idle: patience,
        ..QUICK
    });
    let completed = client.complete(&execution, &CancellationToken::new()).await.unwrap();
    assert_eq!(completed.output, Output::None);
    let asked = engine.requests();
    assert_eq!(
        asked.iter().filter(|request| *request == "POST /v1/commands").count(),
        1
    );
    // The connection that was being made when the answer came is the one that told the end.
    assert_eq!(asked.len(), 5, "{asked:?}");
}

#[tokio::test]
async fn a_command_that_takes_too_long_is_cancelled() {
    let engine = engine([], [json(&cancelled("command-1"))]).await;
    let execution = Execution {
        timeout: Duration::from_secs(1),
        ..detect_all()
    };
    let told = failure(&engine, &execution).await;
    assert_eq!(
        told,
        (
            ErrorCode::Timeout,
            "Usage engine command completion timed out.".to_owned()
        )
    );
    assert_eq!(engine.requests().last().unwrap(), CANCELLED);
}

/// Neither an engine that refuses to cancel nor one that says nothing hides why the wait ended.
#[tokio::test]
async fn a_cancelled_command_is_told_as_cancelled() {
    for answer in [respond(500, "text/plain", "").into(), Answer::Never] {
        let engine = engine([], [answer]).await;
        let client = engine.client(QUICK);
        let cancelled = CancellationToken::new();
        let execution = detect_all();
        let started = Instant::now();
        let (outcome, ()) = tokio::join!(client.complete(&execution, &cancelled), async {
            while engine.requests().len() < FOLLOWED.len() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            cancelled.cancel();
        });
        let error = outcome.unwrap_err();
        assert_eq!(error.code(), ErrorCode::Aborted);
        assert_eq!(engine.requests().last().unwrap(), CANCELLED);
        assert!(started.elapsed() < Duration::from_millis(2500));
    }
}

#[tokio::test]
async fn a_command_that_was_cancelled_before_is_not_sent() {
    let engine = Engine::start([]).await;
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let error = engine
        .client(QUICK)
        .complete(&detect_all(), &cancelled)
        .await
        .unwrap_err();
    assert_eq!(error.code(), ErrorCode::Aborted);
    assert!(engine.requests().is_empty());
}

/// Nothing is there to take back as long as the engine has not said how it is.
#[tokio::test]
async fn a_command_that_is_cancelled_before_it_is_sent_is_not_taken_back() {
    let engine = Engine::start([json(&status()), Answer::Never]).await;
    let patience = Duration::from_secs(60);
    let client = engine.client(Timing {
        request: patience,
        event_idle: patience,
        ..QUICK
    });
    let cancelled = CancellationToken::new();
    let execution = detect_all();
    let (outcome, ()) = tokio::join!(client.complete(&execution, &cancelled), async {
        let follows = async {
            while engine.requests().len() < 2 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::time::timeout(patience, follows).await.unwrap();
        cancelled.cancel();
    });
    assert_eq!(outcome.unwrap_err().code(), ErrorCode::Aborted);
    assert_eq!(engine.requests(), FOLLOWED[..2]);
}

#[tokio::test]
async fn an_engine_that_cannot_take_it_gets_no_command() {
    let mut degraded = status();
    degraded["readiness"] = json!("degraded");
    degraded["degradedReason"] = json!({ "code": "store-missing" });
    let mut other_store = status();
    other_store["storeSchemaVersion"] = json!(2);
    for (status, expected) in [
        (
            degraded,
            (
                ErrorCode::EngineUnavailable,
                "The usage engine is not ready for mutations.",
            ),
        ),
        (
            other_store,
            (
                ErrorCode::ProtocolMismatch,
                "The usage engine store schema is incompatible.",
            ),
        ),
    ] {
        let engine = Engine::start([json(&status), open_events(&[status_event("status-1", 0, &status)])]).await;
        let (code, message) = failure(&engine, &detect_all()).await;
        assert_eq!((code, message.as_str()), expected);
        assert_eq!(engine.requests(), FOLLOWED[..2]);
    }
}

#[tokio::test]
async fn a_command_that_ended_is_not_cancelled() {
    let mut failed = completed_event("detect-all", "command-1", 1);
    let completion = failed["completion"].as_object_mut().unwrap();
    completion.remove("output");
    completion.insert("state".to_owned(), json!("failed"));
    let error = json!({ "code": "command-failed", "message": "Read /home/fixture/private.json" });
    completion.insert("error".to_owned(), error);
    let engine = engine([failed], []).await;
    let told = failure(&engine, &detect_all()).await;
    assert_eq!(
        told,
        (ErrorCode::CommandFailed, "Usage engine command failed.".to_owned())
    );
    assert_eq!(engine.requests(), FOLLOWED);

    let engine = self::engine([completed_event("run-all-enabled", "command-1", 1)], []).await;
    let (_, message) = failure(&engine, &detect_all()).await;
    assert_eq!(message, "Usage engine command completion kind is invalid.");
    assert_eq!(engine.requests(), FOLLOWED);
}

#[tokio::test]
async fn a_command_of_an_engine_that_is_gone_is_not_waited_for() {
    let mut elsewhere = accepted("command-1");
    elsewhere["instanceId"] = json!(NEXT_INSTANCE);
    let first = open_events(&[status_event("status-1", 0, &status())]);
    let engine = Engine::start([json(&status()), first, json(&elsewhere), json(&cancelled("command-1"))]).await;
    let (code, _) = failure(&engine, &detect_all()).await;
    assert_eq!(code, ErrorCode::InvalidResponse);
    assert_eq!(engine.requests().last().unwrap(), CANCELLED);
}

#[tokio::test]
async fn too_many_events_of_others_end_the_wait() {
    let others = (1..=513).map(|sequence| published_event(&format!("event-{sequence}"), sequence));
    let engine = engine(others, [json(&cancelled("command-1"))]).await;
    let told = failure(&engine, &detect_all()).await;
    let expected = "Usage engine emitted too many unrelated events.".to_owned();
    assert_eq!(told, (ErrorCode::InvalidResponse, expected));
}

#[tokio::test]
async fn a_command_that_reads_sources_may_take_longer() {
    let minutes = |minutes: u64| Duration::from_secs(minutes * 60);
    let label = Command::SetMachineLabel {
        label: "Desk".to_owned(),
    };
    for (command, longest) in [
        (
            Command::RunSource {
                source_id: SourceId::ClaudeSessions,
            },
            12,
        ),
        (Command::RunAllEnabled, 12),
        (Command::DetectAll, 12),
        (
            Command::CollectFreshReport {
                harness: None,
                include_cursor: false,
            },
            12,
        ),
        (Command::Publish, 5),
        (label.clone(), 5),
    ] {
        assert_eq!(Execution::longest(&command), minutes(longest), "{command:?}");
    }
    let engine = Engine::start([]).await;
    let execution = Execution {
        timeout: minutes(11),
        ..Execution::new(label, 1)
    };
    let (_, message) = failure(&engine, &execution).await;
    assert_eq!(message, "Usage engine command completion options are invalid.");
    assert!(engine.requests().is_empty());
}
