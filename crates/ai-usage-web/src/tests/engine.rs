//! An engine that answers a command as a test wrote it down, beside a server of pages.

use std::convert::Infallible;
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::client::{Client, Timing};
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{Request, State};
use axum::http::Method;
use axum::response::Response;
use futures_util::{StreamExt as _, stream};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::time::sleep;
use tokio_util::sync::CancellationToken;

use super::{Server, no_configuration};
use crate::source_control::tests::documents::{
    INSTANCE, QUICK, accepted, completed_event, frame, private_directory, respond, status_at, status_event, target,
    write_private,
};

/// How long a server of these tests keeps a connection that is idle.
pub(super) const SHORT: Duration = Duration::from_millis(500);

/// Where files wait for it, in the directory of [`Engine::server`].
pub(super) const INBOX: &str = "inbox";

/// An engine that follows a script for each command that it is sent.
#[derive(Clone)]
pub(super) struct Engine {
    pub(super) status: Value,
    /// How long it is at something else before it takes a command.
    pub(super) busy: Duration,
    pub(super) refusal: Option<String>,
    pub(super) is_of_another_store: bool,
    /// Whether its answer to a command is none.
    pub(super) is_unreadable: bool,
    /// What it says when a command is taken back.
    pub(super) disposition: &'static str,
    /// What the event says of the end of a command. A command without one stays under way.
    pub(super) end: watch::Sender<Option<Value>>,
    /// Whether it takes away the file of a command, as an engine does.
    pub(super) takes_files: bool,
    /// Each file that it was handed.
    pub(super) files: watch::Sender<Vec<Vec<u8>>>,
    pub(super) inbox: PathBuf,
    /// How long the server beside it gives it for each thing.
    pub(super) timing: Timing,
    /// How long that server keeps a connection that is idle.
    pub(super) idle: Duration,
    /// What the server beside it reads. This one writes nothing there.
    pub(super) configuration: ConfigFiles,
    /// Whether the server asked for its events, as it does before it sends a command.
    pub(super) is_followed: watch::Sender<bool>,
    /// Whether it keeps whoever asks for its events waiting.
    pub(super) is_silent: watch::Sender<bool>,
    /// Cancelled once somebody who asked for its events has left.
    pub(super) is_left: CancellationToken,
    pub(super) ended: watch::Sender<Option<Value>>,
    /// The method and the path of each request that is none of a status or of events, with its command.
    pub(super) asked: watch::Sender<Vec<(Method, String, Value)>>,
    /// The text of each command, as it was sent.
    pub(super) texts: watch::Sender<Vec<String>>,
    /// The command that is under way, and the one that was taken back.
    pub(super) under_way: watch::Sender<Option<String>>,
    pub(super) taken_back: watch::Sender<Option<String>>,
}

impl Engine {
    pub(super) fn ending(end: Option<Value>) -> Self {
        let mut status = status_at(INSTANCE, 0);
        status["storeSchemaVersion"] = json!(5);
        Self {
            status,
            busy: Duration::ZERO,
            refusal: None,
            is_of_another_store: false,
            is_unreadable: false,
            disposition: "cancelled",
            end: watch::Sender::new(end),
            takes_files: true,
            files: watch::Sender::default(),
            inbox: PathBuf::new(),
            timing: QUICK,
            idle: SHORT,
            configuration: no_configuration(),
            is_followed: watch::Sender::default(),
            is_silent: watch::Sender::default(),
            is_left: CancellationToken::new(),
            ended: watch::Sender::default(),
            asked: watch::Sender::default(),
            texts: watch::Sender::default(),
            under_way: watch::Sender::default(),
            taken_back: watch::Sender::default(),
        }
    }

    /// The engine that an exchange of `tests/golden` tells of.
    pub(super) fn of(exchange: &Value) -> Self {
        let told = &exchange["engine"];
        let end = match told["code"].as_str() {
            Some(code) => Some(json!({ "error": { "code": code, "message": "in /home/somebody" }, "state": "failed" })),
            None => succeeded(&told["output"]),
        };
        let engine = Self {
            refusal: told["refusal"].as_str().map(str::to_owned),
            is_of_another_store: told["isOfAnotherStore"] == true,
            is_unreadable: told["isUnreadable"] == true,
            ..Self::ending(end)
        };
        let changed = told["status"].as_object().into_iter().flatten();
        changed.fold(engine, |engine, (member, value)| {
            engine.with_status(member, value.clone())
        })
    }

    pub(super) fn with_status(mut self, member: &str, value: Value) -> Self {
        self.status[member] = value;
        self
    }

