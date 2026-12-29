//! How the web server, the CLI and the MCP server talk to the engine of this machine.
//!
//! The rendezvous file is read again for each request, so a client follows an engine that was started again. A client of
//! one engine keeps to that one. To give up on a request is to drop its future.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_domain::json_input;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::{Method, RequestBuilder, Response};
use serde_json::Value;
use tokio::time::{Instant, timeout_at};

use crate::changes::Changes;
use crate::command::Command;
use crate::document::Document;
use crate::envelope::{CancellationResult, CommandRequest, CommandResult, ErrorResponse};
use crate::error::{ContractError, ControlError, ErrorCode, ErrorPayload, Operation, Refusal};
use crate::event::{Event, Payload};
use crate::execution::{Completed, CompletionError, Execution};
use crate::identity::{CommandId, EventId, InstanceId, TargetId};
use crate::javascript::decoded;
use crate::rendezvous::{Rendezvous, RendezvousError};
use crate::status::Status;
use crate::stream::EventStream;
use crate::{PROTOCOL_VERSION, bounds};

/// The header that names the version of the protocol, in a request.
pub const PROTOCOL_HEADER: &str = "x-ai-usage-protocol-version";
const JSON: &str = "application/json";
const EVENT_STREAM: &str = "text/event-stream";
const LAST_EVENT_ID: &str = "last-event-id";

/// How long a client waits.
#[derive(Clone, Copy, Debug)]
pub struct Timing {
    /// For the whole of a request, from the rendezvous file to the last byte of the answer. For the stream of events, up
    /// to its first status.
    pub request: Duration,
    /// For the next byte of the stream of events. An engine sends a heartbeat more often than this.
    pub event_idle: Duration,
    /// Before it connects again.
    pub reconnect: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            request: Duration::from_secs(15),
            event_idle: Duration::from_secs(15),
            reconnect: Duration::from_millis(250),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Client {
    http: reqwest::Client,
    address: Address,
    timing: Timing,
    submission: Option<Arc<AtomicBool>>,
}

/// Where a client learns how to reach the engine.
#[derive(Clone, Debug)]
enum Address {
    /// From the file, for each request.
    File { path: PathBuf, target: TargetId },
    /// It was told once.
    Engine(Rendezvous),
}

struct Exchange<'a> {
    operation: Operation,
    method: Method,
    path: &'a str,
    body: Option<String>,
    largest: usize,
}

impl Client {
    /// A client of the engine that serves these paths. It refuses the engine of another store or installation.
    pub fn of(paths: &RuntimePaths) -> Result<Self, ControlError> {
        Self::new(&paths.rendezvous, TargetId::of(paths))
    }

    pub fn new(rendezvous: &Path, target: TargetId) -> Result<Self, ControlError> {
        Self::at(Address::File {
            path: rendezvous.to_path_buf(),
            target,
        })
    }

    /// A client of this one engine. When another one takes its place, a request fails and does not reach that one.
    pub fn of_engine(rendezvous: Rendezvous) -> Result<Self, ControlError> {
        Self::at(Address::Engine(rendezvous))
    }

    fn at(address: Address) -> Result<Self, ControlError> {
        let builder = reqwest::Client::builder();
        #[cfg(feature = "tls")]
        let builder = builder.tls_certs_only([]);
        // The token goes to this machine only: no proxy of the environment sees it, and no answer sends it elsewhere.
        // A connection serves one request, since the next one may find another engine behind the same port.
        let http = builder
            .no_proxy()
            .redirect(Policy::none())
            .pool_max_idle_per_host(0)
            .build()
            .map_err(|_| ControlError::known(ErrorCode::TransportFailed, Operation::Status))?;
        Ok(Self {
            http,
            address,
            timing: Timing::default(),
            submission: None,
        })
    }

    #[must_use]
    pub fn with_timing(self, timing: Timing) -> Self {
        Self { timing, ..self }
    }

    pub async fn status(&self) -> Result<Status, ControlError> {
        let operation = Operation::Status;
        let exchange = Exchange {
            operation,
            method: Method::GET,
            path: "/v1/status",
            body: None,
            largest: bounds::STATUS,
        };
        let (instance_id, value) = self.exchange(exchange).await?;
        let status = document::<Status>(&value, operation, "Usage engine status response is invalid.")?;
        if *status.instance_id() != instance_id {
            return Err(ControlError::invalid(
                operation,
                "Usage engine status and rendezvous identities differ.",
            ));
        }
        Ok(status)
    }

    /// Like [`Self::complete`], but also tells whether the POST was attempted on error.
    /// The events connection can fail before that point. Only this call observes its own submission.
    pub async fn complete_with_submission(
        &self,
        execution: &Execution,
        cancelled: &tokio_util::sync::CancellationToken,
    ) -> Result<Completed, (CompletionError, bool)> {
        let submitted = Arc::new(AtomicBool::new(false));
        let client = Self {
            submission: Some(submitted.clone()),
            ..self.clone()
        };
        client
            .complete(execution, cancelled)
            .await
            .map_err(|error| (error, submitted.load(Ordering::Relaxed)))
    }

