//! Work that is handed to a client which can only read.
//!
//! Who may do it is judged from the settings, the store and the checkout ([`policy`], [`qualify`]). A job is a row that
//! holds its place, a client that works behind the engine, and the end that is written to the same row ([`start`],
//! [`worker`], [`end`]). Then come the judgments on it, and changes to the rules for the next one.
//!
//! Nothing is started twice, and nothing is started again by itself. What a client is asked and what it answers is kept
//! with its job, and is in no line of the journal.

mod conclusion;
mod directories;
mod end;
pub(crate) mod policy;
mod qualify;
mod start;
#[cfg(test)]
mod tests;
mod worker;

use std::path::Path;
use std::sync::{Arc, Mutex};

use ai_usage_config::update::{HomeDraft, Section};
use ai_usage_control::command::EvaluationAuthor as Author;
use ai_usage_control::output::{
    ConfigurationIssue, ConfigurationWrite, EvaluationRefusal, Output, Refused, bound_issues, bound_message,
};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::review::{EvaluationAuthor, EvaluationKind, JobRefusal, JobState};
use ai_usage_domain::text::cut;
use ai_usage_platform::{clock::Clock, time_zone};
use ai_usage_sources::reviews::Limits;
use ai_usage_store::StoreError;
use ai_usage_store::delegations::{Query, query_delegation_jobs};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::delegations::{
    NewEvaluation, Patch, Transition, Verdict, record_delegation_evaluation, transition_delegation_job,
};
use ai_usage_work::delegation::evaluation::EvaluationInput;
use ai_usage_work::delegation::qualification::Refusal;
use ai_usage_work::delegation::request::NoRequest;
use ai_usage_work::delegation::settings::{Settings, policy_revision};
use ai_usage_work::issues::{Here, Issue};
use ai_usage_work::routing::declarations::Declaration;
use ai_usage_work::routing::review_targets::ReviewTarget;
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::commands::CommandFailure;
use crate::configuration::ConfigurationWriter;
use crate::executor::Outcome;
use crate::store::{Store, WriteError};
use directories::Directories;
use policy::Host;

/// The issues of a request or of a choice that are told.
const MAX_ISSUES: usize = 8;
/// Of the sentence that tells them, in UTF-16 units.
const MAX_REASON: usize = 1_024;

type Answer = Result<Output, CommandFailure>;

/// The jobs that this engine starts, follows and stops.
pub(crate) struct Delegations {
    directories: Directories,
    host: Arc<Host>,
    limits: Limits,
    /// What there is to tell of the jobs that ended with the engine. The reviews have their turn before.
    untold: Mutex<Vec<String>>,
}

impl Delegations {
    /// `state` is the directory of the engine, which only its user may open.
    pub(crate) fn new(host: Arc<Host>, state: &Path) -> Self {
        Self {
            directories: Directories::below(state),
            host,
            limits: Limits::default(),
            untold: Mutex::default(),
        }
    }

    /// A job by its id, of whatever machine. `None` also for a row that is no job any more.
    async fn job(&self, id: &str) -> Result<Option<Value>, WriteError> {
        let one = Query {
            job_id: Some(id.to_owned()),
            limit: Some(1),
            ..Query::default()
        };
        let found = self.host.look(move |store| query_delegation_jobs(store, &one)).await?;
        Ok(found.jobs.into_iter().next())
    }

    async fn state_of(&self, id: &str) -> Result<Option<JobState>, WriteError> {
        let job = self.job(id).await?;
        Ok(job.and_then(|job| JobState::parse(job["state"].as_str()?)))
    }

    /// Changes a job that is not over. `false` when it is. The patch gets the time of the change, which is read once: no
    /// date in it is another one.
    async fn change(&self, id: &str, patch: impl FnOnce(&str) -> Patch) -> Result<bool, WriteError> {
        let (id, at) = (id.to_owned(), self.host.now().to_string());
        let transition = Transition {
            patch: patch(&at),
            at,
            from_states: None,
        };
        self.host
            .store
            .write(move |writer| change(writer, &id, &transition))
            .await
    }
}

fn change(writer: &mut StoreWriter, id: &str, transition: &Transition) -> Result<bool, StoreError> {
    Ok(transition_delegation_job(writer, id, transition)?["applied"] == true)
}

/// Why a request is not taken, for whoever sent it.
fn unread(why: NoRequest) -> Refusal {
    let (reason, message) = match why {
        NoRequest::Invalid(issues) => (JobRefusal::InvalidRequest, describe("request", &issues)),
        NoRequest::UnsupportedAction(message) => (JobRefusal::ActionUnsupported, message),
        NoRequest::UnsupportedScope(message) => (JobRefusal::ScopeUnsupported, message),
    };
    Refusal { message, reason }
}

fn describe(subject: &str, issues: &[Issue]) -> String {
    let told = issues.iter().take(MAX_ISSUES).map(|Issue { path, reason }| {
        if path.is_empty() {
            reason.clone()
        } else {
            format!("{path} {reason}")
        }
    });
    let told: Vec<String> = told.collect();
    let message = format!("The {subject} is invalid: {}.", told.join("; "));
    cut(&message, MAX_REASON).into_owned()
}

/// What somebody says of a job.
pub(crate) struct Judgment<'a> {
    pub(crate) author: Author,
    pub(crate) author_label: Option<&'a str>,
    pub(crate) evaluation: &'a Map<String, Value>,
    pub(crate) job_id: &'a str,
}

pub(crate) async fn evaluate(
    judgment: Judgment<'_>,
    store: &Store,
    clock: Clock,
    report: impl FnOnce(String),
) -> Outcome {
    let author = match judgment.author {
        Author::Operator => EvaluationAuthor::Operator,
        Author::CallingModel => EvaluationAuthor::CallingModel,
    };
    let evaluation = Value::Object(judgment.evaluation.clone());
    let input = EvaluationInput::read(&evaluation, author, judgment.author_label);
    record(store, clock, judgment.job_id, input, report).await
}

/// Replaces parts of the settings, unless they are other ones by now.
pub(crate) async fn change_rules(
    change: Change,
    store: &Store,
    configuration: &ConfigurationWriter,
    machine: String,
    report: impl FnOnce(String),
) -> Outcome {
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

/// The parts of the settings that are replaced.
pub(crate) struct Change {
    pub(crate) delegation: Option<Value>,
    pub(crate) executors: Option<Vec<Value>>,
    /// Of the settings as whoever changes them has seen them.
    pub(crate) expected_revision: String,
    pub(crate) review_targets: Option<Vec<Value>>,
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
