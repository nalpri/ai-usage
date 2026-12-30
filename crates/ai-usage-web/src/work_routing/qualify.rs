//! `workRouting.qualify`, and what the commands about reviews and delegations have in common.

use std::error::Error;

use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::work_routing as contract;
use ai_usage_control::error::ContractError;
use ai_usage_control::output::Output;
use ai_usage_platform::event_log::Cause;
use serde_json::json;

use super::{Named, Unfit, fitting};
use crate::operation::{Answer, Encoded, Failure};
use crate::project_group::complete;
use crate::services::Services;

const QUALIFY: Words = Words {
    unanswered: "The engine could not qualify the routing; it may be stopped or busy.",
    incomplete: "The engine did not complete the routing qualification.",
    unfit: "The routing could not be qualified.",
};

impl Answer<contract::Qualify> for Services {
    async fn answer(&self, request: contract::RoutingQuestion) -> Result<Encoded<contract::Qualify>, Failure> {
        let refused = |cause| QUALIFY.refuse::<contract::Qualify>(cause);
        let command = json!({ "command": "qualify-review-routing", "target": request.target });
        let output = complete(&self.engine, &command).await.map_err(refused)?;
        let Output::RoutingQualification { qualification } = output else {
            return Err(refused(OtherAnswer.into()));
        };
        fitting(json!(qualification), |unfit| refused(unfit.into()))
    }
}

/// The engine said something, and not what it was asked.
#[derive(Debug, thiserror::Error)]
#[error("the engine answered another command")]
pub(crate) struct OtherAnswer;

/// What the log of events says of a command that the engine would not have read, and that was not sent.
pub(crate) const UNSENT: Cause = Cause::new("UsageEngineContractError").with_code("invalid-contract");

/// What a page is told when it gets no answer to a command about a review or its routing.
pub(crate) struct Words {
    /// The engine was not reached, or did not say what came of it. It may have done it all the same.
    pub(crate) unanswered: &'static str,
    /// It said something else.
    pub(crate) incomplete: &'static str,
    /// The command was not sent, or the contract does not allow the answer.
    pub(crate) unfit: &'static str,
}

impl Words {
    pub(crate) fn refuse<O: Operation>(&self, cause: Box<dyn Error + Send + Sync>) -> Failure {
        let refused = |message| Refusal::of_operation::<O>(Family::EngineUnavailable, message, None);
        if cause.is::<Unfit>() {
            return Failure::new(refused(self.unfit), cause);
        }
        if cause.is::<ContractError>() {
            return Failure::new(refused(self.unfit), Named::new(UNSENT, cause));
        }
        let message = if cause.is::<OtherAnswer>() {
            self.incomplete
        } else {
            self.unanswered
        };
        let named = Cause::new("WorkEngineCommandError").with_code(Family::EngineUnavailable.as_str());
        Failure::new(refused(message), Named::new(named, cause))
    }
}
