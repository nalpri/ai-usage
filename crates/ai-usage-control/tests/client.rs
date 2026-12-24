//! What the client sends, what it takes for an answer, and when it tries again.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use ai_usage_control::bounds;
use ai_usage_control::client::{Client, Timing};
use ai_usage_control::command::Command;
use ai_usage_control::document::Document as _;
use ai_usage_control::error::{ControlError, ErrorCode, Retry};
use ai_usage_control::identity::CommandId;
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::status::Status;
use axum::body::Body;
use futures_util::StreamExt as _;
use serde_json::{Value, json};
use support::{
    Answer, Engine, INSTANCE, NEXT_INSTANCE, QUICK, accepted, cancelled, events, frame, json, open_events,
    published_event, respond, status, status_at, status_event, target, write_private,
};

fn command_id(text: &str) -> CommandId {
    CommandId::parse(text).unwrap()
}

fn quick(request: Duration) -> Timing {
    Timing { request, ..QUICK }
}

fn token_of(engine: &Engine) -> String {
    let document: Value = serde_json::from_str(&std::fs::read_to_string(engine.rendezvous()).unwrap()).unwrap();
    document["token"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_request_names_its_version_and_carries_the_token() {
    let engine = Engine::start([json(&status())]).await;
    let read = engine.client(QUICK).status().await.unwrap();
    assert_eq!(read, Status::read(&status()).unwrap());
    let seen = engine.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!((seen[0].method.as_str(), seen[0].path.as_str()), ("GET", "/v1/status"));
    let bearer = format!("Bearer {}", token_of(&engine));
    for (name, value) in [
        ("authorization", bearer.as_str()),
        ("x-ai-usage-protocol-version", "5"),
        ("accept", "application/json"),
    ] {
        assert_eq!(seen[0].header(name), Some(value), "{name}");
    }
    assert!(seen[0].header("host").unwrap().starts_with("127.0.0.1:"));
}

/// The variables of a process can only be set for another one, so this test starts the one above again.
#[test]
fn no_proxy_of_the_environment_sees_the_token() {
    let mut again = std::process::Command::new(std::env::current_exe().unwrap());
    again.args(["--exact", "a_request_names_its_version_and_carries_the_token"]);
    for name in ["http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"] {
        again.env(name, "http://127.0.0.1:1");
    }
    again.env_remove("no_proxy").env_remove("NO_PROXY");
    let output = again.output().unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("1 passed"),
        "{output:?}"
    );
}

#[tokio::test]
async fn a_silent_engine_is_given_up_at_the_deadline() {
    let silent_body = Body::from_stream(futures_util::stream::pending::<Result<String, std::io::Error>>());
    let engine = Engine::start([Answer::Never, respond(200, "application/json", silent_body).into()]).await;
    let client = engine.client(quick(Duration::from_millis(250)));
    for _ in 0..2 {
        let error = client.status().await.unwrap_err();
        assert_eq!((error.code(), error.retry()), (ErrorCode::Timeout, Retry::SafeRequest));
        assert_eq!(error.to_string(), "Usage engine request timed out.");
    }
    assert_eq!(engine.requests(), ["GET /v1/status", "GET /v1/status"]);
}

#[tokio::test]
async fn a_command_is_sent_with_its_identifier() {
    let engine = Engine::start([
        json(&accepted("command-1")),
        json(&accepted("another")),
        json(&cancelled("command-1")),
    ])
    .await;
    let client = engine.client(QUICK);
    let sent = command_id("command-1");
    let result = client.execute(&Command::Publish, &sent).await.unwrap();
    assert_eq!(result.command_id, sent);
    let error = client.execute(&Command::Publish, &sent).await.unwrap_err();
    assert_eq!(
        (error.code(), error.to_string().as_str()),
        (
            ErrorCode::InvalidResponse,
            "Usage engine command response identity is invalid."
        )
    );
    client.cancel(&sent).await.unwrap();

    let seen = engine.seen();
    assert_eq!(seen[0].header("content-type"), Some("application/json"));
    assert_eq!(
        serde_json::from_str::<Value>(&seen[0].body).unwrap(),
        json!({ "command": { "command": "publish" }, "commandId": "command-1", "protocolVersion": 5 })
    );
    let cancellation = &seen[2];
    assert_eq!(cancellation.method.as_str(), "DELETE");
    assert_eq!(cancellation.path, "/v1/commands/command-1");
    assert_eq!(cancellation.body, "");
    assert_eq!(
        cancellation.header("authorization"),
        Some(format!("Bearer {}", token_of(&engine)).as_str())
    );
}

#[tokio::test]
async fn an_answer_to_a_command_comes_from_the_engine_that_was_asked() {
    let of_another = |mut answer: Value| {
        answer["instanceId"] = json!(NEXT_INSTANCE);
        json(&answer)
    };
    let engine = Engine::start([of_another(accepted("command-1")), of_another(cancelled("command-1"))]).await;
    let client = engine.client(QUICK);
    let sent = command_id("command-1");
    let error = client.execute(&Command::Publish, &sent).await.unwrap_err();
    assert_eq!(error.to_string(), "Usage engine command response identity is invalid.");
    let error = client.cancel(&sent).await.unwrap_err();
    assert_eq!(
        error.to_string(),
        "Usage engine cancellation response identity is invalid."
    );
}

#[tokio::test]
async fn each_request_has_a_connection_of_its_own() {
    let engine = Engine::start([json(&status()), json(&status()), json(&status())]).await;
    let client = engine.client(QUICK);
    for _ in 0..3 {
        client.status().await.unwrap();
    }
    let ports: BTreeSet<u16> = engine.seen().iter().map(|seen| seen.from).collect();
    assert_eq!(ports.len(), 3);
}

#[tokio::test]
async fn a_command_the_protocol_cannot_carry_is_not_sent() {
    let engine = Engine::start([]).await;
    let command = Command::SetMachineLabel { label: String::new() };
    let error = engine
        .client(QUICK)
        .execute(&command, &command_id("command-1"))
        .await
        .unwrap_err();
    assert_eq!(
        (error.code(), error.retry()),
        (ErrorCode::CommandRejected, Retry::Never)
    );
    assert!(error.to_string().contains("label"), "{error}");
    assert!(engine.requests().is_empty());
}

/// The spaces around a label are not sent, so they do not count.
#[tokio::test]
async fn a_command_is_measured_as_it_is_sent() {
    let engine = Engine::start([json(&accepted("command-1"))]).await;
    let command = |spaces: usize| Command::SetCampaignLabelOverride {
        campaign_key: "k".repeat(64 * 1024),
        label: Some(format!("label{}", " ".repeat(spaces))),
    };
    let alone = command(0).to_json().unwrap().len();
    let command = command(bounds::COMMAND - alone);
    assert_eq!(command.to_json().unwrap().len(), bounds::COMMAND);
    let client = engine.client(QUICK);
    client.execute(&command, &command_id("command-1")).await.unwrap();
    let sent: Value = serde_json::from_str(&engine.seen()[0].body).unwrap();
    assert_eq!(sent["command"]["label"], "label");
}

#[tokio::test]
async fn an_answer_that_is_too_large_is_not_read() {
    let too_large = vec![b' '; bounds::STATUS + 1];
    let parts = futures_util::stream::iter(
        too_large
            .chunks(1024)
            .map(|part| Ok::<_, std::io::Error>(part.to_vec())),
    )
    .collect::<Vec<_>>()
    .await;
    let unannounced = Body::from_stream(futures_util::stream::iter(parts));
    let engine = Engine::start([
        respond(200, "application/json", too_large).into(),
        respond(200, "application/json", unannounced).into(),
    ])
    .await;
    for _ in 0..2 {
        let error = engine.client(QUICK).status().await.unwrap_err();
        assert_eq!(
            (error.code(), error.retry()),
            (ErrorCode::ResponseTooLarge, Retry::Never)
        );
    }
}

/// The code of a refusal decides, never its text.
#[tokio::test]
async fn a_failure_is_told_without_what_the_engine_or_the_connection_said() {
    let private = "Read /home/fixture/private.json with api_key=synthetic";
    let refusal =
        |code: &str| json!({ "error": { "code": code, "message": private }, "ok": false, "protocolVersion": 5 });
    let failed = |status, code: &str| respond(status, "application/json", refusal(code).to_string()).into();
    let mut rejected = refusal("command-rejected");
    rejected["commandId"] = json!("command-1");
    rejected["instanceId"] = json!(INSTANCE);
    let redirect = {
        let mut response = respond(302, "application/json", refusal("engine-busy").to_string());
        response.headers_mut().insert("location", "/elsewhere".parse().unwrap());
        response
    };
    let engine = Engine::start([
        json(&rejected),
        failed(401, "engine-busy"),
        failed(403, "engine-busy"),
        failed(409, "command-failed"),
        failed(413, "command-failed"),
        failed(426, "command-failed"),
        failed(429, "command-failed"),
        failed(503, "command-failed"),
        failed(400, "command-rejected"),
        failed(500, "store"),
        respond(500, "text/plain", private).into(),
        respond(200, "text/plain", private).into(),
        respond(200, "application/json", private).into(),
        respond(200, "application/json", vec![b'"', 0xff, b'"']).into(),
        redirect.into(),
    ])
    .await;
    let client = engine.client(QUICK);

    let result = client
        .execute(&Command::Publish, &command_id("command-1"))
        .await
        .unwrap();
    let told = result.admission.unwrap_err();
    assert_eq!(told.code, ErrorCode::CommandRejected);
    assert_eq!(told.message, "Usage engine command was rejected.");

    for expected in [
        (ErrorCode::AuthenticationFailed, "Usage engine authentication failed."),
        (ErrorCode::AuthenticationFailed, "Usage engine authentication failed."),
        (ErrorCode::EngineBusy, "Usage engine is busy."),
        (
            ErrorCode::RequestTooLarge,
            "Usage engine request exceeds its byte limit.",
        ),
        (ErrorCode::ProtocolMismatch, "Usage engine protocol version mismatch."),
        (ErrorCode::EngineBusy, "Usage engine is busy."),
        (ErrorCode::EngineBusy, "Usage engine is busy."),
        (ErrorCode::CommandRejected, "Usage engine command was rejected."),
        (ErrorCode::InvalidResponse, "Usage engine error response is invalid."),
        (ErrorCode::EngineUnavailable, "Usage engine request failed."),
        (
            ErrorCode::InvalidResponse,
            "Usage engine response has the wrong media type.",
        ),
        (ErrorCode::InvalidResponse, "Usage engine response is not valid JSON."),
        (ErrorCode::InvalidResponse, "Usage engine response is not valid UTF-8."),
        (ErrorCode::TransportFailed, "Usage engine transport failed."),
    ] {
        let error = client.status().await.unwrap_err();
        assert_eq!((error.code(), error.to_string().as_str()), expected);
        assert!(!format!("{error:?}").contains("private"), "{error:?}");
    }
    // The redirect was not followed.
    assert_eq!(engine.requests().len(), 15);
}

#[tokio::test]
async fn a_rendezvous_of_another_engine_gets_no_request() {
    let engine = Engine::start([]).await;
    let client = engine.client(QUICK);
    let mut document: Value = serde_json::from_str(&std::fs::read_to_string(engine.rendezvous()).unwrap()).unwrap();
    let failure = async |document: &str| {
        write_private(engine.rendezvous(), document);
        let error = client.status().await.unwrap_err();
        let mut changes = client.changes();
        let again = tokio::time::timeout(Duration::from_millis(500), changes.next()).await;
        (error.code(), again.map(|told| told.unwrap_err().code()).ok())
    };
    document["protocolVersion"] = json!(6);
    let mismatch = (ErrorCode::ProtocolMismatch, Some(ErrorCode::ProtocolMismatch));
    assert_eq!(failure(&document.to_string()).await, mismatch);
    document["protocolVersion"] = json!(5);
    document["targetId"] = json!("b".repeat(64));
    assert_eq!(failure(&document.to_string()).await, mismatch);
    // A broken file may be one that is being replaced, so a client that follows an engine waits.
    assert_eq!(failure("{").await, (ErrorCode::EngineUnavailable, None));
    std::fs::remove_file(engine.rendezvous()).unwrap();
    assert_eq!(client.status().await.unwrap_err().code(), ErrorCode::EngineUnavailable);
    assert!(engine.requests().is_empty());
}

#[tokio::test]
async fn a_client_of_one_engine_does_not_go_to_the_next_one() {
    let engine = Engine::start([json(&status())]).await;
    let first = Rendezvous::load(engine.rendezvous(), &support::target()).unwrap();
    let client = Client::of_engine(first).unwrap();
    std::fs::remove_file(engine.rendezvous()).unwrap();
    client.status().await.unwrap();
    assert_eq!(engine.requests(), ["GET /v1/status"]);
}

#[tokio::test]
async fn an_answer_of_another_version_or_engine_is_refused() {
    let mut other_version = status();
    other_version["protocolVersion"] = json!(6);
    let engine = Engine::start([json(&other_version), json(&status_at(NEXT_INSTANCE, 0))]).await;
    let client = engine.client(QUICK);
    let error = client.status().await.unwrap_err();
    assert_eq!(
        (error.code(), error.retry()),
        (ErrorCode::ProtocolMismatch, Retry::Never)
    );
    let error = client.status().await.unwrap_err();
    assert_eq!(
        error.to_string(),
        "Usage engine status and rendezvous identities differ."
    );
}

async fn first_failure(answers: impl IntoIterator<Item = Answer>) -> (ControlError, usize) {
    let engine = Engine::start(answers).await;
    let error = engine.client(QUICK).changes().next().await.unwrap_err();
    assert_eq!(error.retry(), Retry::Never);
    (error, engine.requests().len())
}

#[tokio::test]
async fn a_failure_that_would_come_back_ends_the_changes() {
    let (error, requests) = first_failure([respond(401, "application/json", "{}").into()]).await;
    assert_eq!((error.code(), requests), (ErrorCode::AuthenticationFailed, 1));

    let unknown = json!({ "event": "unknown", "eventId": "event-1", "instanceId": INSTANCE, "sequence": 1 });
    let mut mislabelled = status_event("status-1", 1, &status());
    let named = frame(&mislabelled);
    mislabelled["eventId"] = json!("status-2");
    let mislabelled = named.replace("\"eventId\":\"status-1\"", "\"eventId\":\"status-2\"");
    let stream = |body: &str| Answer::from(respond(200, "text/event-stream", body.to_owned()));
    for (answer, message) in [
        (events(&[unknown]), "Usage engine event payload is invalid."),
        (
            events(&[published_event("event-1", 1)]),
            "Usage engine event stream must begin with an authoritative status.",
        ),
        (
            events(&[]),
            "Usage engine event stream ended before its status snapshot.",
        ),
        (stream(&mislabelled), "Usage engine SSE and payload event IDs differ."),
        (
            stream(&named.replace("usage-engine", "message")),
            "Usage engine event frame metadata is invalid.",
        ),
        (
            stream("retry: 5\n\n"),
            "Usage engine event stream contains an unknown field.",
        ),
        (
            stream("id: a\nevent: usage-engine\ndata: {\n\n"),
            "Usage engine event data is not valid JSON.",
        ),
        (
            events(&[status_event("status-1", 1, &status_at(NEXT_INSTANCE, 0))]),
            "Usage engine event has an unexpected instance identity.",
        ),
        (json(&status()), "Usage engine event stream has the wrong media type."),
    ] {
        let (error, requests) = first_failure([json(&status()), answer]).await;
        assert_eq!((error.code(), requests), (ErrorCode::InvalidResponse, 2), "{message}");
        assert_eq!(error.to_string(), message);
    }
}

#[tokio::test]
async fn a_stream_does_not_begin_before_the_status_that_was_read() {
    let older = status_event("status-old", 1, &status_at(INSTANCE, 1));
    let (error, _) = first_failure([json(&status_at(INSTANCE, 2)), events(&[older])]).await;
    assert_eq!(
        error.to_string(),
        "Usage engine event stream began with a stale status."
    );
}

const RECONNECTED: [&str; 4] = ["GET /v1/status", "GET /v1/events", "GET /v1/status", "GET /v1/events"];

#[tokio::test]
async fn a_silent_stream_is_opened_again() {
    let engine = Engine::start([
        json(&status()),
        open_events(&[]),
        json(&status()),
        open_events(&[status_event("status-1", 1, &status())]),
    ])
    .await;
    let timing = Timing {
        event_idle: Duration::from_millis(250),
        ..QUICK
    };
    let mut changes = engine.client(timing).changes();
    assert_eq!(changes.next().await.unwrap().event_id.as_str(), "status-1");
    assert_eq!(engine.requests(), RECONNECTED);
}

#[tokio::test]
async fn a_silent_stream_is_noticed_by_a_caller_that_never_waits_for_long() {
    let engine = Engine::start([
        json(&status()),
        open_events(&[status_event("status-1", 1, &status())]),
        json(&status()),
        open_events(&[status_event("status-2", 2, &status())]),
    ])
    .await;
    let timing = Timing {
        event_idle: Duration::from_millis(400),
        ..QUICK
    };
    let mut changes = engine.client(timing).changes();
    changes.next().await.unwrap();
    let begun = Instant::now();
    while engine.requests() == RECONNECTED[..2] && begun.elapsed() < Duration::from_secs(4) {
        drop(tokio::time::timeout(Duration::from_millis(100), changes.next()).await);
    }
    assert_eq!(engine.requests()[..3], RECONNECTED[..3]);
}

#[tokio::test]
async fn a_stream_that_ends_inside_a_character_is_refused() {
    let whole = frame(&status_event("status-1", 1, &status()));
    let cut = [whole.as_bytes(), &[0xc3]].concat();
    let engine = Engine::start([
        json(&status()),
        respond(200, "text/event-stream", cut).into(),
        // What a client would meet that connects again.
        respond(401, "application/json", "{}").into(),
    ])
    .await;
    let mut changes = engine.client(QUICK).changes();
    changes.next().await.unwrap();
    let error = changes.next().await.unwrap_err();
    assert_eq!(
        (error.code(), error.retry()),
        (ErrorCode::InvalidResponse, Retry::Never)
    );
    assert_eq!(error.to_string(), "Usage engine event stream is not valid UTF-8.");
}

/// The connection stays open, so nothing but the bytes themselves tells that they are no text.
#[tokio::test]
async fn bytes_that_are_no_text_end_an_open_stream() {
    let whole = frame(&status_event("status-1", 1, &status()));
    let parts = futures_util::stream::iter([whole.into_bytes(), vec![0xff]].map(Ok::<_, std::io::Error>));
    let open = parts.chain(futures_util::stream::pending());
    let engine = Engine::start([
        json(&status()),
        respond(200, "text/event-stream", Body::from_stream(open)).into(),
        respond(401, "application/json", "{}").into(),
    ])
    .await;
    let mut changes = engine.client(QUICK).changes();
    changes.next().await.unwrap();
    let error = changes.next().await.unwrap_err();
    assert_eq!(
        (error.code(), error.retry()),
        (ErrorCode::InvalidResponse, Retry::Never)
    );
}

#[tokio::test]
async fn a_byte_order_mark_is_no_part_of_an_answer() {
    let marked = |text: String| format!("\u{feff}{text}");
    let engine = Engine::start([
        respond(200, "application/json", marked(status().to_string())).into(),
        respond(
            200,
            "text/event-stream",
            marked(frame(&status_event("status-1", 1, &status()))),
        )
        .into(),
    ])
    .await;
    let mut changes = engine.client(QUICK).changes();
    assert_eq!(changes.next().await.unwrap().event_id.as_str(), "status-1");
}

#[tokio::test]
async fn heartbeats_do_not_stand_in_for_the_first_status() {
    let heartbeats = futures_util::stream::unfold((), |()| async {
        tokio::time::sleep(Duration::from_millis(5)).await;
        Some((Ok::<_, std::io::Error>(": heartbeat\n\n"), ()))
    });
    let engine = Engine::start([
        json(&status()),
        respond(200, "text/event-stream", Body::from_stream(heartbeats)).into(),
        json(&status()),
        open_events(&[status_event("status-1", 1, &status())]),
    ])
    .await;
    let mut changes = engine.client(quick(Duration::from_millis(500))).changes();
    assert_eq!(changes.next().await.unwrap().event_id.as_str(), "status-1");
    assert_eq!(engine.requests(), RECONNECTED);
}

#[tokio::test]
async fn an_engine_that_is_still_starting_is_waited_for() {
    let engine = Engine::start([
        respond(503, "text/plain", "").into(),
        json(&status()),
        open_events(&[status_event("status-1", 1, &status())]),
    ])
    .await;
    let mut changes = engine.client(QUICK).changes();
    assert_eq!(changes.next().await.unwrap().event_id.as_str(), "status-1");
    assert_eq!(
        engine.requests(),
        ["GET /v1/status", "GET /v1/status", "GET /v1/events"]
    );
}

#[tokio::test]
async fn an_event_comes_once_across_connections() {
    let missed = published_event("event-3", 3);
    let engine = Engine::start([
        json(&status()),
        events(&[status_event("status-1", 1, &status()), published_event("event-2", 2)]),
        json(&status()),
        open_events(&[
            status_event("status-2", 2, &status()),
            published_event("event-2", 2),
            missed,
        ]),
    ])
    .await;
    let mut changes = engine.client(QUICK).changes();
    for expected in ["status-1", "event-2", "status-2", "event-3"] {
        assert_eq!(changes.next().await.unwrap().event_id.as_str(), expected);
    }
    let seen = engine.seen();
    assert_eq!(seen[1].header("accept"), Some("text/event-stream"));
    assert_eq!(seen[1].header("last-event-id"), None);
    assert_eq!(seen[3].header("last-event-id"), Some("event-2"));
}

#[tokio::test]
async fn another_engine_is_followed_from_its_beginning() {
    let next = status_at(NEXT_INSTANCE, 0);
    let last_of_old = events(&[
        status_event("status-old", 1, &status()),
        published_event("event-old", 2),
    ]);
    let Answer::Give(last_of_old) = last_of_old else {
        unreachable!()
    };
    let engine = Engine::start([
        json(&status()),
        Answer::AsAnotherInstance(last_of_old),
        json(&next),
        open_events(&[status_event("status-new", 1, &next)]),
    ])
    .await;
    let mut changes = engine.client(QUICK).changes();
    for expected in ["status-old", "event-old", "status-new"] {
        assert_eq!(changes.next().await.unwrap().event_id.as_str(), expected);
    }
    assert_eq!(engine.seen()[3].header("last-event-id"), None);
}

#[tokio::test]
async fn no_event_is_lost_when_nobody_waits_any_more() {
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel::<String>();
    let sent = futures_util::stream::unfold(receiver, |mut receiver| async {
        let part = receiver.recv().await?;
        Some((Ok::<_, std::io::Error>(part), receiver))
    });
    let engine = Engine::start([
        json(&status()),
        respond(200, "text/event-stream", Body::from_stream(sent)).into(),
    ])
    .await;
    sender.send(frame(&status_event("status-1", 1, &status()))).unwrap();
    let mut changes = engine.client(QUICK).changes();
    changes.next().await.unwrap();

    let event = frame(&published_event("event-2", 2));
    let (beginning, rest) = event.split_at(event.len() / 2);
    sender.send(beginning.to_owned()).unwrap();
    let interrupted = tokio::time::timeout(Duration::from_millis(50), changes.next()).await;
    assert!(interrupted.is_err());
    sender.send(rest.to_owned()).unwrap();
    assert_eq!(changes.next().await.unwrap().event_id.as_str(), "event-2");
    assert_eq!(engine.requests().len(), 2);
}

#[tokio::test]
async fn an_event_that_is_too_large_ends_the_changes() {
    let status_frame = frame(&status_event("status-1", 1, &status()));
    let line = "x".repeat(bounds::STATUS_EVENT);
    for body in [
        format!("{status_frame}id: event-2\nevent: usage-engine\ndata: {line}\n\n"),
        format!("{status_frame}data: {line}{line}"),
    ] {
        let engine = Engine::start([json(&status()), respond(200, "text/event-stream", body).into()]).await;
        let mut changes = engine.client(QUICK).changes();
        changes.next().await.unwrap();
        let error = changes.next().await.unwrap_err();
        assert_eq!(
            (error.code(), error.retry()),
            (ErrorCode::ResponseTooLarge, Retry::Never)
        );
    }
}

#[test]
fn a_token_is_never_shown() {
    let directory = support::private_directory();
    let path = directory.path().join("rendezvous.json");
    let token = "fixture-token-with-at-least-thirty-two-bytes";
    let document = json!({
        "instanceId": INSTANCE, "port": 41321, "protocolVersion": 5, "targetId": "a".repeat(64), "token": token,
    });
    write_private(&path, &document.to_string());
    let rendezvous = Rendezvous::load(&path, &target()).unwrap();
    assert!(!format!("{rendezvous:?}").contains(token));
    assert!(rendezvous.token.is(token));
    assert!(!rendezvous.token.is(token.trim_end_matches('s')));
    assert_eq!(rendezvous.document(), format!("{document}\n"));
}
