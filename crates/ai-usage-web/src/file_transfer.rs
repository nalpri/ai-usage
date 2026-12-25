//! `/api/manual-merge/download`: the Sessions of this machine as a file, which another machine takes in.
//!
//! It is where the current application has it and answers the same, so the page uses its own client for it. It is no operation
//! of the contract: its answer is a file with a name, and larger than any answer of an operation may be.

use std::convert::Infallible;

use ai_usage_contract::refusal::Refusal;
use ai_usage_store::local_machine::LocalMachine;
use ai_usage_store::merge_bundle::{MergeBundle, local_merge_bundle};
use ai_usage_store::{StoreError, StoreErrorReason};
use axum::Router;
use axum::body::{Body, Bytes, HttpBody as _};
use axum::extract::{Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse as _, Response};
use axum::routing::any;
use futures_util::stream;
use serde_json::json;

use crate::listener::Application;
use crate::operation::{Failure, is_not_a_form, is_url_too_long};
use crate::trust;
use crate::withheld::{Withheld, json_answer, withheld};

pub(crate) const DOWNLOAD: &str = "/api/manual-merge/download";
/// No page takes a file with a longer name, and few systems do.
const MAX_NAME: usize = 255;

pub(crate) fn routes() -> Router<Application> {
    Router::new().route(DOWNLOAD, any(give))
}

async fn give(State(application): State<Application>, request: Request) -> Response {
    let headers = request.headers();
    if request.method() != Method::POST {
        return withheld(&Withheld::Method(request.method().clone(), "POST"));
    }
    if !(is_not_a_form(headers) && trust::is_from_own_page(headers, &application.origin)) {
        return withheld(&Withheld::Origin);
    }
    if is_url_too_long(&application, request.uri()) {
        return withheld(&Withheld::Url);
    }
    if !request.body().is_end_stream() {
        return failed(
            StatusCode::BAD_REQUEST,
            "unexpected-body",
            "Manual exports do not accept a request body.",
        );
    }
    let generated_at = format!("{:.3}", application.services.clock.now());
    let read = {
        let generated_at = generated_at.clone();
        let read = move |snapshot: &_| local_merge_bundle(snapshot, &generated_at);
        application.services.read_served(read).await
    };
    match read {
        Ok(Ok(bundle)) => {
            let name = name_of_file(&bundle.machine, &generated_at);
            if name.len() > MAX_NAME {
                Failure::new(Refusal::not_run(), "the name of the machine is too long for a file").tell(DOWNLOAD);
                return unavailable();
            }
            attached(bundle, &name)
        }
        Ok(Err(error)) => {
            let response = refused(&error);
            Failure::new(Refusal::not_run(), error).tell(DOWNLOAD);
            response
        }
        Err(failure) => {
            failure.tell(DOWNLOAD);
            unavailable()
        }
    }
}

fn attached(MergeBundle { pieces, bytes, .. }: MergeBundle, name: &str) -> Response {
    let headers = [
        (CACHE_CONTROL, "no-store".to_owned()),
        (CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
        (CONTENT_LENGTH, bytes.to_string()),
        (CONTENT_TYPE, "application/json; charset=utf-8".to_owned()),
    ];
    let pieces = pieces.into_iter().map(|piece| Ok::<_, Infallible>(Bytes::from(piece)));
    (headers, Body::from_stream(stream::iter(pieces))).into_response()
}

/// Letters, digits and signs that every system takes in the name of a file.
fn name_of_file(LocalMachine { id, label }: &LocalMachine, generated_at: &str) -> String {
    let machine = if label.is_empty() { id } else { label };
    let is_plain = |character: char| character.is_ascii_lowercase() || character.is_ascii_digit();
    let machine: Vec<String> = machine
        .to_lowercase()
        .split(|character| !is_plain(character))
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect();
    let machine = if machine.is_empty() {
        "machine".to_owned()
    } else {
        machine.join("-")
    };
    format!("ai-usage-{machine}-{}.json", generated_at.replace([':', '.'], "-"))
}

fn refused(error: &StoreError) -> Response {
    match error.reason() {
        StoreErrorReason::MigrationFailure | StoreErrorReason::SchemaTooNew | StoreErrorReason::SchemaTooOld => failed(
            StatusCode::CONFLICT,
            "incompatible-store",
            "Stored usage data is incompatible with this web application.",
        ),
        StoreErrorReason::Busy
        | StoreErrorReason::Corrupt
        | StoreErrorReason::InvalidInput
        | StoreErrorReason::MachineUnavailable
        | StoreErrorReason::PreviewStale
        | StoreErrorReason::PreviewUnavailable
        | StoreErrorReason::RevisionExpired
        | StoreErrorReason::RevisionUnavailable
        | StoreErrorReason::SelfImport
        | StoreErrorReason::StorageFailure
        | StoreErrorReason::StoreMissing => unavailable(),
    }
}

fn unavailable() -> Response {
    failed(
        StatusCode::SERVICE_UNAVAILABLE,
        "export-unavailable",
        "The manual export could not be created safely.",
    )
}

fn failed(status: StatusCode, reason: &str, message: &str) -> Response {
    let error = json!({ "message": message, "reason": reason, "tag": "ManualMergeTransportError" });
    json_answer(status, json!({ "error": error, "ok": false }).to_string())
}
