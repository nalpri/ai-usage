//! Judgments on a job and changes to the rules for the next job.

use ai_usage_config::update::{HomeDraft, Section};
use ai_usage_control::command::{Command, EvaluationAuthor as Author};
use ai_usage_control::output::{
    ConfigurationIssue, ConfigurationWrite, EvaluationRefusal, Output, Refused, bound_issues, bound_message,
};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::review::{EvaluationAuthor, EvaluationKind};
use ai_usage_platform::{clock::Clock, time_zone};
use ai_usage_store_writer::delegations::{NewEvaluation, Verdict, record_delegation_evaluation};
use ai_usage_work::delegation::evaluation::EvaluationInput;
use ai_usage_work::delegation::settings::{Settings, policy_revision};
use ai_usage_work::issues::{Here, Issue};
use ai_usage_work::routing::declarations::Declaration;
use ai_usage_work::routing::review_targets::ReviewTarget;
use serde::Deserialize;
use serde_json::Value;

use crate::commands::CommandFailure;
use crate::configuration::ConfigurationWriter;
use crate::executor::Outcome;
use crate::store::Store;

pub(crate) async fn run(
    command: &Command,
    store: &Store,
    configuration: &ConfigurationWriter,
    machine: String,
    clock: Clock,
    report: impl FnOnce(String),
) -> Outcome {
    if let Command::RecordDelegationEvaluation {
        author,
        author_label,
        evaluation,
        job_id,
    } = command
    {
        let author = match author {
            Author::Operator => EvaluationAuthor::Operator,
            Author::CallingModel => EvaluationAuthor::CallingModel,
        };
        let input = EvaluationInput::read(&Value::Object(evaluation.clone()), author, author_label.as_deref());
        return record(store, clock, job_id, input, report).await;
    }
    let Command::UpdateDelegationConfig {
        delegation,
        executors,
        expected_revision,
        review_targets,
    } = command.clone()
    else {
        return Err(CommandFailure::NotPorted);
    };
    let change = Change {
        delegation: delegation.map(Value::Object),
        executors,
        expected_revision,
        review_targets,
    };
    let updated = configuration
        .update_delegation(store, move |home| change.apply(home, &machine))
        .await?;
    let (result, revision, issues) = match updated {
        Ok(config) => {
            let revision = policy_revision(config.document());
            report(format!(
                "usage-engine delegation=config result=written revision={revision}"
            ));
            (ConfigurationWrite::Written, revision, Vec::new())
        }
        Err((revision, issues)) => {
            let result = if issues.is_empty() {
                ConfigurationWrite::RevisionConflict
            } else {
                ConfigurationWrite::Invalid
            };
            report(format!(
                "usage-engine delegation=config result={result} issues={}",
                issues.len()
            ));
            (result, revision, issues)
        }
    };
    Ok(Output::DelegationConfig {
        issues,
        result,
        revision,
    })
}

struct Change {
    delegation: Option<Value>,
    executors: Option<Vec<Value>>,
    expected_revision: String,
    review_targets: Option<Vec<Value>>,
}

impl Change {
    /// The lock covers both the revision check and the replacement. A stale page learns only the new revision.
    fn apply(self, home: &mut HomeDraft, machine: &str) -> Result<(), (String, Vec<ConfigurationIssue>)> {
        let revision = policy_revision(home.current().document());
        if self.expected_revision != revision {
            return Err((revision, Vec::new()));
        }
        let here = Here {
            machine: Some(machine),
            zone: &time_zone::of_host(),
        };
        let mut issues = Vec::new();
        if let Some(entries) = &self.executors {
            issues.extend(Declaration::read_all(entries, here).1);
        }
        if let Some(entries) = &self.review_targets {
            issues.extend(ReviewTarget::read_all(entries).1);
        }
        issues.extend(Settings::read(self.delegation.as_ref(), here).1);
        if !issues.is_empty() {
            let issues: Vec<_> = issues
                .into_iter()
                .map(|Issue { path, reason }| ConfigurationIssue { path, reason })
                .collect();
            return Err((revision, bound_issues(&issues)));
        }
        home.set_routing(self.executors, self.review_targets);
        if let Some(section) = self.delegation {
            home.replace(Section::Delegation, section);
        }
        Ok(())
    }
}

fn refused(reason: EvaluationRefusal, message: &str) -> Output {
    Output::DelegationEvaluation {
        evaluation_id: None,
        refusal: Some(Refused {
            reason,
            message: bound_message(message),
        }),
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum Recording {
    Recorded { evaluation_id: String },
    JobNotFound,
    JobNotEnded { state: String },
    JobNotFinished { state: String },
    LimitReached { limit: usize },
}

async fn record(
    store: &Store,
    clock: Clock,
    job_id: &str,
    input: Result<EvaluationInput, Vec<String>>,
    report: impl FnOnce(String),
) -> Outcome {
    use EvaluationRefusal::{Invalid, NotEnded, NotFound};

    let input = match input {
        Ok(input) => input,
        Err(issues) => {
            return Ok(refused(
                Invalid,
                &format!("The evaluation is invalid: {}.", issues.join("; ")),
            ));
        }
    };
    let EvaluationInput {
        author,
        author_label,
        checks,
        kind,
        note,
        verdict,
    } = input;
    if kind == EvaluationKind::Acceptance && author != EvaluationAuthor::Operator {
        return Ok(refused(
            Invalid,
            "An acceptance is recorded by the operator only; a model records a verification.",
        ));
    }
    let id = job_id.to_owned();
    let value = Verdict::deserialize(Value::from(verdict)).map_err(|_| CommandFailure::NotAnswered)?;
    let recorded = store
        .write(move |writer| {
            let evaluation = NewEvaluation {
                evaluation_id: None,
                job_id: id,
                author,
                author_label: author_label.map(|label| label.to_string()),
                checks,
                kind,
                note,
                verdict: value,
                recorded_at: Instant::from(clock.now()).to_string(),
            };
            record_delegation_evaluation(writer, &evaluation)
        })
        .await?;
    let kind = kind.as_str();
    let answer = Recording::deserialize(recorded).map_err(|_| CommandFailure::NotAnswered)?;
    Ok(match answer {
        Recording::Recorded { evaluation_id } => {
            report(format!(
                "usage-engine delegation=evaluated job={job_id} kind={kind} verdict={verdict} author={}",
                author.as_str()
            ));
            Output::DelegationEvaluation {
                evaluation_id: Some(evaluation_id),
                refusal: None,
            }
        }
        Recording::JobNotFound => refused(
            NotFound,
            &format!("No delegation job {job_id} is known on this machine."),
        ),
        Recording::JobNotEnded { state } => refused(
            NotEnded,
            &format!("Job {job_id} is {state}; an acceptance needs an ended job."),
        ),
        Recording::JobNotFinished { state } => refused(
            NotEnded,
            &format!("Job {job_id} is {state}; a verification needs a finished job."),
        ),
        Recording::LimitReached { limit } => {
            let who = if author == EvaluationAuthor::Operator {
                "the operator"
            } else {
                "the calling model"
            };
            refused(
                Invalid,
                &format!(
                    "Job {job_id} already holds {limit} {kind}(s) by {who}, the most the store keeps per job; this {kind} was not recorded."
                ),
            )
        }
    })
}

#[cfg(test)]
mod tests;
