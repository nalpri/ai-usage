//! `delegation.saveSettings`, `delegation.simulate`, `delegation.cancel` and `delegation.recordAcceptance`. The engine
//! decides and does each of them, and this server records nothing itself.

use std::error::Error;

use ai_usage_contract::delegation as contract;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, PlacedIssue, Refusal};
use ai_usage_control::error::ContractError;
use ai_usage_control::output::{ConfigurationWrite, EvaluationRefusal, Output, Refused};
use ai_usage_work::delegation::stored::StoredQualification;
use serde_json::{Value, json};

use crate::operation::{Answer, Encoded, Failure};
use crate::project_group::complete;
use crate::services::Services;
use crate::work_routing::qualify::{OtherAnswer, UNSENT};
use crate::work_routing::{Named, Unfit, fitting};

const SAVE: Words = Words {
    unanswered: "The engine could not write the configuration; it may be stopped or busy.",
    incomplete: "The engine did not complete the configuration write.",
    unfit: "The delegation settings could not be written.",
    reason: "delegation-save-unavailable",
};

const SIMULATE: Words = Words {
    unanswered: "The engine could not qualify the delegation; it may be stopped or busy.",
    incomplete: "The engine did not complete the delegation qualification.",
    unfit: "The delegation could not be simulated.",
    reason: "delegation-simulation-unavailable",
};

const CANCEL: Words = Words {
    unanswered: "The engine could not record the cancellation; it may be stopped or busy.",
    incomplete: "The engine did not complete the cancellation.",
    unfit: "The cancellation could not be recorded.",
    reason: "delegation-cancel-unavailable",
};

const RECORD: Words = Words {
    unanswered: "The engine could not record the acceptance; it may be stopped or busy.",
    incomplete: "The engine did not complete the acceptance.",
    unfit: "The acceptance could not be recorded.",
    reason: "delegation-acceptance-unavailable",
};

/// What a simulation is for when nobody says it.
const SIMULATED_OBJECTIVE: &str = "Policy simulation";

impl Answer<contract::SaveSettings> for Services {
    async fn answer(&self, request: contract::SettingsChange) -> Result<Encoded<contract::SaveSettings>, Failure> {
        let refused = |cause| SAVE.refuse::<contract::SaveSettings>(cause);
        let mut command = json!(request);
        command["command"] = json!("update-delegation-config");
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::DelegationConfig {
            issues,
            result,
            revision,
        } = output
        else {
            return Err(refused(OtherAnswer.into()));
        };
        match result {
            ConfigurationWrite::Written => {
                let saved = json!({ "issues": [], "result": result, "revision": revision });
                fitting(saved, |unfit| refused(unfit.into()))
            }
            ConfigurationWrite::RevisionConflict => {
                let message = "The configuration changed since it was read; re-read it and retry.";
                let family = Family::ConflictWithRevision;
                let conflict =
                    Refusal::of_operation::<contract::SaveSettings>(family, message, Some(REVISION_CONFLICT));
                Err(conflict.at_revision(revision).into())
            }
            ConfigurationWrite::Invalid => {
                let message = "The engine refused the configuration; the issues name the entries by config path.";
                let family = Family::InvalidInputWithIssues;
                let refusal =
                    Refusal::of_operation::<contract::SaveSettings>(family, message, Some("invalid-configuration"));
                let issues = issues.into_iter().map(|issue| PlacedIssue {
                    path: issue.path,
                    reason: issue.reason,
                });
                Err(refusal.with_issues(issues.collect()).into())
            }
        }
    }
}

const REVISION_CONFLICT: &str = "revision-conflict";

impl Answer<contract::Simulate> for Services {
    async fn answer(&self, request: contract::Simulation) -> Result<Encoded<contract::Simulate>, Failure> {
        let refused = |cause| SIMULATE.refuse::<contract::Simulate>(cause);
        let command = json!({
            "command": "qualify-delegation",
            "purpose": "simulation",
            "request": {
                "action": "read-only-review",
                "checkout": { "path": request.checkout_path },
                "constraints": [],
                "criteria": [],
                "objective": request.objective.as_deref().unwrap_or(SIMULATED_OBJECTIVE),
                "schemaVersion": 1,
                "scope": request.scope,
                "taskCategory": request.task_category,
            },
        });
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::DelegationQualification { qualification } = output else {
            return Err(refused(OtherAnswer.into()));
        };
        let decided = Value::Object(qualification.document().clone());
        let Some(decided) = StoredQualification::read(&decided) else {
            let message = "The engine answered a qualification this version cannot read.";
            let reason = Some("qualification-unreadable");
            return Err(Refusal::of_operation::<contract::Simulate>(Family::Unavailable, message, reason).into());
        };
        fitting(json!(decided), |unfit| refused(unfit.into()))
    }
}