    /// Sends a command and says whether the engine took it. A command that this protocol cannot carry is refused with
    /// [`ErrorCode::CommandRejected`] and what is wrong in it, and nothing is sent.
    pub async fn execute(&self, command: &Command, command_id: &CommandId) -> Result<CommandResult, ControlError> {
        let operation = Operation::Command;
        let body = command
            .as_read()
            .and_then(|command| {
                let command_id = command_id.clone();
                CommandRequest { command, command_id }.to_json()
            })
            .map_err(|error| ControlError::new(ErrorCode::CommandRejected, operation, error.to_string()))?;
        let exchange = Exchange {
            operation,
            method: Method::POST,
            path: "/v1/commands",
            body: Some(body),
            largest: bounds::COMMAND_RESULT,
        };
        let (instance_id, value) = self.exchange(exchange).await?;
        let result = document::<CommandResult>(&value, operation, "Usage engine command response is invalid.")?;
        if result.instance_id != instance_id || result.command_id != *command_id {
            return Err(ControlError::invalid(
                operation,
                "Usage engine command response identity is invalid.",
            ));
        }
        Ok(CommandResult {
            admission: result.admission.map_err(ErrorPayload::with_known_message),
            ..result
        })
    }

    /// Asks the engine to stop a command. How the command then ends comes with an event, as always.
    pub async fn cancel(&self, command_id: &CommandId) -> Result<CancellationResult, ControlError> {
        let operation = Operation::Command;
        let exchange = Exchange {
            operation,
            method: Method::DELETE,
            path: &format!("/v1/commands/{command_id}"),
            body: None,
            largest: bounds::COMMAND_RESULT,
        };
        let (instance_id, value) = self.exchange(exchange).await?;
        let invalid = "Usage engine cancellation response is invalid.";
        let result = document::<CancellationResult>(&value, operation, invalid)?;
        if result.instance_id != instance_id || result.command_id != *command_id {
            return Err(ControlError::invalid(
                operation,
                "Usage engine cancellation response identity is invalid.",
            ));
        }
        Ok(result)
    }

    /// What the engine tells from now on, across its restarts.
    pub fn changes(&self) -> Changes {
        Changes::new(self.clone())
    }

    pub(crate) fn timing(&self) -> Timing {
        self.timing
    }

    /// Opens the stream of events after `last_event_id`, and gives it with the status it starts with.
    pub(crate) async fn events(
        &self,
        instance_id: &InstanceId,
        last_event_id: Option<&EventId>,
        oldest_generation: u64,
    ) -> Result<(EventStream, Event), ControlError> {
        let operation = Operation::Events;
        let deadline = Instant::now() + self.timing.request;
        let rendezvous = self.rendezvous(operation, deadline).await?;
        if rendezvous.instance_id != *instance_id {
            return Err(ControlError::new(
                ErrorCode::EngineUnavailable,
                operation,
                "Usage engine instance changed before event connection.",
            ));
        }
        let mut request = self
            .request(&rendezvous, Method::GET, "/v1/events", operation)?
            .header(ACCEPT, EVENT_STREAM);
        if let Some(last) = last_event_id {
            request = request.header(LAST_EVENT_ID, last.as_str());
        }
        let opened = async {
            let response = send(request, operation).await?;
            if !has_media_type(&response, EVENT_STREAM) {
                return Err(ControlError::invalid(
                    operation,
                    "Usage engine event stream has the wrong media type.",
                ));
            }
            let mut stream = EventStream::new(response, self.timing.event_idle);
            let first = stream.next().await?.ok_or_else(|| {
                ControlError::invalid(operation, "Usage engine event stream ended before its status snapshot.")
            })?;
            let Payload::Status(status) = &first.payload else {
                return Err(ControlError::invalid(
                    operation,
                    "Usage engine event stream must begin with an authoritative status.",
                ));
            };
            if status.generation < oldest_generation {
                return Err(ControlError::invalid(
                    operation,
                    "Usage engine event stream began with a stale status.",
                ));
            }
            Ok((stream, first))
        };
        before(deadline, operation, "Usage engine request timed out.", opened).await
    }

    async fn exchange(&self, exchange: Exchange<'_>) -> Result<(InstanceId, Value), ControlError> {
        let Exchange {
            operation,
            method,
            path,
            body,
            largest,
        } = exchange;
        let deadline = Instant::now() + self.timing.request;
        let rendezvous = self.rendezvous(operation, deadline).await?;
        let submitting = method == Method::POST;
        let mut request = self.request(&rendezvous, method, path, operation)?.header(ACCEPT, JSON);
        if let Some(body) = body {
            request = request.header(CONTENT_TYPE, JSON).body(body);
        }
        let answered = async {
            if submitting && let Some(flag) = &self.submission {
                flag.store(true, Ordering::Relaxed);
            }
            let response = send(request, operation).await?;
            if !has_media_type(&response, JSON) {
                return Err(ControlError::invalid(
                    operation,
                    "Usage engine response has the wrong media type.",
                ));
            }
            read_json(response, largest, operation).await
        };
        let value = before(deadline, operation, "Usage engine request timed out.", answered).await?;
        Ok((rendezvous.instance_id, value))
    }

