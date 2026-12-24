//! What a page knows of the engine, and the four commands it may give it: `/api/source-control`, a stream of events, and
//! `/api/source-control/command`.
//!
//! Both are where the current application has them and say the same, so the pages use their own client for them. They are
//! no operations of the contract: one never ends, and the other answers a refusal in the words of its page.

mod events;
pub(crate) mod following;

use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::client::Client;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::identity::CommandId;
use ai_usage_control::source_control::Snapshot;
use ai_usage_control::status::{Readiness, Status};
use ai_usage_domain::{json_input, json_output};
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse as _, Response};
use axum::routing::any;
use serde::Serialize;
use serde_json::{Value, json};

use crate::listener::Application;
use crate::operation::{Unread, content_type, is_url_too_long, read_body};
use crate::trust;

pub(crate) const EVENTS: &str = "/api/source-control";
pub(crate) const COMMAND: &str = "/api/source-control/command";
const MAXIMUM_COMMAND_BYTES: usize = 4096;
const HEARTBEAT: Duration = Duration::from_secs(5);

pub(crate) fn routes() -> Router<Application> {
    Router::new().route(EVENTS, any(tell)).route(COMMAND, any(take))
}

async fn tell(State(application): State<Application>, request: Request) -> Response {
    if request.method() != Method::GET {
        return withheld(&Withheld::Method("GET"));
    }
    if is_url_too_long(&application, request.uri()) {
        return withheld(&Withheld::Url);
    }
    let headers = [
        (CACHE_CONTROL.as_str(), "no-cache, no-store, must-revalidate"),
        (CONTENT_TYPE.as_str(), "text/event-stream; charset=utf-8"),
        ("x-accel-buffering", "no"),
    ];
    let services = &application.services;
    let events = events::of(Arc::clone(&services.follower), HEARTBEAT, services.stopping.clone());
    (headers, Body::from_stream(events)).into_response()
}

async fn take(State(application): State<Application>, request: Request) -> Response {
    let command = match read_command(&application, request).await {
        Ok(command) => command,
        Err(Refused::Withheld(why)) => return withheld(&why),
        Err(Refused::Malformed(status, reason, message)) => return failed(status, reason, message),
    };
    match run(&application.services.engine, &command).await {
        Ok(snapshot) => {
            let done = Done {
                accepted: true,
                ok: true,
                snapshot,
            };
            // A snapshot is made of texts and numbers, which always encode.
            json_answer(StatusCode::OK, json_output::to_vec(&done).unwrap_or_default())
        }
        Err(code) => failed(status_of(code), code.as_str(), message_of(code)),
    }
}

/// The state of the engine after it took the command, or why it did not.
async fn run(engine: &Client, command: &Command) -> Result<Snapshot, ErrorCode> {
    let before = usable(engine).await?;
    let result = engine
        .execute(command, &CommandId::random())
        .await
        .map_err(|error| error.code())?;
    result.admission.map_err(|refused| refused.code)?;
    if result.instance_id != *before.instance_id() {
        return Err(ErrorCode::InvalidResponse);
    }
    let after = usable(engine).await?;
    if *after.instance_id() != result.instance_id {
        return Err(ErrorCode::InvalidResponse);
    }
    Ok(after.source_control)
}

async fn usable(engine: &Client) -> Result<Status, ErrorCode> {
    let status = engine.status().await.map_err(|error| error.code())?;
    match unfit(&status) {
        None => Ok(status),
        Some(Unfit::Incompatible) => Err(ErrorCode::ProtocolMismatch),
        Some(Unfit::Disconnected) => Err(ErrorCode::EngineUnavailable),
    }
}

/// Why nothing can be asked of an engine.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Unfit {
    Disconnected,
    /// It speaks another protocol, or writes a store that this program does not read.
    Incompatible,
}

fn unfit(status: &Status) -> Option<Unfit> {
    let is_of_this_store = |version: u64| i64::try_from(version) == Ok(USAGE_STORE_SCHEMA_VERSION);
    if status
        .store_schema_version
        .is_some_and(|version| !is_of_this_store(version))
    {
        return Some(Unfit::Incompatible);
    }
    match status.readiness {
        Readiness::Ready => None,
        Readiness::Starting | Readiness::Degraded(_) | Readiness::Stopping => Some(Unfit::Disconnected),
    }
}

enum Refused {
    Withheld(Withheld),
    Malformed(StatusCode, &'static str, &'static str),
}

/// What holds for every request of a page, whatever it asks for.
enum Withheld {
    Body,
    Method(&'static str),
    Origin,
    Url,
}

async fn read_command(application: &Application, request: Request) -> Result<Command, Refused> {
    if request.method() != Method::POST {
        return Err(Refused::Withheld(Withheld::Method("POST")));
    }
    if !trust::is_from_own_page(request.headers(), &application.origin) {
        return Err(Refused::Withheld(Withheld::Origin));
    }
    if is_url_too_long(application, request.uri()) {
        return Err(Refused::Withheld(Withheld::Url));
    }
    let is_json = content_type(request.headers()).is_some_and(|content_type| content_type == "application/json");
    let invalid = |message| Refused::Malformed(StatusCode::BAD_REQUEST, "invalid-command", message);
    let body = match read_body(request.into_body(), MAXIMUM_COMMAND_BYTES).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(Refused::Withheld(Withheld::Body)),
        Err(Unread::Broken) => return Err(invalid("Source control command is invalid.")),
    };
    if !is_json {
        return Err(Refused::Malformed(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported-media-type",
            "Source control commands require JSON.",
        ));
    }
    if body.is_empty() {
        return Err(invalid("Source control command body is required."));
    }
    let text = std::str::from_utf8(body.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&body))
        .map_err(|_| invalid("Source control command must be valid UTF-8 JSON."))?;
    json_input::from_str(text)
        .ok()
        .as_ref()
        .and_then(command_of)
        .ok_or_else(|| invalid("Source control command is invalid."))
}

