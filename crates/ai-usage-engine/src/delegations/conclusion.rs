//! What is kept of a job that has ended: its state, what its client left, and what the engine found when it held the last
//! message against the contract of a review. That is a check of the structure. Nothing here says whether a review is right.

use ai_usage_domain::review::{EvaluationAuthor, EvaluationKind, JobResultKind, JobState, VerificationVerdict};
use ai_usage_sources::reviews::workers::{Kind, Outcome, ResultKind};
use ai_usage_store_writer::delegations::{self as stored, JobResult, NewEvaluation, Verdict};
use ai_usage_store_writer::reviews::Field;
use ai_usage_work::delegation::result::{Output, excerpt};
use serde_json::{Value, json};

const CHECKED_BY: &str = "engine output-contract check";
const CHECK: &str = "parsed the final message against the review output contract (structure only)";
const STOPPED_HERE: &str = "stopped at engine shutdown: the engine terminated its worker and saw it exit";

/// Holds what the client wrote. Never format it for a diagnostic.
pub(super) struct Conclusion {
    /// Of a last message that is no review.
    excerpt: Option<String>,
    failure_reason: Option<String>,
    /// Whether the engine stopped the client because it ends itself.
    is_stopped_here: bool,
    pub(super) kind: JobResultKind,
    /// What the check found, for whoever reads the job.
    note: String,
    review: Option<Value>,
    pub(super) state: JobState,
    pub(super) verdict: VerificationVerdict,
}

impl Conclusion {
    /// `is_stopping` says whether the engine was told to end before the client did. One that had finished by then keeps what
    /// it found, and one that was cancelled stays so.
    pub(super) fn of(ended: &Outcome, is_stopping: bool) -> Self {
        let message = ended.final_text.as_deref();
        match (ended.kind, ended.result_kind) {
            (Kind::Finished, _) => Self::of_message(message),
            // The contract was neither met nor broken: nothing had to keep to it yet.
            (Kind::Failed, ResultKind::Cancelled) => Self {
                excerpt: message.and_then(excerpt),
                failure_reason: ended.failure_reason.clone(),
                is_stopped_here: false,
                kind: JobResultKind::Cancelled,
                note: "The run was cancelled before a final message; the output contract could not be checked. A structural \
                       check only."
                    .to_owned(),
                review: None,
                state: JobState::Cancelled,
                verdict: VerificationVerdict::Inconclusive,
            },
            (Kind::Failed, kind) => {
                let mut why = ended.failure_reason.clone();
                if is_stopping {
                    let reason = why.as_deref().unwrap_or("no reason");
                    why = Some(format!("{STOPPED_HERE} ({reason})"));
                }
                Self {
                    excerpt: message.and_then(excerpt),
                    is_stopped_here: is_stopping,
                    kind: if kind == ResultKind::Timeout {
                        JobResultKind::Timeout
                    } else {
                        JobResultKind::Error
                    },
                    note: format!(
                        "The run failed ({}); the output contract could not be checked. A structural check only.",
                        why.as_deref().unwrap_or("no reason given")
                    ),
                    failure_reason: why,
                    review: None,
                    state: JobState::Failed,
                    verdict: VerificationVerdict::Inconclusive,
                }
            }
        }
    }

    fn of_message(message: Option<&str>) -> Self {
        match Output::read(message) {
            Output::Review(review) => Self {
                excerpt: None,
                failure_reason: None,
                is_stopped_here: false,
                kind: JobResultKind::Review,
                note:
                    "The final message satisfied the structured review contract. A structural check only: the findings \
                       themselves were not verified."
                        .to_owned(),
                review: Some(json!(review)),
                state: JobState::Finished,
                verdict: VerificationVerdict::Confirmed,
            },
            Output::Unstructured { excerpt, reason } => Self {
                excerpt,
                failure_reason: Some(format!("unstructured output: {reason}")),
                is_stopped_here: false,
                kind: JobResultKind::Unstructured,
                note: format!(
                    "The final message did not satisfy the structured review contract: {reason}. A structural check only; \
                     the excerpt is kept on the job."
                ),
                review: None,
                state: JobState::Finished,
                verdict: VerificationVerdict::Refuted,
            },
        }
    }

    /// The word for this end in the journal.
    pub(super) fn word(&self) -> &'static str {
        if self.is_stopped_here {
            "stopped"
        } else {
            self.state.as_str()
        }
    }

    /// What the row of the job says of it.
    pub(super) fn outcome(&self, ended: &Outcome, at: &str) -> stored::Outcome {
        // What the client did not say changes nothing that is there already.
        let said = |text: &Option<String>| text.clone().map_or(Field::Absent, |text| Field::Set(Some(text)));
        stored::Outcome {
            ended_at: Field::Set(Some(at.to_owned())),
            exit_code: Field::Set(ended.exit_code.map(i64::from)),
            failure_reason: Field::Set(self.failure_reason.clone()),
            model_resolved: said(&ended.resolved_model),
            native_session_id: said(&ended.native_session_id),
            result: Field::Set(Some(JobResult {
                excerpt: self.excerpt.clone(),
                kind: self.kind,
                review: self.review.clone(),
            })),
            usage: Field::Set(ended.usage.as_ref().map(|usage| json!(usage))),
            ..stored::Outcome::default()
        }
    }

    /// What the engine itself says of the job.
    pub(super) fn check(&self, job_id: &str, at: &str) -> NewEvaluation {
        NewEvaluation {
            evaluation_id: None,
            job_id: job_id.to_owned(),
            author: EvaluationAuthor::AutomatedCheck,
            author_label: Some(CHECKED_BY.to_owned()),
            checks: vec![CHECK.to_owned()],
            kind: EvaluationKind::Verification,
            note: Some(self.note.clone()),
            recorded_at: at.to_owned(),
            verdict: Verdict::Verification(self.verdict),
        }
    }
}
