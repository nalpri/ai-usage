//! One request for an operation, from its body to its answer.

use std::error::Error;
use std::marker::PhantomData;

use ai_usage_contract::answer::{Unwritten, to_json};
use ai_usage_contract::operation::{Access, MAXIMUM_BODY_BYTES, Operation};
use ai_usage_contract::refusal::Refusal;
use ai_usage_contract::request::{Issue, Request as _};
use ai_usage_platform::event_log::{Execution, Outcome};
use axum::body::{Body, Bytes, HttpBody as _};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, Method, Uri};
use axum::response::Response;
use futures_util::StreamExt as _;
use serde_json::Value;

use crate::idle::ClientConnection;
use crate::listener::{Application, answered, refused, rejected, wrong_method};
use crate::output::tell_failure;
use crate::services::Services;
use crate::trust;
use crate::{events, json_body};

/// A longer URL is refused. No operation reads anything from it.
const MAXIMUM_URL_BYTES: usize = 16 * 1024;

/// How an operation is answered. Every operation of the contract needs one: the routes ask for it.
pub(crate) trait Answer<O: Operation> {
    fn answer(&self, request: O::Request) -> impl Future<Output = Result<Encoded<O>, Failure>> + Send;
}

/// An answer as it is sent. A large one takes long to write, so whoever reads the store for it writes it too, and not the
/// threads that serve every request.
pub(crate) struct Encoded<O> {
    json: Vec<u8>,
    operation: PhantomData<fn() -> O>,
}

impl<O: Operation> Encoded<O> {
    pub(crate) fn of(answer: &O::Answer) -> Result<Self, Failure> {
        if O::MAXIMUM_ANSWER_BYTES < MAXIMUM_BODY_BYTES {
            return Self::within(answer, O::MAXIMUM_ANSWER_BYTES)
                .map_err(|error| Failure::new(Refusal::invalid_answer(), error));
        }
        Self::within(answer, MAXIMUM_BODY_BYTES).map_err(|error| match error {
            Unwritten::TooLarge(_) => Failure::too_large_to_send(error),
            Unwritten::Json(error) => Failure::new(Refusal::invalid_answer(), error),
        })
    }

    /// For an operation that has more to say about its size than the limit.
    pub(crate) fn within(answer: &O::Answer, maximum: usize) -> Result<Self, Unwritten> {
        Ok(Self {
            json: to_json(answer, maximum)?,
            operation: PhantomData,
        })
    }

    pub(crate) const fn len(&self) -> usize {
        self.json.len()
    }
}

/// A refusal, and what the client is not told.
#[derive(Debug)]
pub(crate) struct Failure {
    refused_by: Stopped,
    cause: Option<Box<dyn Error + Send + Sync>>,
}

impl Failure {
    pub(crate) fn new(refusal: Refusal, cause: impl Into<Box<dyn Error + Send + Sync>>) -> Self {
        Self {
            refused_by: Stopped::ByOperation(refusal),
            cause: Some(cause.into()),
        }
    }

    /// For an answer past [`MAXIMUM_BODY_BYTES`], whatever its operation allows.
    pub(crate) fn too_large_to_send(cause: impl Into<Box<dyn Error + Send + Sync>>) -> Self {
        Self {
            refused_by: Stopped::ByListener(Refusal::answer_too_large()),
            cause: Some(cause.into()),
        }
    }
}

impl Failure {
    /// Says why on the output of the server, unless this was to be expected. The client learns no more than a code.
    pub(crate) fn tell(&self, operation: &str) {
        let (Stopped::ByListener(refusal) | Stopped::ByOperation(refusal)) = &self.refused_by;
        if let Some(cause) = self.cause.as_ref().filter(|_| !refusal.is_expected()) {
            tell_failure(operation, &told(cause.as_ref()));
        }
    }

    /// An answer that is too large to be sent is one all the same.
    fn end(&self, event: Execution) {
        match &self.refused_by {
            Stopped::ByListener(_) => event.end(Outcome::Success, None),
            Stopped::ByOperation(refusal) => events::refused(event, refusal, self.cause.as_deref()),
        }
    }
}

impl From<Refusal> for Failure {
    fn from(refusal: Refusal) -> Self {
        Self {
            refused_by: Stopped::ByOperation(refusal),
            cause: None,
        }
    }
}

