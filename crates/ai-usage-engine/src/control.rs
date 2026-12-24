//! The control server: what a client may ask over HTTP, on 127.0.0.1 alone, and only with the token of this engine.

mod connections;
mod events;
#[cfg(test)]
mod tests;

use std::io;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_control::bounds;
use ai_usage_control::client::PROTOCOL_HEADER;
use ai_usage_control::document::Document;
use ai_usage_control::envelope::{CancellationResult, CommandRequest, CommandResult, ErrorResponse};
use ai_usage_control::error::{ErrorCode, ErrorPayload};
use ai_usage_control::identity::{CommandId, InstanceId};
use ai_usage_control::token::Token;
use axum::body::Body;
use axum::extract::Request;
use axum::http::uri::Scheme;
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::response::Response;
use futures_util::StreamExt as _;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::task::{JoinError, JoinHandle};
use tokio_util::sync::CancellationToken;

use crate::board::{Board, NoStream};
use crate::commands::Commands;

/// How long a client may take to send its command.
const REQUEST: Duration = Duration::from_secs(5);
/// How long the open requests may take when the engine stops.
const CLOSING: Duration = Duration::from_secs(2);
const FOLLOWERS: usize = 64;
/// What is read of a command that is too large, so that its client gets the refusal and no broken connection.
const LARGEST_IGNORED: usize = 1024 * 1024;

const LONGEST_COMMAND: u64 = bounds::COMMAND as u64;

const ADDRESS: &str = "127.0.0.1";
const JSON: &str = "application/json";
const COMMANDS: &str = "/v1/commands";

/// What the server answers from.
pub(crate) struct Control {
    board: Arc<Board>,
    commands: Arc<Commands>,
    followers: Arc<Semaphore>,
    instance_id: InstanceId,
    token: Token,
}

pub(crate) struct ControlServer {
    port: u16,
    closing: CancellationToken,
    serving: JoinHandle<()>,
}

impl ControlServer {
    /// Begins to answer. The host picks the port for 0.
    pub(crate) async fn start(port: u16, control: Control) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let port = listener.local_addr()?.port();
        let closing = CancellationToken::new();
        let serving = connections::serve(listener, Arc::new(control), closing.clone());
        Ok(Self {
            port,
            closing,
            serving: tokio::spawn(serving),
        })
    }

    pub(crate) fn port(&self) -> u16 {
        self.port
    }

    /// Takes no more requests, and waits a moment for the open ones. The streams end with the board.
    pub(crate) async fn stop(self) -> Result<(), JoinError> {
        self.closing.cancel();
        let mut serving = self.serving;
        let Ok(served) = tokio::time::timeout(CLOSING, &mut serving).await else {
            // A client that does not read its answer cannot keep the engine from stopping.
            serving.abort();
            return Ok(());
        };
        served
    }
}

/// A request that is refused.
struct Refused(StatusCode, ErrorPayload);

impl Refused {
    fn because(status: StatusCode, code: ErrorCode, message: &str) -> Self {
        let message = message.to_owned();
        Self(status, ErrorPayload { code, message })
    }

    fn command(status: StatusCode, message: &str) -> Self {
        Self::because(status, ErrorCode::CommandRejected, message)
    }

    fn unavailable(message: &str) -> Self {
        Self::because(StatusCode::SERVICE_UNAVAILABLE, ErrorCode::EngineUnavailable, message)
    }
}

impl Control {
    pub(crate) fn new(token: Token, instance_id: InstanceId, board: Arc<Board>, commands: Arc<Commands>) -> Self {
        Self {
            board,
            commands,
            followers: Arc::new(Semaphore::new(FOLLOWERS)),
            instance_id,
            token,
        }
    }

    async fn respond(&self, is_local: bool, request: Request) -> Response {
        let answer = self.answer(is_local, request).await;
        answer.unwrap_or_else(|Refused(status, error)| {
            // The engine names itself to nobody it refuses.
            let refusal = ErrorResponse {
                error,
                instance_id: None,
            };
            document(status, &refusal)
        })
    }

