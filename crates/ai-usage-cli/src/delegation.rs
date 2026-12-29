//! Stored jobs and commands to a running daemon. A one-shot engine would take the worker down with it.
pub(crate) mod arguments;
mod render;
mod request;

use crate::engine::{EngineError, STORE_SCHEMA_VERSION};
use crate::error::{CliError, OutputError};
use crate::output::{self, Output};
use crate::program::Program;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::{CompletionError, Execution};
use ai_usage_control::output::Output as Answer;
use ai_usage_domain::instant::Instant;
use ai_usage_store::delegations::{Query, read_delegation_job, read_delegation_jobs};
use ai_usage_work::delegation::{stored::StoredQualification, view};
use arguments::{Action, DelegationArguments};
use serde_json::{Value, json};

#[derive(Debug, thiserror::Error)]
pub(crate) enum DelegationError {
    #[error(
        "This process runs as a delegated worker (AI_USAGE_DELEGATION_DEPTH is set); a worker never delegates. Keep the task."
    )]
    Recursive,
    #[error("The delegation request file could not be read: {0}")]
    File(String),
    #[error("The delegation request exceeds 64 KiB.")]
    Large,
    #[error("The delegation request is not a UTF-8 JSON document.")]
    Document,
    #[error("The delegation request is invalid:{0}")]
    Invalid(String),
    #[error("action-unsupported: {0}")]
    Action(String),
    #[error("scope-unsupported: {0}")]
    Scope(String),
    #[error("No usage store exists yet; the usage engine creates it on its first run.")]
    Missing,
    #[error("The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.")]
    Old,
    #[error("The usage store is not compatible with this version of ai-usage.")]
    Incompatible,
    #[error("The delegation jobs could not be read from the usage store.")]
    Store,
    #[error("No delegation job has this id.")]
    NotFound,
    #[error(transparent)]
    View(#[from] view::ViewError),
    #[error(
        "No usage engine is running for this store. Delegation commands never start one: start the engine (bun run start) and retry."
    )]
    NoEngine,
    #[error("The usage engine could not answer the delegation command.")]
    Unavailable,
    #[error("The delegation command was cancelled.")]
    Cancelled,
    #[error("The usage engine is busy; retry shortly.")]
    Busy,
    #[error("The usage engine refused the delegation command as invalid.")]
    Refused,
    #[error("The usage engine answered a qualification this version cannot read.")]
    Qualification,
    #[error("The outcome of delegation command {0} is unknown. Retry with the same --key {1}.")]
    Unknown(String, String),
}

