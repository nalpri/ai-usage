//! What a request of a page is refused for, whatever it asks for, where it asks for no operation of the contract. The words
//! are those of the current application, whose pages read them.

use ai_usage_contract::refusal::Refusal;
use axum::body::Body;
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse as _, Response};
use serde_json::json;

pub(crate) enum Withheld {
    Body,
    /// What it asked with, and what it may ask with.
    Method(Method, &'static str),
    Origin,
    Url,
}

pub(crate) fn json_answer(status: StatusCode, body: impl Into<Body>) -> Response {
    (status, [(CONTENT_TYPE, "application/json;charset=utf-8")], body.into()).into_response()
}

pub(crate) fn withheld(why: &Withheld) -> Response {
    let (status, tag, message) = match why {
        Withheld::Body => (
            StatusCode::PAYLOAD_TOO_LARGE,
            "RequestTooLarge",
            "The request exceeded its byte limit.",
        ),
        // The one refusal that no page reads: the current application sends it as bytes of no type.
        Withheld::Method(asked, allowed) => {
            let message = format!("{asked} method not allowed");
            return (
                StatusCode::METHOD_NOT_ALLOWED,
                [(ALLOW, *allowed)],
                message.into_bytes(),
            )
                .into_response();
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
    ([(CACHE_CONTROL, "no-store")], failed(status, tag, message)).into_response()
}

/// For a request that is not to be trusted, before anybody looks at what it asks for.
pub(crate) fn untrusted(refusal: &Refusal) -> Response {
    let status = StatusCode::from_u16(refusal.status()).unwrap_or(StatusCode::FORBIDDEN);
    failed(status, refusal.code().as_str(), refusal.message())
}

pub(crate) fn failed(status: StatusCode, tag: &str, message: &str) -> Response {
    let error = json!({ "message": message, "tag": tag });
    json_answer(status, json!({ "error": error, "ok": false }).to_string())
}