    /// A server of pages beside this engine.
    pub(super) async fn server(&self) -> (Server, TempDir) {
        let directory = private_directory();
        let inbox = directory.path().canonicalize().unwrap().join(INBOX);
        std::fs::create_dir(&inbox).unwrap();
        std::fs::set_permissions(&inbox, std::fs::Permissions::from_mode(0o700)).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let rendezvous = Rendezvous {
            instance_id: InstanceId::parse(INSTANCE).unwrap(),
            port: listener.local_addr().unwrap().port(),
            target: if self.is_of_another_store {
                TargetId::parse(&"b".repeat(64)).unwrap()
            } else {
                target()
            },
            token: Token::random(),
        };
        let file = directory.path().join("rendezvous.json");
        write_private(&file, &rendezvous.document());
        let router = Router::new().fallback(play).with_state(Self {
            inbox: inbox.clone(),
            ..self.clone()
        });
        tokio::spawn(axum::serve(listener, router).into_future());
        let client = Client::new(&file, target()).unwrap().with_timing(self.timing);
        let configuration = self.configuration.clone();
        let server = Server::with_inbox(self.idle, inbox, configuration, client).await;
        (server, directory)
    }

    pub(super) fn asked(&self) -> Vec<(Method, String, Value)> {
        self.asked.borrow().clone()
    }

    /// The text of each command that it was sent since the last look.
    pub(super) fn take_texts(&self) -> Vec<String> {
        self.texts.send_replace(Vec::new())
    }
}

/// The text of the command in the one of a request.
fn command_in(request: &str) -> &str {
    let (_, command) = request.split_once(r#""command":"#).unwrap();
    command.rsplit_once(r#","commandId":""#).unwrap().0
}

async fn play(State(engine): State<Engine>, request: Request) -> Response {
    let document = |document: &Value| respond(200, "application/json", document.to_string());
    let (method, path) = (request.method().clone(), request.uri().path().to_owned());
    let body = to_bytes(request.into_body(), usize::MAX).await.unwrap();
    let text = String::from_utf8(body.to_vec()).unwrap();
    let body: Value = serde_json::from_str(&text).unwrap_or_default();
    match path.as_str() {
        "/v1/status" => return document(&engine.status),
        "/v1/events" => {
            let leaves = engine.is_left.clone().drop_guard();
            engine.is_followed.send_replace(true);
            let mut silent = engine.is_silent.subscribe();
            silent.wait_for(|is_silent| !is_silent).await.unwrap();
            // A command is sent once its events are awaited, so the end of an earlier one is none of them.
            let mut ended = engine.ended.subscribe();
            let end = async move {
                ended.changed().await.unwrap();
                ended.borrow().clone().unwrap()
            };
            let told = stream::iter([status_event("status:0", 0, &engine.status)])
                .chain(stream::once(end))
                .chain(stream::pending())
                .map(move |event| {
                    let _is_there = &leaves;
                    Ok::<_, Infallible>(Bytes::from(frame(&event)))
                });
            return respond(200, "text/event-stream", Body::from_stream(told));
        }
        _ => {}
    }
    let command = body["command"].clone();
    engine
        .asked
        .send_modify(|asked| asked.push((method.clone(), path.clone(), command)));
    if method == Method::DELETE {
        let command_id = path.trim_start_matches("/v1/commands/").to_owned();
        let mut answer = accepted(&command_id);
        let members = answer.as_object_mut().unwrap();
        members.retain(|name, _| ["commandId", "instanceId", "protocolVersion"].contains(&name.as_str()));
        members.insert("disposition".to_owned(), json!(engine.disposition));
        engine.taken_back.send_replace(Some(command_id));
        return document(&answer);
    }
    let command_id = body["commandId"].as_str().unwrap();
    engine
        .texts
        .send_modify(|texts| texts.push(command_in(&text).to_owned()));
    engine.under_way.send_replace(Some(command_id.to_owned()));
    sleep(engine.busy).await;
    if let Some(id) = body["command"]["input"]["handoffId"].as_str() {
        let path = engine.inbox.join(format!("{id}.upload"));
        let file = std::fs::read(&path).unwrap();
        engine.files.send_modify(|files| files.push(file));
        if engine.takes_files {
            std::fs::remove_file(path).unwrap();
        }
    }
    if engine.is_unreadable {
        return document(&json!({}));
    }
    let mut answer = accepted(command_id);
    if let Some(code) = &engine.refusal {
        let members = answer.as_object_mut().unwrap();
        members.remove("admission");
        members.insert("ok".to_owned(), json!(false));
        let error = json!({ "code": code, "message": "in /home/somebody" });
        members.insert("error".to_owned(), error);
    }
    let end = engine.end.borrow().clone();
    if let Some(end) = &end {
        let mut event = completed_event(body["command"]["command"].as_str().unwrap(), command_id, 1);
        let completion = event["completion"].as_object_mut().unwrap();
        completion.remove("output");
        completion.extend(end.as_object().unwrap().clone());
        engine.ended.send_replace(Some(event));
    }
    document(&answer)
}

pub(super) fn succeeded(output: &Value) -> Option<Value> {
    Some(json!({ "output": output, "state": "succeeded" }))
}
