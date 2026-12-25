//! `report.focusedSupport`.

use ai_usage_contract::choice::Is;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::report as contract;
use ai_usage_reports::support::{focused_support, support_fingerprint};

use super::unanswerable;
use crate::operation::{Answer, Encoded, Failure};
use crate::question::Question;
use crate::services::Services;

type Id = contract::FocusedSupport;

impl Answer<Id> for Services {
    async fn answer(&self, request: contract::SupportRequest) -> Result<Encoded<Id>, Failure> {
        let revision = request.revision.as_str().to_owned();
        self.answer_from_revision(
            Question::new(support_fingerprint(&revision), &revision),
            move |snapshot, now| Ok(focused_support(snapshot, &revision, now)?),
            |support, question| {
                let data = serde_json::from_value(support).map_err(|error| unanswerable(&error.to_string()))?;
                Ok(contract::SupportResult::Read(contract::ReadSupport {
                    data: Box::new(data),
                    ok: Is,
                    request_fingerprint: question.fingerprint.clone(),
                    revision: question.revision.clone(),
                }))
            },
            contract::SupportResult::Failed,
            Refusal::of_operation::<Id>(
                Family::IncompatibleStore,
                "The requested report support data is unavailable.",
                None,
            ),
        )
        .await
    }
}
