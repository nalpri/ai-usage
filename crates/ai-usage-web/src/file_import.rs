//! `/api/manual-merge/upload`: a file of another machine, which the engine previews and takes in, and an export of Cursor.
//!
//! It is where the current application has it and answers the same, so the page uses its own client for it. It is no
//! operation of the contract: its request is a file, and larger than any request of an operation may be.

use std::sync::Arc;

use ai_usage_contract::refusal::Refusal;
use ai_usage_control::bounds::PORTABLE_BYTES;
use ai_usage_control::client::Client;
use ai_usage_control::command::{Command, FileInput};
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::{Completed, CompletionError, Execution};
use ai_usage_control::identity::{ConfirmationToken, DocumentDigest};
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use axum::routing::any;
use serde_json::json;
use tokio_util::sync::CancellationToken;

use crate::idle::ClientConnection;
use crate::inbox::{Inbox, InboxError};
use crate::listener::Application;
use crate::operation::{Failure, Unread, content_type, is_not_a_form, is_url_too_long, read_body};
use crate::trust;
use crate::withheld::{Withheld, failed, json_answer, withheld};

pub(crate) const UPLOAD: &str = "/api/manual-merge/upload";

/// What a page wants with its file.
#[derive(Clone, Debug, Eq, PartialEq)]
enum Action {
    Confirm {
        confirmation_token: ConfirmationToken,
        document_digest: DocumentDigest,
    },
    ImportCursor,
    Preview,
}

/// How a refusal names what the person chose.
struct Words {
    document: &'static str,
    encoding: &'static str,
    operation: &'static str,
}

const MERGE: Words = Words {
    document: "usage merge file",
    encoding: "UTF-8 JSON",
    operation: "merge",
};
const CURSOR: Words = Words {
    document: "Cursor usage export",
    encoding: "UTF-8 CSV",
    operation: "Cursor import",
};

impl Action {
    const fn words(&self) -> &'static Words {
        match self {
            Self::Confirm { .. } | Self::Preview => &MERGE,
            Self::ImportCursor => &CURSOR,
        }
    }

    const fn content_type(&self) -> &'static str {
        match self {
            Self::Confirm { .. } | Self::Preview => "application/json",
            Self::ImportCursor => "text/csv",
        }
    }

    fn command(self, input: FileInput) -> Command {
        match self {
            Self::Confirm {
                confirmation_token,
                document_digest,
            } => Command::ConfirmMerge {
                confirmation_token,
                document_digest,
                input,
            },
            Self::ImportCursor => Command::ImportCursor { input },
            Self::Preview => Command::PreviewMerge { input },
        }
    }
}

pub(crate) fn routes() -> Router<Application> {
    Router::new().route(UPLOAD, any(take))
}

async fn take(
    State(application): State<Application>,
    ConnectInfo(connection): ConnectInfo<ClientConnection>,
    request: Request,
) -> Response {
    let headers = request.headers().clone();
    if request.method() != Method::POST {
        return withheld(&Withheld::Method(request.method().clone(), "POST"));
    }
    if !(is_not_a_form(&headers) && trust::is_from_own_page(&headers, &application.origin)) {
        return withheld(&Withheld::Origin);
    }
    if is_url_too_long(&application, request.uri()) {
        return withheld(&Withheld::Url);
    }
    let maximum = usize::try_from(PORTABLE_BYTES).unwrap_or(usize::MAX);
    let body = match read_body(request.into_body(), maximum).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return withheld(&Withheld::Body),
        Err(Unread::Broken) => return aborted(&MERGE),
    };
    let action = match action_of(&headers) {
        Ok(action) => action,
        Err(refused) => return *refused,
    };
    let words = action.words();
    if let Err(refused) = check(&headers, &action, &body) {
        return *refused;
    }
    // For a page that leaves, the engine is asked to stop: a dropped wait alone would leave the command running, and the
    // file where it is. An import that has begun is finished all the same, whole, or not at all when its file went first.
    let is_left = CancellationToken::new();
    let _leaves = is_left.clone().drop_guard();
    let _held = connection.hold();
    let services = Arc::clone(&application.services);
    let importing = async move { import(&services.engine, &services.inbox, action, body, &is_left).await };
    match tokio::spawn(importing).await {
        Ok(Ok(completed)) => {
            let answer = json!({ "data": completed.output, "ok": true });
            json_answer(StatusCode::OK, answer.to_string())
        }
        Ok(Err(unimported)) => unimported.response(words),
        Err(error) => {
            Failure::new(Refusal::not_run(), error).tell(UPLOAD);
            no_engine(words)
        }
    }
}