impl Answer<contract::Cancel> for Services {
    async fn answer(&self, request: contract::JobToCancel) -> Result<Encoded<contract::Cancel>, Failure> {
        let refused = |cause| CANCEL.refuse::<contract::Cancel>(cause);
        let command = json!({ "command": "cancel-delegation", "jobId": request.job_id });
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::DelegationCancel { job_id, result, state } = output else {
            return Err(refused(OtherAnswer.into()));
        };
        let cancelled = json!({ "jobId": job_id, "result": result, "state": state });
        fitting(cancelled, |unfit| refused(unfit.into()))
    }
}

impl Answer<contract::RecordAcceptance> for Services {
    /// Whoever has the page is the person at this machine, so the author is said here. The page cannot name another one.
    async fn answer(&self, request: contract::NewAcceptance) -> Result<Encoded<contract::RecordAcceptance>, Failure> {
        let refused = |cause| RECORD.refuse::<contract::RecordAcceptance>(cause);
        let mut acceptance = json!({ "kind": "acceptance", "verdict": request.verdict });
        if let Some(note) = request.note {
            acceptance["note"] = json!(note);
        }
        let command = json!({
            "author": "operator",
            "authorLabel": "web",
            "command": "record-delegation-evaluation",
            "evaluation": acceptance,
            "jobId": request.job_id,
        });
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::DelegationEvaluation { evaluation_id, refusal } = output else {
            return Err(refused(OtherAnswer.into()));
        };
        if let Some(refusal) = refusal {
            return Err(unrecorded(refusal).into());
        }
        let Some(evaluation_id) = evaluation_id else {
            return Err(refused(OtherAnswer.into()));
        };
        fitting(json!({ "evaluationId": evaluation_id }), |unfit| refused(unfit.into()))
    }
}

/// Why the engine did not take the verdict, in its words.
fn unrecorded(refused: Refused<EvaluationRefusal>) -> Refusal {
    let refusal =
        |family, reason| Refusal::of_operation::<contract::RecordAcceptance>(family, refused.message, Some(reason));
    match refused.reason {
        EvaluationRefusal::Invalid => {
            refusal(Family::InvalidInputWithIssues, "invalid-evaluation").with_issues(Vec::new())
        }
        EvaluationRefusal::NotEnded => refusal(Family::ConflictWithRevision, REVISION_CONFLICT),
        EvaluationRefusal::NotFound => refusal(Family::Unavailable, "job-not-found"),
    }
}

/// What a page is told when it gets no answer to a command about delegations.
struct Words {
    /// The engine was not reached, or did not say what came of it. It may have done it all the same.
    unanswered: &'static str,
    /// It said something else.
    incomplete: &'static str,
    /// The command was not sent, or the contract does not allow the answer.
    unfit: &'static str,
    /// The same as `unfit`, in one word.
    reason: &'static str,
}

impl Words {
    fn refuse<O: Operation>(&self, cause: Box<dyn Error + Send + Sync>) -> Failure {
        let unavailable = |message, reason| Refusal::of_operation::<O>(Family::Unavailable, message, Some(reason));
        if cause.is::<Unfit>() {
            return Failure::new(unavailable(self.unfit, self.reason), cause);
        }
        if cause.is::<ContractError>() {
            return Failure::new(unavailable(self.unfit, self.reason), Named::new(UNSENT, cause));
        }
        if cause.is::<OtherAnswer>() {
            return unavailable(self.incomplete, "engine-did-not-complete").into();
        }
        let reason = Some("engine-unavailable");
        Refusal::of_operation::<O>(Family::EngineUnavailable, self.unanswered, reason).into()
    }
}