/// The route of one operation. Whether the request may be trusted was checked before.
pub(crate) async fn serve<O: Operation>(
    State(application): State<Application>,
    ConnectInfo(connection): ConnectInfo<ClientConnection>,
    request: Request,
) -> Response
where
    Services: Answer<O>,
{
    if request.method() != Method::POST {
        return wrong_method(&Refusal::method_not_allowed(), "POST");
    }
    let input = match read_input::<O>(&application, request).await {
        Ok(input) => input,
        Err(stopped) => return stopped.response(),
    };
    // Whatever changes something may have to wait for the engine, or for another program that has the same files.
    let _held = (O::ACCESS == Access::Mutation).then(|| connection.hold());
    // When the client leaves, nobody ends it, and it tells that.
    let event = events::begin::<O>(application.services.log());
    let read = if input.is_cut {
        let message = "Expected texts without half of a character, which the engine would take for another text";
        Err(vec![Issue::of_whole(message)])
    } else {
        O::Request::decode(input.value)
    };
    let answer = match read {
        Ok(request) => application.services.answer(request).await,
        Err(issues) => Err(Refusal::invalid_request(issues).into()),
    };
    match answer {
        Ok(answer) => {
            event.end(Outcome::Success, None);
            answered(answer.json)
        }
        Err(failure) => {
            failure.end(event);
            failure.tell(O::ID);
            failure.refused_by.response()
        }
    }
}

/// Who refused a request. The two do not write their headers alike.
#[derive(Debug)]
enum Stopped {
    ByListener(Refusal),
    ByOperation(Refusal),
}

impl Stopped {
    fn response(&self) -> Response {
        match self {
            Self::ByListener(refusal) => rejected(refusal),
            Self::ByOperation(refusal) => refused(refusal),
        }
    }
}

/// What a request asks, which is not known to be a question of its operation yet.
struct Input {
    /// Whether it may not be acted on, because half of a character is in it.
    is_cut: bool,
    value: Value,
}

async fn read_input<O: Operation>(application: &Application, request: Request) -> Result<Input, Stopped> {
    let headers = request.headers();
    let is_proven = match O::ACCESS {
        Access::Query => is_not_a_form(headers),
        Access::Mutation => is_not_a_form(headers) && trust::is_from_own_page(headers, &application.origin),
    };
    if !is_proven {
        return Err(Stopped::ByListener(Refusal::unverified_origin()));
    }
    if is_url_too_long(application, request.uri()) {
        return Err(Stopped::ByListener(Refusal::url_too_large()));
    }
    let is_json = content_type(headers).is_some_and(|content_type| content_type == "application/json");
    let body = match read_body(request.into_body(), MAXIMUM_BODY_BYTES).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(Stopped::ByListener(Refusal::body_too_large())),
        Err(Unread::Broken) => return Err(Stopped::ByOperation(Refusal::malformed_body())),
    };
    if !is_json {
        return Err(Stopped::ByOperation(Refusal::malformed_body()));
    }
    let value = if json_body::is_empty(&body) {
        Value::Null
    } else {
        json_body::read(&body).map_err(|_| Stopped::ByOperation(Refusal::malformed_body()))?
    };
    let is_cut = O::ACTS_ON_NAMES && json_body::is_cut(&body);
    Ok(Input { is_cut, value })
}

/// A page of another site can send a form, or a body without a type, and no browser asks this server first. An `Origin`
/// was checked with the rest of the request, so only one that is missing is left to refuse here.
pub(crate) fn is_not_a_form(headers: &HeaderMap) -> bool {
    headers.contains_key("origin")
        || content_type(headers).is_some_and(|content_type| {
            !matches!(
                content_type.as_str(),
                "" | "application/x-www-form-urlencoded" | "multipart/form-data" | "text/plain"
            )
        })
}

pub(crate) fn is_url_too_long(application: &Application, target: &Uri) -> bool {
    let target = target.path_and_query().map_or(0, |target| target.as_str().len());
    application.origin.len() + target > MAXIMUM_URL_BYTES
}

/// Without its parameters.
pub(crate) fn content_type(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(CONTENT_TYPE)?.to_str().ok()?;
    let essence = value.split(';').next().unwrap_or_default();
    Some(essence.trim().to_ascii_lowercase())
}

/// Why there is no body.
pub(crate) enum Unread {
    /// The client left, or broke the framing of its request.
    Broken,
    TooLarge,
}

pub(crate) async fn read_body(body: Body, maximum: usize) -> Result<Bytes, Unread> {
    let announced = body.size_hint().lower();
    if usize::try_from(announced).map_or(true, |announced| announced > maximum) {
        return Err(Unread::TooLarge);
    }
    let mut read = Vec::new();
    let mut chunks = body.into_data_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|_| Unread::Broken)?;
        if read.len() + chunk.len() > maximum {
            return Err(Unread::TooLarge);
        }
        read.extend_from_slice(&chunk);
    }
    Ok(read.into())
}

/// An error with what it comes from: the outer one alone seldom says why.
fn told(error: &(dyn Error + 'static)) -> String {
    let mut told = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let cause_told = cause.to_string();
        // Many errors repeat the one they come from.
        if !told.ends_with(&cause_told) {
            told = format!("{told}: {cause_told}");
        }
        source = cause.source();
    }
    told
}
