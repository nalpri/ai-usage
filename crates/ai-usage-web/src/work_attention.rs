//! `work.attention`.

use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::work_attention::{self as contract, AttentionQuery, AttentionScope};
use ai_usage_platform::event_log::Cause;
use ai_usage_store::StoreError;
use ai_usage_work::attention::{self, Selection};
use ai_usage_work::issues::Here;

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;
use crate::work_routing::{Named, fitting, incompatibility};

impl Answer<contract::Attention> for Services {
    async fn answer(&self, request: AttentionQuery) -> Result<Encoded<contract::Attention>, Failure> {
        let now = self.clock.now().into();
        let zone = self.zone.clone();
        let read = self.read_served(move |snapshot| {
            let here = Here {
                machine: request.machine_id.as_deref(),
                zone: &zone,
            };
            let mut query = attention::Query::new(here, now);
            query.scope = match &request.scope {
                None => Selection::All,
                Some(AttentionScope::Checkouts(scope)) => Selection::Checkouts(&scope.checkout_paths),
                Some(AttentionScope::ProjectLabel(scope)) => Selection::Project(&scope.project_label),
            };
            if let Some(limit) = request.limit {
                query.limit = usize::try_from(limit).unwrap_or(usize::MAX);
            }
            if let Some(days) = request.since_days {
                query.since_days = days.into();
            }
            let dataset = attention::query(snapshot, query)?;
            Ok(fitting(dataset, |unfit| {
                Failure::new(refusal(Family::Unavailable, "Work attention is unavailable."), unfit)
            }))
        });
        read.await?.map_err(unread)?
    }
}

fn refusal(family: Family, message: &'static str) -> Refusal {
    Refusal::of_operation::<contract::Attention>(family, message, None)
}

fn unread(error: StoreError) -> Failure {
    let (family, message) = match incompatibility(&error) {
        Some(message) => (Family::IncompatibleStore, message),
        None => (
            Family::Unavailable,
            "Work attention could not be read from the usage store.",
        ),
    };
    let cause = Cause::new("WorkAttentionReadError").with_code(family.as_str());
    Failure::new(refusal(family, message), Named::new(cause, error))
}