impl Program<'_> {
    pub(crate) async fn delegation(&self, args: DelegationArguments, output: &Output) -> Result<(), CliError> {
        let text = self
            .delegation_text(args, async |command| self.ask(command).await)
            .await?;
        output.deliver(text).await.map_err(OutputError::from)?;
        Ok(())
    }

    pub(crate) async fn delegation_text(
        &self,
        args: DelegationArguments,
        ask: impl AsyncFnOnce(Command) -> Result<Answer, DelegationError>,
    ) -> Result<String, CliError> {
        let path = self.paths.database.clone();
        let clock = self.clock;
        let document = match args.action {
            Action::List { limit, live } => {
                self.unless_cancelled(move || {
                    let mut query = Query {
                        limit: Some(limit),
                        ..Query::default()
                    };
                    if live {
                        query.states = ["requested", "starting", "running"].map(str::to_owned).into();
                    }
                    let page = read_delegation_jobs(&path, &query);
                    Ok(project(&page, clock.now().into())?)
                })
                .await?
            }
            Action::Status(id) => {
                self.unless_cancelled(move || {
                    let page = read_delegation_job(&path, &id);
                    Ok(project(&page, clock.now().into())?)
                })
                .await?
            }
            Action::Cancel(job_id) => checked(ask(Command::CancelDelegation { job_id }).await?)?,
            Action::Qualify { source, purpose } => {
                let request = self.request(source).await?;
                checked(ask(Command::QualifyDelegation { purpose, request }).await?)?
            }
            Action::Start { source, key, selection } => {
                let request = self.request(source).await?;
                checked(
                    ask(Command::StartDelegation {
                        idempotency_key: key,
                        request,
                        selection,
                    })
                    .await?,
                )?
            }
        };
        let text = if args.json {
            output::json(&document).map_err(OutputError::from)?
        } else {
            render::text(&document)
        };
        Ok(text + "\n")
    }

    async fn request(&self, source: String) -> Result<serde_json::Map<String, Value>, CliError> {
        let directory = self.paths.working_directory.clone();
        self.unless_cancelled(move || Ok(request::read(&directory, &source)?))
            .await
    }

    async fn ask(&self, command: Command) -> Result<Answer, DelegationError> {
        use DelegationError as Error;
        let client = match self.engine().running().await {
            Ok(Some(client)) => client,
            Ok(None) | Err(EngineError::AnotherTarget | EngineError::StateNotDirectory) => return Err(Error::NoEngine),
            Err(_) => return Err(Error::Unavailable),
        };
        let status = tokio::select! {
            biased;
            () = self.cancelled.cancelled() => return Err(Error::Cancelled),
            status = client.status() => status,
        };
        if let Err(error) = status {
            return Err(
                if matches!(error.code(), ErrorCode::EngineUnavailable | ErrorCode::TransportFailed) {
                    Error::NoEngine
                } else if error.code() == ErrorCode::Aborted {
                    Error::Cancelled
                } else {
                    Error::Unavailable
                },
            );
        }
        let execution = Execution::new(command, STORE_SCHEMA_VERSION);
        let done = client
            .complete_with_submission(&execution, self.cancelled)
            .await
            .map_err(|(error, submitted)| {
                failure(
                    &execution,
                    error.code(),
                    matches!(error, CompletionError::Engine(_)),
                    submitted,
                )
            })?;
        Ok(done.output)
    }
}

fn checked(answer: Answer) -> Result<Value, DelegationError> {
    use DelegationError as Error;
    match answer {
        Answer::DelegationQualification { qualification } => {
            let value = Value::Object(qualification.document().clone());
            let checked = StoredQualification::read(&value).ok_or(Error::Qualification)?;
            Ok(checked.document().clone())
        }
        Answer::DelegationStart { job, refusal } => Ok(json!({"job":job,"refusal":refusal})),
        Answer::DelegationCancel { job_id, result, state } => Ok(json!({"jobId":job_id,"result":result,"state":state})),
        Answer::None
        | Answer::Collection { .. }
        | Answer::CursorImport { .. }
        | Answer::DelegationConfig { .. }
        | Answer::DelegationEvaluation { .. }
        | Answer::Machine { .. }
        | Answer::MergePreview(_)
        | Answer::Publication { .. }
        | Answer::ReviewAttempt { .. }
        | Answer::ReviewAttemptStop { .. }
        | Answer::ReviewReservationRelease { .. }
        | Answer::RoutingQualification { .. }
        | Answer::WorkThread { .. } => Err(Error::Unavailable),
    }
}

// Only start has a durable key. Before submission there is no job to recover.
fn failure(execution: &Execution, code: ErrorCode, lost_contact: bool, submitted: bool) -> DelegationError {
    let uncertain = matches!(code, ErrorCode::Timeout | ErrorCode::InvalidResponse)
        || lost_contact
            && matches!(
                code,
                ErrorCode::EngineUnavailable | ErrorCode::TransportFailed | ErrorCode::ResponseTooLarge
            );
    if submitted
        && uncertain
        && let Command::StartDelegation { idempotency_key, .. } = &execution.command
    {
        return DelegationError::Unknown(execution.command_id.to_string(), idempotency_key.clone());
    }
    refused(code)
}