    fn request(
        &self,
        rendezvous: &Rendezvous,
        method: Method,
        path: &str,
        operation: Operation,
    ) -> Result<RequestBuilder, ControlError> {
        let mut authorization = HeaderValue::from_str(&format!("Bearer {}", rendezvous.token.reveal()))
            .map_err(|_| ControlError::known(ErrorCode::EngineUnavailable, operation))?;
        authorization.set_sensitive(true);
        Ok(self
            .http
            .request(method, format!("{}{path}", rendezvous.origin()))
            .header(AUTHORIZATION, authorization)
            .header(PROTOCOL_HEADER, PROTOCOL_VERSION))
    }

    async fn rendezvous(&self, operation: Operation, deadline: Instant) -> Result<Rendezvous, ControlError> {
        let (path, target) = match &self.address {
            Address::Engine(rendezvous) => return Ok(rendezvous.clone()),
            Address::File { path, target } => (path.clone(), target.clone()),
        };
        // It may wait for an engine that is just writing the file.
        let loading = tokio::task::spawn_blocking(move || Rendezvous::load(&path, &target));
        let loaded = async {
            let unavailable = || ControlError::known(ErrorCode::EngineUnavailable, operation);
            loading.await.map_err(|_| unavailable())?.map_err(|error| match error {
                RendezvousError::AnotherTarget => ControlError::known(ErrorCode::ProtocolMismatch, operation),
                RendezvousError::Refused(refused) if refused.reason() == Refusal::ProtocolMismatch => {
                    ControlError::known(ErrorCode::ProtocolMismatch, operation)
                }
                RendezvousError::Absent
                | RendezvousError::UnsafeDirectory
                | RendezvousError::UnsafeFile
                | RendezvousError::WrongSize
                | RendezvousError::Changed
                | RendezvousError::NotText
                | RendezvousError::NotJson
                | RendezvousError::Refused(_)
                | RendezvousError::Io(_) => unavailable(),
            })
        };
        let late = "Usage engine rendezvous resolution timed out.";
        before(deadline, operation, late, loaded).await
    }
}

async fn before<T>(
    deadline: Instant,
    operation: Operation,
    late: &'static str,
    work: impl Future<Output = Result<T, ControlError>>,
) -> Result<T, ControlError> {
    match timeout_at(deadline, work).await {
        Ok(outcome) => outcome,
        Err(_) => Err(ControlError::new(ErrorCode::Timeout, operation, late)),
    }
}

/// Reads a document the engine sent. Only that it is of another version is told apart from what else may be wrong.
pub(crate) fn document<D: Document>(
    value: &Value,
    operation: Operation,
    invalid: &'static str,
) -> Result<D, ControlError> {
    D::read(value).map_err(|error: ContractError| match error.reason() {
        Refusal::ProtocolMismatch => ControlError::known(ErrorCode::ProtocolMismatch, operation),
        Refusal::InvalidContract => ControlError::invalid(operation, invalid),
    })
}

/// What a connection fails with may name an address or a header, so nothing of it is kept.
async fn send(request: RequestBuilder, operation: Operation) -> Result<Response, ControlError> {
    let transport_failed = || ControlError::known(ErrorCode::TransportFailed, operation);
    let response = request.send().await.map_err(|_| transport_failed())?;
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let code = match status.as_u16() {
        // An engine never sends a client elsewhere.
        301 | 302 | 303 | 307 | 308 => ErrorCode::TransportFailed,
        401 | 403 => ErrorCode::AuthenticationFailed,
        409 | 429 | 503 => ErrorCode::EngineBusy,
        413 => ErrorCode::RequestTooLarge,
        426 => ErrorCode::ProtocolMismatch,
        _ if has_media_type(&response, JSON) => {
            let value = read_json(response, bounds::ERROR_RESPONSE, operation).await?;
            let invalid = "Usage engine error response is invalid.";
            document::<ErrorResponse>(&value, operation, invalid)?.error.code
        }
        _ => {
            return Err(ControlError::new(
                ErrorCode::EngineUnavailable,
                operation,
                "Usage engine request failed.",
            ));
        }
    };
    Err(ControlError::known(code, operation))
}

fn has_media_type(response: &Response, expected: &str) -> bool {
    let media_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    media_type
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case(expected))
}

async fn read_json(mut response: Response, largest: usize, operation: Operation) -> Result<Value, ControlError> {
    let too_large = || ControlError::known(ErrorCode::ResponseTooLarge, operation);
    let announced = response
        .content_length()
        .and_then(|length| usize::try_from(length).ok());
    if announced.is_some_and(|length| length > largest) {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| ControlError::known(ErrorCode::TransportFailed, operation))?
    {
        if bytes.len() + chunk.len() > largest {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    let text =
        decoded(bytes).ok_or_else(|| ControlError::invalid(operation, "Usage engine response is not valid UTF-8."))?;
    json_input::from_str(&text)
        .map_err(|_| ControlError::invalid(operation, "Usage engine response is not valid JSON."))
}