    async fn answer(&self, is_local: bool, request: Request) -> Result<Response, Refused> {
        self.authorize(is_local, request.uri(), request.headers())?;
        if self.board.is_broken() {
            return Err(Refused::unavailable("Usage engine is unavailable."));
        }
        let path = request.uri().path().to_owned();
        let one_command = path
            .strip_prefix(COMMANDS)
            .and_then(|rest| rest.strip_prefix('/'))
            .filter(|id| !id.is_empty() && !id.contains('/'));
        match (path.as_str(), one_command) {
            ("/v1/status", _) if request.method() == Method::GET => Ok(document(StatusCode::OK, &self.board.status())),
            ("/v1/events", _) => self.follow(&request),
            (COMMANDS, _) if request.method() == Method::POST => self.command(request).await,
            (_, Some(id)) if request.method() == Method::DELETE => self.cancel(id, request.body()),
            ("/v1/status" | COMMANDS, _) | (_, Some(_)) => Ok(empty(StatusCode::METHOD_NOT_ALLOWED)),
            _ => Ok(empty(StatusCode::NOT_FOUND)),
        }
    }

    /// A page in a browser can reach this port under a name of its own. Its host gives it away.
    fn authorize(&self, is_local: bool, uri: &Uri, headers: &HeaderMap) -> Result<(), Refused> {
        let host = only(headers, header::HOST.as_str());
        // A whole address in the request says the same as the host beside it.
        let is_http = uri.scheme().is_none_or(|scheme| *scheme == Scheme::HTTP);
        let is_same = uri.authority().is_none_or(|authority| host == Some(authority.as_str()));
        let is_here = is_same && host.and_then(host_of) == Some(ADDRESS);
        if !(is_local && is_http && is_here) {
            return Err(Refused::because(
                StatusCode::FORBIDDEN,
                ErrorCode::AuthenticationFailed,
                "Usage engine request origin is not permitted.",
            ));
        }
        let version = only(headers, PROTOCOL_HEADER);
        if version != Some(ai_usage_control::PROTOCOL_VERSION.to_string().as_str()) {
            return Err(Refused(
                StatusCode::UPGRADE_REQUIRED,
                ErrorCode::ProtocolMismatch.into(),
            ));
        }
        let presented = only(headers, header::AUTHORIZATION.as_str()).and_then(|value| value.strip_prefix("Bearer "));
        if presented.is_some_and(|presented| self.token.is(presented)) {
            Ok(())
        } else {
            Err(Refused(
                StatusCode::UNAUTHORIZED,
                ErrorCode::AuthenticationFailed.into(),
            ))
        }
    }

    fn follow(&self, request: &Request) -> Result<Response, Refused> {
        let is_stream = media_type(request.headers(), &header::ACCEPT) == events::MEDIA_TYPE;
        if request.method() != Method::GET || !is_stream {
            return Ok(empty(StatusCode::NOT_ACCEPTABLE));
        }
        let Ok(place) = Arc::clone(&self.followers).try_acquire_owned() else {
            return Err(Refused::because(
                StatusCode::SERVICE_UNAVAILABLE,
                ErrorCode::EngineBusy,
                "Usage engine event subscriber capacity is full.",
            ));
        };
        let last_seen = request.headers().get("last-event-id");
        // What is no text is no cursor either.
        let last_seen = last_seen.map(|value| value.to_str().unwrap_or_default());
        match self.board.follow(last_seen) {
            Ok(following) => Ok(events::respond(following, place)),
            Err(NoStream::Closed) => Err(Refused::unavailable("Usage engine is stopping.")),
            Err(NoStream::Broken) => Err(Refused::unavailable("Usage engine is unavailable.")),
        }
    }

