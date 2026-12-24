//! One request for an operation, from its body to its answer.

use std::error::Error;

use ai_usage_contract::answer::to_json;
use ai_usage_contract::operation::{Access, MAXIMUM_BODY_BYTES, Operation};
use ai_usage_contract::refusal::Refusal;
use ai_usage_contract::request::Request as _;
use axum::body::{Body, Bytes, HttpBody as _};
use axum::extract::{Request, State};
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, Method, Uri};
use axum::response::Response;
use futures_util::StreamExt as _;
use serde_json::Value;

use crate::json_body;
use crate::listener::{Application, answered, refused, rejected, wrong_method};
use crate::output::tell_failure;
use crate::services::Services;
use crate::trust;

/// A longer URL is refused. No operation reads anything from it.
const MAXIMUM_URL_BYTES: usize = 16 * 1024;

/// How an operation is answered. Every operation of the contract needs one: the routes ask for it.
pub(crate) trait Answer<O: Operation> {
    fn answer(&self, request: O::Request) -> impl Future<Output = Result<O::Answer, Failure>> + Send;
}

/// A refusal, and what the client is not told.
#[derive(Debug)]
pub(crate) struct Failure {
    refusal: Refusal,
    cause: Option<Box<dyn Error + Send + Sync>>,
}

impl Failure {
    pub(crate) fn new(refusal: Refusal, cause: impl Into<Box<dyn Error + Send + Sync>>) -> Self {
        Self {
            refusal,
            cause: Some(cause.into()),
        }
    }
}

impl From<Refusal> for Failure {
    fn from(refusal: Refusal) -> Self {
        Self { refusal, cause: None }
    }
}

/// The route of one operation. Whether the request may be trusted was checked before.
pub(crate) async fn serve<O: Operation>(State(application): State<Application>, request: Request) -> Response
where
    Services: Answer<O>,
{
    if request.method() != Method::POST {
        return wrong_method(&Refusal::method_not_allowed(), "POST");
    }
    let input = match read_request::<O>(&application, request).await {
        Ok(input) => input,
        Err(Stopped::ByListener(refusal)) => return rejected(&refusal),
        Err(Stopped::ByOperation(refusal)) => return refused(&refusal),
    };
    let answer = application.services.answer(input).await;
    match answer.and_then(|answer| encode::<O>(&answer)) {
        Ok(body) if body.len() > MAXIMUM_BODY_BYTES => {
            tell_failure(O::ID, &format!("its answer has {} bytes", body.len()));
            rejected(&Refusal::answer_too_large())
        }
        Ok(body) => answered(body),
        Err(Failure { refusal, cause }) => {
            if let Some(cause) = cause {
                tell_failure(O::ID, &told(cause.as_ref()));
            }
            refused(&refusal)
        }
    }
}

/// Who refused a request. The two do not write their headers alike.
enum Stopped {
    ByListener(Refusal),
    ByOperation(Refusal),
}

async fn read_request<O: Operation>(application: &Application, request: Request) -> Result<O::Request, Stopped> {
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
    let input = if json_body::is_empty(&body) {
        Value::Null
    } else {
        json_body::read(&body).map_err(|_| Stopped::ByOperation(Refusal::malformed_body()))?
    };
    O::Request::decode(input).map_err(|issues| Stopped::ByOperation(Refusal::invalid_request(issues)))
}

/// A page of another site can send a form, or a body without a type, and no browser asks this server first. An `Origin`
/// was checked with the rest of the request, so only one that is missing is left to refuse here.
fn is_not_a_form(headers: &HeaderMap) -> bool {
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

fn encode<O: Operation>(answer: &O::Answer) -> Result<Vec<u8>, Failure> {
    let body = to_json(answer).map_err(|error| Failure::new(Refusal::invalid_answer(), error))?;
    if body.len() > O::MAXIMUM_ANSWER_BYTES && O::MAXIMUM_ANSWER_BYTES < MAXIMUM_BODY_BYTES {
        let cause = format!("its answer has {} bytes", body.len());
        return Err(Failure::new(Refusal::invalid_answer(), cause));
    }
    Ok(body)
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
