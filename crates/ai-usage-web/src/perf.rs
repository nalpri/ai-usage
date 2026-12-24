//! What a benchmark reads of the work of the server. It is there only when `AI_USAGE_PERF` asks for it.

use ai_usage_contract::answer::to_json;
use ai_usage_contract::operation::MAXIMUM_BODY_BYTES;
use ai_usage_reports::sessions::SessionPerfReport;
use axum::Json;
use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse as _, Response};
use serde::Serialize;
use serde_json::json;

use crate::listener::Application;
use crate::trust;

pub(crate) const PATH: &str = "/__ai-usage/perf/session-query";

#[derive(Serialize)]
struct Report {
    hydration: Hydration,
    sqlite: SessionPerfReport,
}

/// What the pages carry with them of the answers. They are files here and carry nothing.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Hydration {
    families: Families,
    total_bytes: u32,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "kebab-case")]
struct Families {
    bootstrap: Carried,
    destination_current: Carried,
    destination_exact: Carried,
    other: Carried,
    overview: Carried,
    session_pages: Carried,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Carried {
    bytes: u32,
    query_count: u32,
}

/// `GET` reads what was measured, `DELETE` begins again.
pub(crate) async fn serve(State(application): State<Application>, method: Method, headers: HeaderMap) -> Response {
    let perf = application.services.sessions.perf();
    let mut response = match method {
        Method::GET => match perf.report() {
            Some(sqlite) => told(&Report {
                hydration: Hydration::default(),
                sqlite,
            }),
            None => StatusCode::NOT_FOUND.into_response(),
        },
        Method::DELETE if trust::is_from_own_page(&headers, &application.origin) => {
            perf.reset();
            StatusCode::NO_CONTENT.into_response()
        }
        Method::DELETE => {
            let refusal = json!({
                "ok": false,
                "error": { "tag": "CsrfRejected", "message": "The request origin could not be verified." },
            });
            (StatusCode::FORBIDDEN, Json(refusal)).into_response()
        }
        _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
    };
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn told(report: &Report) -> Response {
    match to_json(report, MAXIMUM_BODY_BYTES) {
        Ok(json) => ([(CONTENT_TYPE, "application/json; charset=utf-8")], json).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