    fn cancel(&self, id: &str, body: &Body) -> Result<Response, Refused> {
        if !axum::body::HttpBody::is_end_stream(body) {
            let message = "Usage engine cancellation must not include a body.";
            return Err(Refused::command(StatusCode::BAD_REQUEST, message));
        }
        let command_id = CommandId::parse(id)
            .map_err(|_| Refused::command(StatusCode::BAD_REQUEST, "Usage engine cancellation is invalid."))?;
        let result = CancellationResult {
            disposition: self.commands.cancel(&command_id),
            command_id,
            instance_id: self.instance_id.clone(),
        };
        Ok(document(StatusCode::OK, &result))
    }

    async fn command(&self, request: Request) -> Result<Response, Refused> {
        if media_type(request.headers(), &header::CONTENT_TYPE) != JSON {
            let message = "Usage engine commands require JSON.";
            return Err(Refused::command(StatusCode::UNSUPPORTED_MEDIA_TYPE, message));
        }
        let body = request.into_body();
        if axum::body::HttpBody::size_hint(&body).lower() > LONGEST_COMMAND {
            // What the client still sends is read while it is answered, or it could miss the answer.
            tokio::spawn(tokio::time::timeout(REQUEST, read_body(body)));
            return Err(too_large());
        }
        let body = tokio::time::timeout(REQUEST, read_body(body)).await;
        let body = body.map_err(|_| Refused(StatusCode::REQUEST_TIMEOUT, ErrorCode::Timeout.into()))??;
        let invalid = || Refused::command(StatusCode::BAD_REQUEST, "Usage engine command is invalid.");
        let text = std::str::from_utf8(&body).map_err(|_| invalid())?;
        // A decoder of JavaScript leaves the mark out.
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        let command = CommandRequest::from_json(text).map_err(|_| invalid())?;
        let result = CommandResult {
            command_id: command.command_id.clone(),
            admission: self.commands.admit(command),
            instance_id: self.instance_id.clone(),
        };
        Ok(document(StatusCode::OK, &result))
    }
}

async fn read_body(body: Body) -> Result<Vec<u8>, Refused> {
    let mut chunks = body.into_data_stream();
    let mut read = Vec::new();
    let mut length = 0_usize;
    while let Some(chunk) = chunks.next().await {
        let chunk =
            chunk.map_err(|_| Refused::command(StatusCode::BAD_REQUEST, "Usage engine command body is invalid."))?;
        length = length.saturating_add(chunk.len());
        if length <= bounds::COMMAND {
            read.extend_from_slice(&chunk);
        } else if length > LARGEST_IGNORED {
            break;
        } else {
            read = Vec::new();
        }
    }
    if length > bounds::COMMAND {
        return Err(too_large());
    }
    Ok(read)
}

fn too_large() -> Refused {
    Refused::because(
        StatusCode::PAYLOAD_TOO_LARGE,
        ErrorCode::RequestTooLarge,
        "Usage engine command exceeds its byte limit.",
    )
}

/// A header that came once. Two of them are no value.
fn only<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn host_of(authority: &str) -> Option<&str> {
    match authority.split_once(':') {
        Some((host, port)) => port.bytes().all(|byte| byte.is_ascii_digit()).then_some(host),
        None => Some(authority),
    }
}

fn media_type(headers: &HeaderMap, name: &header::HeaderName) -> String {
    let value = only(headers, name.as_str()).unwrap_or_default();
    let media_type = value.split(';').next().unwrap_or_default();
    media_type.trim().to_ascii_lowercase()
}

fn document(status: StatusCode, document: &impl Document) -> Response {
    let Ok(body) = document.to_json() else {
        // What this engine says about itself is no document of the protocol.
        return empty(StatusCode::INTERNAL_SERVER_ERROR);
    };
    respond(status, JSON, "no-store", body.into())
}

fn empty(status: StatusCode) -> Response {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    response
}

fn respond(status: StatusCode, media_type: &'static str, caching: &'static str, body: Body) -> Response {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static(media_type));
    headers.insert(header::CACHE_CONTROL, header::HeaderValue::from_static(caching));
    response
}
