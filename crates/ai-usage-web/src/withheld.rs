//! What a request of a page is refused for, whatever it asks for, where it asks for no operation of the contract. The words
//! are those of the current application, whose pages read them.

use axum::body::Body;
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse as _, Response};
use serde_json::json;

pub(crate) enum Withheld {
    Body,
    Method(&'static str),
    Origin,
    Url,
}

pub(crate) fn json_answer(status: StatusCode, body: impl Into<Body>) -> Response {
    (status, [(CONTENT_TYPE, "application/json;charset=utf-8")], body.into()).into_response()
}

pub(crate) fn withheld(why: &Withheld) -> Response {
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