/// The four commands of a page, each with its members and no other.
fn command_of(value: &Value) -> Option<Command> {
    let members = value.as_object()?;
    let source_id = || members.get("sourceId")?.as_str().and_then(SourceId::parse);
    let (command, length) = match members.get("command")?.as_str()? {
        "detect-all" => (Command::DetectAll, 1),
        "run-all" => (Command::RunAllEnabled, 1),
        "run-now" => (
            Command::RunSource {
                source_id: source_id()?,
            },
            2,
        ),
        "set-enabled" => {
            let command = Command::SetSourceEnabled {
                enabled: members.get("enabled")?.as_bool()?,
                source_id: source_id()?,
            };
            (command, 3)
        }
        _ => return None,
    };
    (members.len() == length).then_some(command)
}

#[derive(Serialize)]
struct Done {
    accepted: bool,
    ok: bool,
    snapshot: Snapshot,
}

fn json_answer(status: StatusCode, body: impl Into<Body>) -> Response {
    (status, [(CONTENT_TYPE, "application/json;charset=utf-8")], body.into()).into_response()
}

fn failed(status: StatusCode, reason: &str, message: &str) -> Response {
    let error = json!({ "message": message, "reason": reason, "tag": "SourceControlCommandError" });
    json_answer(status, json!({ "error": error, "ok": false }).to_string())
}

fn withheld(why: &Withheld) -> Response {
    let method_message;
    let (status, tag, message) = match why {
        Withheld::Body => (
            StatusCode::PAYLOAD_TOO_LARGE,
            "RequestTooLarge",
            "The request exceeded its byte limit.",
        ),
        Withheld::Method(allowed) => {
            method_message = format!("This operation requires {allowed}.");
            (
                StatusCode::METHOD_NOT_ALLOWED,
                "MethodNotAllowed",
                method_message.as_str(),
            )
        }
        Withheld::Origin => (
            StatusCode::FORBIDDEN,
            "CsrfRejected",
            "The request origin could not be verified.",
        ),
        Withheld::Url => (
            StatusCode::URI_TOO_LONG,
            "RequestTooLarge",
            "The request URL exceeded its byte limit.",
        ),
    };
    let body = json!({ "error": { "message": message, "tag": tag }, "ok": false });
    let mut response = json_answer(status, body.to_string());
    let headers = response.headers_mut();
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Withheld::Method(allowed) = why {
        headers.insert(ALLOW, HeaderValue::from_static(allowed));
    }
    response
}

/// 503 while there is no engine to ask, and 409 for what it does not do.
fn status_of(code: ErrorCode) -> StatusCode {
    match code {
        ErrorCode::EngineUnavailable | ErrorCode::Timeout | ErrorCode::TransportFailed => {
            StatusCode::SERVICE_UNAVAILABLE
        }
        ErrorCode::Aborted
        | ErrorCode::AuthenticationFailed
        | ErrorCode::CommandFailed
        | ErrorCode::CommandRejected
        | ErrorCode::EngineBusy
        | ErrorCode::InvalidResponse
        | ErrorCode::MergeInvalidInput
        | ErrorCode::MergeInvalidJson
        | ErrorCode::MergeSelfMerge
        | ErrorCode::MergeStoreFailed
        | ErrorCode::PreviewStale
        | ErrorCode::ProjectGroupsStale
        | ErrorCode::ProtocolMismatch
        | ErrorCode::RequestTooLarge
        | ErrorCode::ResponseTooLarge => StatusCode::CONFLICT,
    }
}

/// What the page says. Nothing the engine wrote is in it.
fn message_of(code: ErrorCode) -> &'static str {
    match code {
        ErrorCode::Aborted => "The source control command was cancelled.",
        ErrorCode::AuthenticationFailed => "The usage engine rejected local authentication.",
        ErrorCode::CommandRejected => "The source control command was rejected.",
        ErrorCode::EngineBusy => "The usage engine is busy.",
        ErrorCode::EngineUnavailable | ErrorCode::TransportFailed => "The usage engine is unavailable.",
        ErrorCode::InvalidResponse => "The usage engine returned an invalid response.",
        ErrorCode::ProtocolMismatch => "The usage engine is incompatible with this web application.",
        ErrorCode::RequestTooLarge => "The source control command exceeded its size limit.",
        ErrorCode::ResponseTooLarge => "The usage engine response exceeded its size limit.",
        ErrorCode::Timeout => "The usage engine did not respond in time.",
        ErrorCode::CommandFailed
        | ErrorCode::MergeInvalidInput
        | ErrorCode::MergeInvalidJson
        | ErrorCode::MergeSelfMerge
        | ErrorCode::MergeStoreFailed
        | ErrorCode::PreviewStale
        | ErrorCode::ProjectGroupsStale => "The source control command could not be completed.",
    }
}

#[cfg(test)]
pub(crate) mod tests;
