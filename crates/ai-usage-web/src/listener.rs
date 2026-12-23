//! The routes, and what holds for every request and every answer.

use std::sync::Arc;

use ai_usage_contract::openapi;
use ai_usage_contract::operation::{MAXIMUM_BODY_BYTES, path_of};
use ai_usage_contract::refusal::Refusal;
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::header::{
    ACCEPT_ENCODING, ALLOW, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_TYPE, REFERRER_POLICY, VARY,
    X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{any, get};
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::Predicate;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::operation::serve;
use crate::services::Services;
use crate::trust;

#[derive(Clone)]
pub(crate) struct Application {
    /// The origin of the pages of this server.
    pub(crate) origin: Arc<str>,
    pub(crate) services: Arc<Services>,
    description: Bytes,
}

/// Everything the server answers on `127.0.0.1:<port>`.
pub(crate) fn application(services: Services, port: u16) -> Router {
    let application = Application {
        origin: origin_of(port).into(),
        services: Arc::new(services),
        description: openapi::document().to_pretty_json().unwrap_or_default().into(),
    };
    let mut routes = Router::new().route(openapi::PATH, get(describe));
    macro_rules! serve_each {
        ($($namespace:ident :: $operation:ident),+ $(,)?) => {
            $(
                routes = routes.route(
                    &path_of::<ai_usage_contract::$namespace::$operation>(),
                    any(serve::<ai_usage_contract::$namespace::$operation>),
                );
            )+
        };
    }
    ai_usage_contract::for_each_operation!(serve_each);
    routes
        .fallback(async || rejected(&Refusal::unknown_operation()))
        .with_state(application)
        .layer(middleware::from_fn(require_trust))
        .layer(CompressionLayer::new().compress_when(IsText))
        .layer(middleware::from_fn(negotiate_encoding))
        .layer(SetResponseHeaderLayer::overriding(
            REFERRER_POLICY,
            HeaderValue::from_static("same-origin"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
}

/// As a browser writes it: without the port that `http` implies.
fn origin_of(port: u16) -> String {
    match port {
        80 => "http://127.0.0.1".to_owned(),
        _ => format!("http://127.0.0.1:{port}"),
    }
}

async fn describe(State(application): State<Application>) -> Response {
    answered(application.description)
}

async fn require_trust(request: Request, next: Next) -> Response {
    match trust::check(request.headers()) {
        Ok(()) => next.run(request).await,
        Err(refusal) => encoded(&refusal, "application/json;charset=utf-8"),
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
    let headers = response.headers_mut();
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if refusal.status() == StatusCode::METHOD_NOT_ALLOWED.as_u16() {
        headers.insert(ALLOW, HeaderValue::from_static("POST"));
    }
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