/// Why nothing came of a file.
enum Unimported {
    ByEngine(CompletionError),
    NotLeft(InboxError),
    /// The engine did what it was asked for, or did not, and its file is still there.
    NotWithdrawn(InboxError),
}

async fn import(
    engine: &Client,
    inbox: &Arc<Inbox>,
    action: Action,
    body: Bytes,
    is_left: &CancellationToken,
) -> Result<Completed, Unimported> {
    let (inbox, leaves) = (Arc::clone(inbox), is_left.clone());
    // A large file is not kept while the engine reads it.
    let handoff = tokio::task::spawn_blocking(move || inbox.leave(&body, &leaves))
        .await
        .map_err(|error| Unimported::NotLeft(InboxError::Io(error.into())))?
        .map_err(Unimported::NotLeft)?;
    let command = action.command(handoff.input());
    let execution = Execution::new(command, USAGE_STORE_SCHEMA_VERSION.unsigned_abs());
    let ended = engine.complete(&execution, is_left).await;
    handoff.withdraw().map_err(Unimported::NotWithdrawn)?;
    ended.map_err(Unimported::ByEngine)
}

impl Unimported {
    fn response(self, words: &Words) -> Response {
        match self {
            // The answer has the reason, and the engine keeps an event of what it did not do.
            Self::ByEngine(CompletionError::Command(error)) => refused_by_engine(error.code(), words),
            Self::ByEngine(CompletionError::Engine(error)) => {
                Failure::new(Refusal::not_run(), error).tell(UPLOAD);
                no_engine(words)
            }
            Self::NotLeft(InboxError::Left) => aborted(words),
            Self::NotLeft(error) => {
                Failure::new(Refusal::not_run(), error).tell(UPLOAD);
                failed(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "EngineInboxUnavailable",
                    "The usage engine inbox is unavailable.",
                )
            }
            Self::NotWithdrawn(error) => {
                Failure::new(Refusal::not_run(), error).tell(UPLOAD);
                failed(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "HandoffCleanupFailed",
                    "The merge upload could not be cleaned up safely.",
                )
            }
        }
    }
}

fn action_of(headers: &HeaderMap) -> Result<Action, Box<Response>> {
    let header = |name| trust::joined(headers, name).unwrap_or_default();
    let refused = |tag, message| Err(Box::new(failed(StatusCode::BAD_REQUEST, tag, message)));
    match header("x-ai-usage-merge-action").as_str() {
        "cursor" => Ok(Action::ImportCursor),
        "preview" => Ok(Action::Preview),
        "confirm" => {
            let token = ConfirmationToken::parse(&header("x-ai-usage-merge-confirmation"));
            let digest = DocumentDigest::parse(&header("x-ai-usage-merge-digest"));
            let (Ok(confirmation_token), Ok(document_digest)) = (token, digest) else {
                return refused(
                    "InvalidConfirmation",
                    "Manual import confirmation preconditions are invalid.",
                );
            };
            Ok(Action::Confirm {
                confirmation_token,
                document_digest,
            })
        }
        _ => refused(
            "InvalidAction",
            "Choose preview, confirm, or cursor for a manual import.",
        ),
    }
}

