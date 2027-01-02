//! `workAttempts.start`, `workAttempts.stop` and `workAttempts.release`. The engine decides and does each of them.

use ai_usage_contract::work_attempts::{self as contract, NamedAttempt};
use ai_usage_control::output::Output;
use serde_json::json;

use crate::operation::{Answer, Encoded, Failure};
use crate::project_group::complete;
use crate::services::Services;
use crate::work_routing::fitting;
use crate::work_routing::qualify::{OtherAnswer, Words};

const START: Words = Words {
    unanswered: "The engine could not start the review; it may be stopped or busy.",
    incomplete: "The engine did not complete the review command.",
    unfit: "The review could not be started.",
};

const STOP: Words = Words {
    unanswered: "The stop request did not complete; check the attempt before trying again.",
    incomplete: "The engine did not complete the stop request.",
    unfit: "The stop request did not complete.",
};

const RELEASE: Words = Words {
    unanswered: "The engine could not record the release; it may be stopped or busy.",
    incomplete: "The engine did not complete the release command.",
    unfit: "The release could not be recorded.",
};

impl Answer<contract::Start> for Services {
    async fn answer(&self, request: contract::NewReview) -> Result<Encoded<contract::Start>, Failure> {
        let refused = |cause| START.refuse::<contract::Start>(cause);
        let command = json!({
            "action": request.action,
            "candidateId": request.candidate_id,
            "command": "start-review-attempt",
            "target": request.target,
        });
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::ReviewAttempt { attempt, refusal } = output else {
            return Err(refused(OtherAnswer.into()));
        };
        let started = match refusal {
            Some(refusal) => json!({
                "error": { "message": refusal.message, "reason": refusal.reason, "tag": "Refused" },
                "ok": false,
            }),
            None => json!({
                "data": { "attemptId": attempt.attempt_id, "reused": attempt.reused, "state": attempt.state },
                "ok": true,
            }),
        };
        fitting(started, |unfit| refused(unfit.into()))
    }
}

impl Answer<contract::Stop> for Services {
    async fn answer(&self, request: NamedAttempt) -> Result<Encoded<contract::Stop>, Failure> {
        let refused = |cause| STOP.refuse::<contract::Stop>(cause);
        let command = json!({ "attemptId": request.attempt_id, "command": "stop-review-attempt" });
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::ReviewAttemptStop { attempt_id, result } = output else {
            return Err(refused(OtherAnswer.into()));
        };
        let stopped = json!({ "attemptId": attempt_id, "result": result });
        fitting(stopped, |unfit| refused(unfit.into()))
    }
}

impl Answer<contract::Release> for Services {
    async fn answer(&self, request: NamedAttempt) -> Result<Encoded<contract::Release>, Failure> {
        let refused = |cause| RELEASE.refuse::<contract::Release>(cause);
        let command = json!({ "attemptId": request.attempt_id, "command": "release-review-reservation" });
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::ReviewReservationRelease {
            attempt_id,
            evidence,
            pids,
            released_at,
            result,
        } = output
        else {
            return Err(refused(OtherAnswer.into()));
        };
        let released = json!({
            "attemptId": attempt_id,
            "evidence": evidence,
            "pids": pids,
            "releasedAt": released_at,
            "result": result,
        });
        fitting(released, |unfit| refused(unfit.into()))
    }
}