pub(crate) fn refused(code: ErrorCode) -> DelegationError {
    use DelegationError as Error;
    match code {
        ErrorCode::EngineBusy => Error::Busy,
        ErrorCode::RequestTooLarge | ErrorCode::CommandRejected => Error::Refused,
        ErrorCode::Aborted => Error::Cancelled,
        ErrorCode::EngineUnavailable | ErrorCode::TransportFailed => Error::NoEngine,
        ErrorCode::AuthenticationFailed
        | ErrorCode::CommandFailed
        | ErrorCode::InvalidResponse
        | ErrorCode::MergeInvalidInput
        | ErrorCode::MergeInvalidJson
        | ErrorCode::MergeSelfMerge
        | ErrorCode::MergeStoreFailed
        | ErrorCode::PreviewStale
        | ErrorCode::ProjectGroupsStale
        | ErrorCode::ProtocolMismatch
        | ErrorCode::ResponseTooLarge
        | ErrorCode::Timeout => Error::Unavailable,
    }
}

fn project(page: &Value, now: Instant) -> Result<Value, DelegationError> {
    use DelegationError as Error;
    match page["kind"].as_str() {
        Some("ok") => {}
        Some("not-found") => return Err(Error::NotFound),
        Some("store-missing") => return Err(Error::Missing),
        Some("store-not-upgraded") => return Err(Error::Old),
        Some("incompatible-store") => return Err(Error::Incompatible),
        _ => return Err(Error::Store),
    }
    let evaluations = page["evaluations"].as_array().ok_or(Error::Store)?;
    let project = |job: &Value| view::project(job, evaluations, now, 0);
    if let Some(job) = page.get("job") {
        return Ok(project(job)?);
    }
    let jobs = page["jobs"]
        .as_array()
        .ok_or(Error::Store)?
        .iter()
        .map(project)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"jobs":jobs,"skipped":page["skipped"],"truncated":page["truncated"]}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lost_answer_keeps_the_command_id_and_the_durable_key() {
        let start = Execution::new(
            Command::StartDelegation {
                idempotency_key: "synthetic-key".into(),
                request: Default::default(),
                selection: Default::default(),
            },
            STORE_SCHEMA_VERSION,
        );
        for code in [
            ErrorCode::TransportFailed,
            ErrorCode::Timeout,
            ErrorCode::InvalidResponse,
            ErrorCode::EngineUnavailable,
            ErrorCode::ResponseTooLarge,
        ] {
            assert_eq!(
                failure(&start, code, true, false).to_string(),
                refused(code).to_string()
            );
            let message = failure(&start, code, true, true).to_string();
            assert_eq!(
                message,
                format!(
                    "The outcome of delegation command {} is unknown. Retry with the same --key synthetic-key.",
                    start.command_id
                )
            );
            let advice = message
                .split_once("Retry with the same ")
                .unwrap()
                .1
                .strip_suffix('.')
                .unwrap();
            let line = format!(
                "start --request request --qualification 50000000-0000-4000-8000-000000000001 --route r {advice}"
            );
            let args = line.split_whitespace().map(str::to_owned).collect::<Vec<_>>();
            assert!(matches!(
                DelegationArguments::parse(&args).unwrap().action,
                Action::Start { key, .. } if key == "synthetic-key"
            ));
        }
        assert!(matches!(
            failure(&start, ErrorCode::TransportFailed, false, true),
            DelegationError::NoEngine
        ));
        assert!(matches!(
            failure(&start, ErrorCode::CommandRejected, true, true),
            DelegationError::Refused
        ));
    }

    #[test]
    fn only_a_start_can_be_replayed_by_key() {
        for command in [
            Command::CancelDelegation {
                job_id: "50000000-0000-4000-8000-000000000001".into(),
            },
            Command::QualifyDelegation {
                purpose: ai_usage_domain::review::QualificationPurpose::Delegation,
                request: Default::default(),
            },
        ] {
            let execution = Execution::new(command, STORE_SCHEMA_VERSION);
            for code in [
                ErrorCode::Timeout,
                ErrorCode::InvalidResponse,
                ErrorCode::ResponseTooLarge,
                ErrorCode::TransportFailed,
                ErrorCode::EngineUnavailable,
            ] {
                assert_eq!(
                    failure(&execution, code, true, true).to_string(),
                    refused(code).to_string()
                );
            }
        }
    }
}
