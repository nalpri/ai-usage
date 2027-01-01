//! The routes, and what holds for every request and every answer.

use std::sync::Arc;

use ai_usage_contract::openapi;
use ai_usage_contract::operation::{MAXIMUM_BODY_BYTES, ROOT, path_of};
use ai_usage_contract::refusal::Refusal;
use ai_usage_contract::work_threads;
use ai_usage_platform::event_log::EventLog;
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::header::{
    ACCEPT_ENCODING, ALLOW, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_TYPE, REFERRER_POLICY, VARY,
    X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderValue, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{any, get};
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::Predicate;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::operation::serve;
use crate::pages::{Pages, ROOT_OF_BEFORE, is_of_api, is_within};
use crate::perf;
use crate::services::Services;
use crate::withheld::untrusted;
use crate::work_threads::Demo;
use crate::{file_import, file_transfer, source_control, trust};

/// `S` answers the operations.
pub(crate) struct Application<S = Services> {
    /// The origin of the pages of this server.
    pub(crate) origin: Arc<str>,
    pub(crate) services: Arc<S>,
    /// Is told of each request for an operation.
    pub(crate) log: EventLog,
}

impl<S> Application<S> {
    fn at(port: u16, services: S, log: EventLog) -> Self {
        Self {
            origin: origin_of(port).into(),
            services: Arc::new(services),
            log,
        }
    }
}

impl<S> Clone for Application<S> {
    fn clone(&self) -> Self {
        Self {
            origin: Arc::clone(&self.origin),
            services: Arc::clone(&self.services),
            log: self.log.clone(),
        }
    }
}

/// Everything the server answers on `127.0.0.1:<port>`. Without pages every path is one of the API.
pub(crate) fn application(services: Services, pages: Option<Pages>, port: u16) -> Router {
    let (is_measured, log) = (services.is_measured(), services.log().clone());
    guarded(operations(Application::at(port, services, log)), pages, is_measured)
}

/// The same for a demo. It has no services: nothing of the user can be read there, and no page of somebody else. Only the
/// operations of the tasks have synthetic answers.
pub(crate) fn demo(tasks: Demo, log: EventLog, pages: Option<Pages>, port: u16) -> Router {
    let routes = Router::new()
        .route(&path_of::<work_threads::List>(), any(serve::<work_threads::List, Demo>))
        .route(
            &path_of::<work_threads::Detail>(),
            any(serve::<work_threads::Detail, Demo>),
        )
        .route(
            &path_of::<work_threads::Command>(),
            any(serve::<work_threads::Command, Demo>),
        )
        .fallback(refuse_in_demo)
        .with_state(Application::at(port, tasks, log));
    guarded(routes, pages, false)
}

/// The pages and the description of the API beside these routes, and what holds for all of them.
fn guarded(routes: Router, pages: Option<Pages>, is_measured: bool) -> Router {
    let description = Bytes::from(openapi::document().to_pretty_json().unwrap_or_default());
    let description = get(async || answered(description))
        .fallback(async || wrong_method(&Refusal::description_is_read(), "GET, HEAD"));
    let pages = pages.map(Arc::new).map(|pages| (pages, is_measured));
    routes
        .route(openapi::PATH, description)
        .layer(middleware::from_fn(require_trust))
        .layer(CompressionLayer::new().compress_when(IsText))
        .layer(middleware::from_fn(negotiate_encoding))
        // Outside of what compresses: its files are compressed already.
        .layer(middleware::from_fn_with_state(pages, give_page))
        .layer(SetResponseHeaderLayer::overriding(
            REFERRER_POLICY,
            HeaderValue::from_static("same-origin"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
}

fn operations(application: Application) -> Router {
    let mut routes = Router::new();
    macro_rules! serve_each {
        ($($namespace:ident :: $operation:ident),+ $(,)?) => {
            $(
                routes = routes.route(
                    &path_of::<ai_usage_contract::$namespace::$operation>(),
                    any(serve::<ai_usage_contract::$namespace::$operation, Services>),
                );
            )+
        };
    }
    ai_usage_contract::for_each_operation!(serve_each);
    if application.services.is_measured() {
        routes = routes.route(perf::PATH, any(perf::serve));
    }
    routes
        .merge(file_import::routes())
        .merge(file_transfer::routes())
        .merge(source_control::routes())
        .fallback(async || rejected(&Refusal::unknown_operation()))
        .with_state(application)
}

/// No other operation is there in a demo, known or not. The current application says so without a word, as for a page that
/// does not exist.
async fn refuse_in_demo(uri: Uri) -> Response {
    let path = uri.path();
    if is_within(path, ROOT) || is_within(path, ROOT_OF_BEFORE) || OF_NO_OPERATION.contains(&path) {
        return (StatusCode::NOT_FOUND, [(CACHE_CONTROL, "no-store")]).into_response();
    }
    rejected(&Refusal::unknown_operation())
}

/// As a browser writes it: without the port that `http` implies.
fn origin_of(port: u16) -> String {
    match port {
        80 => "http://127.0.0.1".to_owned(),
        _ => format!("http://127.0.0.1:{port}"),
    }
}

/// What the pages ask for where the contract has no operation, with the words of the current application.
const OF_NO_OPERATION: [&str; 4] = [
    file_import::UPLOAD,
    file_transfer::DOWNLOAD,
    source_control::EVENTS,
    source_control::COMMAND,
];

async fn require_trust(request: Request, next: Next) -> Response {
    match trust::check(request.headers()) {
        Ok(()) => next.run(request).await,
        Err(refusal) if OF_NO_OPERATION.contains(&request.uri().path()) => untrusted(&refusal),
        Err(refusal) => encoded(&refusal, "application/json;charset=utf-8"),
    }
}

/// Whatever is no page goes on, and so does a request without trust, to be refused as every other.
async fn give_page(State(pages): State<Option<(Arc<Pages>, bool)>>, request: Request, next: Next) -> Response {
    match pages {
        Some((pages, is_measured))
            if !is_of_api(request.uri().path())
                && !(is_measured && request.uri().path() == perf::PATH)
                && trust::check(request.headers()).is_ok() =>
        {
            pages.answer(request).await
        }
        _ => next.run(request).await,
    }
}

/// What an operation answers.
pub(crate) fn answered(body: impl Into<Body>) -> Response {
    ([(CONTENT_TYPE, "application/json")], body.into()).into_response()
}

/// What an operation refuses. It may name each thing that is wrong with a request, and is held to the limit of answers.
pub(crate) fn refused(refusal: &Refusal) -> Response {
    let body = body_of(refusal);
    if body.len() > MAXIMUM_BODY_BYTES {
        return rejected(&Refusal::answer_too_large());
    }
    with_status(refusal, "application/json", body)
}

/// What never reached the operation, or came back from it and was withheld. No cache may answer with it later.
pub(crate) fn rejected(refusal: &Refusal) -> Response {
    let mut response = encoded(refusal, "application/json;charset=utf-8");
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub(crate) fn wrong_method(refusal: &Refusal, allowed: &'static str) -> Response {
    let mut response = rejected(refusal);
    response.headers_mut().insert(ALLOW, HeaderValue::from_static(allowed));
    response
}

fn encoded(refusal: &Refusal, content_type: &'static str) -> Response {
    with_status(refusal, content_type, body_of(refusal))
}

/// A refusal is made of texts, which always encode.
fn body_of(refusal: &Refusal) -> Vec<u8> {
    serde_json::to_vec(refusal).unwrap_or_default()
}

fn with_status(refusal: &Refusal, content_type: &'static str, body: Vec<u8>) -> Response {
    let status = StatusCode::from_u16(refusal.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, [(CONTENT_TYPE, content_type)], body).into_response()
}

/// What is worth compressing. Fonts and images already are.
#[derive(Clone, Copy)]
struct IsText;

impl Predicate for IsText {
    fn should_compress<B: axum::body::HttpBody>(&self, response: &axum::http::Response<B>) -> bool {
        const TYPES: [&str; 7] = [
            "application/javascript",
            "application/json",
            "image/svg+xml",
            "text/css",
            "text/html",
            "text/javascript",
            "text/plain",
        ];
        let content_type = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_ascii_lowercase();
        TYPES.iter().any(|known| content_type.starts_with(known))
    }
}

/// Settles the encoding before the layer that compresses: gzip when the client names it, else deflate, else none. That
/// layer would weigh them, refuse a client that wants neither, and say that an answer varies when it does not.
async fn negotiate_encoding(mut request: Request, next: Next) -> Response {
    let accepted = request
        .headers()
        .get(ACCEPT_ENCODING)
        .map(|value| String::from_utf8_lossy(value.as_bytes()).to_ascii_lowercase())
        .unwrap_or_default();
    let encoding = ["gzip", "deflate"]
        .into_iter()
        .find(|encoding| accepted.contains(encoding));
    match encoding {
        Some(encoding) => request
            .headers_mut()
            .insert(ACCEPT_ENCODING, HeaderValue::from_static(encoding)),
        None => request.headers_mut().remove(ACCEPT_ENCODING),
    };
    let mut response = next.run(request).await;
    if !response.headers().contains_key(CONTENT_ENCODING) {
        response.headers_mut().remove(VARY);
    }
    response
}