/// Refuses what is no file of the kind that the page speaks of, before the engine hears of it.
fn check(headers: &HeaderMap, action: &Action, body: &[u8]) -> Result<(), Box<Response>> {
    let refused = |status, tag, message: String| Err(Box::new(failed(status, tag, &message)));
    let Words { document, encoding, .. } = action.words();
    let expected = action.content_type();
    if content_type(headers).is_none_or(|content_type| content_type != expected) {
        let message = format!("Manual imports require Content-Type: {expected}.");
        return refused(StatusCode::UNSUPPORTED_MEDIA_TYPE, "UnsupportedMediaType", message);
    }
    if body.is_empty() {
        let message = format!("Choose a non-empty {document} to import.");
        return refused(StatusCode::BAD_REQUEST, "EmptyUpload", message);
    }
    if std::str::from_utf8(body).is_err() {
        let message = format!("Manual import files must contain valid {encoding}.");
        return refused(StatusCode::BAD_REQUEST, "InvalidEncoding", message);
    }
    Ok(())
}

/// For a client that broke its request off, should it still listen.
fn aborted(words: &Words) -> Response {
    // No standard has a status for it. The current application borrows the one of nginx.
    let status = StatusCode::from_u16(499).unwrap_or(StatusCode::BAD_REQUEST);
    let message = format!("The {} upload was cancelled.", words.operation);
    failed(status, "UploadAborted", &message)
}

/// No engine did the work, or its answer is none. Nobody but this server knows why.
fn no_engine(words: &Words) -> Response {
    let (status, message) = unavailable(words);
    failed(status, "UsageEngineUnavailable", &message)
}

fn unavailable(words: &Words) -> (StatusCode, String) {
    let message = format!("The usage engine is unavailable for this {}.", words.operation);
    (StatusCode::SERVICE_UNAVAILABLE, message)
}

fn refused_by_engine(code: ErrorCode, words: &Words) -> Response {
    let Words {
        document, operation, ..
    } = words;
    let invalid = || {
        let message = format!("The usage engine returned an invalid {operation} response.");
        (StatusCode::BAD_GATEWAY, message)
    };
    let rejected = || {
        let message = format!("The usage engine rejected the {operation} command.");
        (StatusCode::CONFLICT, message)
    };
    let (status, message) = match code {
        ErrorCode::Aborted => (
            StatusCode::SERVICE_UNAVAILABLE,
            format!("The {operation} command was cancelled."),
        ),
        ErrorCode::AuthenticationFailed
        | ErrorCode::EngineBusy
        | ErrorCode::EngineUnavailable
        | ErrorCode::Timeout
        | ErrorCode::TransportFailed => unavailable(words),
        ErrorCode::CommandFailed => (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("The usage engine could not complete this {operation}."),
        ),
        // Only a replacement of project groups has the second one.
        ErrorCode::CommandRejected | ErrorCode::ProjectGroupsStale => rejected(),
        ErrorCode::InvalidResponse | ErrorCode::ResponseTooLarge => invalid(),
        // Whatever cannot be read as a file of another machine has this code, so the words say what can be.
        ErrorCode::MergeInvalidInput => (
            StatusCode::UNPROCESSABLE_ENTITY,
            format!(
                "The {document} is invalid or from an unsupported ai-usage version. Only files from Export current \
                 machine on another machine's Sync page can be imported; CLI usage snapshots are not merge files."
            ),
        ),
        ErrorCode::MergeInvalidJson => (
            StatusCode::BAD_REQUEST,
            "The merge file does not contain valid JSON.".to_owned(),
        ),
        ErrorCode::MergeSelfMerge => (
            StatusCode::CONFLICT,
            "The merge file belongs to this machine.".to_owned(),
        ),
        ErrorCode::MergeStoreFailed => (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("The usage store could not apply the {document}."),
        ),
        ErrorCode::PreviewStale => (
            StatusCode::CONFLICT,
            "The merge file changed after it was previewed.".to_owned(),
        ),
        ErrorCode::ProtocolMismatch => (
            StatusCode::CONFLICT,
            "The usage engine version is incompatible with the web app.".to_owned(),
        ),
        ErrorCode::RequestTooLarge => (
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("The usage engine rejected the {document} size."),
        ),
    };
    let error = json!({ "message": message, "reason": code.as_str(), "tag": "UsageEngineCommandError" });
    json_answer(status, json!({ "error": error, "ok": false }).to_string())
}
