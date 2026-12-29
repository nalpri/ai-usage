//! The commands of a delegation: what a call asks of the engine, and what the client gets for its answer.
//!
//! The engine of the TypeScript application carries them out. The one of this workspace does not yet: it says that they
//! failed, and the client reads `unavailable`.

use ai_usage_control::command::{Command, EvaluationAuthor, QualificationPurpose};
use ai_usage_control::output::Output;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::review;
use ai_usage_work::delegation::evaluation::EvaluationInput;
use ai_usage_work::delegation::request::{NoRequest, Request};
use ai_usage_work::delegation::selection::Selection;
use ai_usage_work::delegation::stored::StoredQualification;
use ai_usage_work::issues::Issue;
use serde_json::{Map, Value, json};

use crate::engine::Failure;
use crate::tools::{RETRIEVED_DATA, failed, succeeded};

/// What only the engine does.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum Operation {
    Qualify,
    Start,
    Cancel,
    Evaluate,
}

/// Who calls.
pub(crate) struct Caller<'a> {
    /// Somebody delegated to it already.
    pub(crate) is_delegated: bool,
    /// What the client calls itself.
    pub(crate) name: Option<&'a str>,
}

/// What a call needs next.
pub(crate) enum Step {
    /// Nothing. This is its result.
    Done(String),
    /// The answer of the engine to this command, for [`finish`].
    Ask(Operation, Command),
}

/// Why nothing is asked of the engine.
enum NotAsked {
    /// Each thing that is wrong, with its place in the arguments.
    Invalid(Vec<String>),
    /// This version knows what is asked for, and does not do it.
    Refused(Value),
}

/// Reads the arguments of a call, which are those that the definition of its tool allows.
pub(crate) fn begin(operation: Operation, arguments: &Value, caller: &Caller<'_>) -> Step {
    if caller.is_delegated && matches!(operation, Operation::Qualify | Operation::Start) {
        let is_qualification = operation == Operation::Qualify;
        let missing = if is_qualification { "qualification" } else { "job" };
        let refusal = json!({
            "message": "This process runs as a delegated worker (AI_USAGE_DELEGATION_DEPTH is set); a worker never \
                        delegates. Keep the task.",
            "reason": "recursive-delegation",
        });
        return Step::Done(done(&json!({ (missing): null, "refusal": refusal })));
    }
    match command_of(operation, arguments, caller) {
        Ok(command) => Step::Ask(operation, command),
        Err(NotAsked::Invalid(issues)) => Step::Done(finish(operation, Err(Failure::InvalidInput(issues)))),
        Err(NotAsked::Refused(refusal)) if operation == Operation::Qualify => {
            Step::Done(qualified(&Value::Null, &refusal))
        }
        Err(NotAsked::Refused(refusal)) => Step::Done(done(&json!({ "job": null, "refusal": refusal }))),
    }
}

fn command_of(operation: Operation, arguments: &Value, caller: &Caller<'_>) -> Result<Command, NotAsked> {
    let text = |name: &str| arguments[name].as_str().unwrap_or_default().to_owned();
    Ok(match operation {
        Operation::Qualify => Command::QualifyDelegation {
            purpose: QualificationPurpose::Delegation,
            request: request_of(arguments)?,
        },
        Operation::Start => {
            let selection = Selection::read(&arguments["selection"]);
            let selection = selection.map_err(|issues| located("selection", &issues));
            let (request, selection) = match (request_of(arguments), selection) {
                (Ok(request), Ok(selection)) => (request, selection),
                (Err(NotAsked::Invalid(mut issues)), Err(others)) => {
                    issues.extend(others);
                    return Err(NotAsked::Invalid(issues));
                }
                (_, Err(issues)) => return Err(NotAsked::Invalid(issues)),
                (Err(not_asked), Ok(_)) => return Err(not_asked),
            };
            Command::StartDelegation {
                idempotency_key: text("idempotencyKey"),
                request,
                selection: members(json!(selection)),
            }
        }
        Operation::Cancel => Command::CancelDelegation { job_id: text("jobId") },
        Operation::Evaluate => {
            let evaluation = &arguments["evaluation"];
            let read = EvaluationInput::read(evaluation, review::EvaluationAuthor::CallingModel, caller.name);
            read.map_err(NotAsked::Invalid)?;
            Command::RecordDelegationEvaluation {
                author: EvaluationAuthor::CallingModel,
                author_label: caller.name.map(str::to_owned),
                evaluation: members(evaluation.clone()),
                job_id: text("jobId"),
            }
        }
    })
}

/// The result of a call, from what came of its command.
pub(crate) fn finish(operation: Operation, outcome: Result<Output, Failure>) -> String {
    let failure = match (operation, outcome) {
        (Operation::Qualify, Ok(Output::DelegationQualification { qualification })) => {
            // The engine may be of another version. Whatever a model would choose from has to be known here.
            match StoredQualification::read(&Value::Object(qualification.document().clone())) {
                Some(qualification) => {
                    let qualification = qualification.document();
                    return qualified(qualification, &qualification["refusal"]);
                }
                None => Failure::Unavailable,
            }
        }
        (Operation::Start, Ok(Output::DelegationStart { job, refusal })) => {
            return done(&json!({ "job": job, "refusal": refusal }));
        }
        (Operation::Cancel, Ok(Output::DelegationCancel { job_id, result, state })) => {
            return done(&json!({ "jobId": job_id, "result": result, "state": state }));
        }
        (Operation::Evaluate, Ok(Output::DelegationEvaluation { evaluation_id, refusal })) => {
            return done(&json!({ "evaluationId": evaluation_id, "refusal": refusal }));
        }
        (_, Err(failure)) => failure,
        // The engine answered to something else.
        (_, Ok(_)) => Failure::Unavailable,
    };
    let operation = match operation {
        Operation::Qualify => "qualify",
        Operation::Start => "start",
        Operation::Cancel => "cancel",
        Operation::Evaluate => "evaluate",
    };
    let mut text = format!("Delegation {operation} failed ({})", failure.code());
    if let Failure::InvalidInput(issues) = failure
        && !issues.is_empty()
    {
        text.push_str(": ");
        text.push_str(&issues.join("; "));
    }
    text.push('.');
    failed(&text)
}

fn qualified(qualification: &Value, refusal: &Value) -> String {
    done(&json!({
        "contentRole": "retrieved-data",
        "notice": RETRIEVED_DATA,
        "qualification": qualification,
        "refusal": refusal,
    }))
}

fn done(payload: &Value) -> String {
    succeeded(&stringify(payload), "Delegation")
}

/// The request as the engine reads it.
fn request_of(arguments: &Value) -> Result<Map<String, Value>, NotAsked> {
    let refused = |reason: &str, message: String| NotAsked::Refused(json!({ "message": message, "reason": reason }));
    match Request::read(&arguments["request"]) {
        Ok(request) => Ok(members(request.to_value())),
        Err(NoRequest::Invalid(issues)) => Err(NotAsked::Invalid(located("request", &issues))),
        Err(NoRequest::UnsupportedAction(message)) => Err(refused("action-unsupported", message)),
        Err(NoRequest::UnsupportedScope(message)) => Err(refused("scope-unsupported", message)),
    }
}

fn located(argument: &str, issues: &[Issue]) -> Vec<String> {
    let located = issues.iter().map(|Issue { path, reason }| {
        let dot = if path.is_empty() { "" } else { "." };
        format!("{argument}{dot}{path} ({reason})")
    });
    located.collect()
}

fn members(value: Value) -> Map<String, Value> {
    if let Value::Object(members) = value {
        members
    } else {
        Map::new()
    }
}
