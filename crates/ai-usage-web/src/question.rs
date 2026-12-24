//! What the operations on a named revision have in common: the Sessions that they look at, and what they answer when the
//! store does not.

use ai_usage_contract::choice::Is;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::read::{FailedRead, ReadError as ToldError, ReadErrorTag};
use ai_usage_contract::session::{self as contract, ExactValues};
use ai_usage_contract::text::Instant;
use ai_usage_domain::usage_row::SessionOrigin;
use ai_usage_reports::scope::ReadError;
use ai_usage_store::StoreSnapshot;
use ai_usage_store::session_filter::{LocalTimeCell, SessionFilter};
use serde_json::Value;

use crate::operation::Failure;
use crate::output::tell_failure;
use crate::services::Services;

/// What an answer repeats of its question.
pub(crate) struct Question {
    pub(crate) fingerprint: String,
    pub(crate) revision: String,
}

impl Question {
    pub(crate) fn new(fingerprint: String, revision: &str) -> Self {
        Self {
            fingerprint,
            revision: revision.to_owned(),
        }
    }

    /// What stands around the data of an answer. Its length only depends on these two.
    pub(crate) fn bytes_around(&self) -> usize {
        r#"{"data":,"ok":true,"requestFingerprint":,"revision":}"#.len()
            + Value::from(self.fingerprint.as_str()).to_string().len()
            + Value::from(self.revision.as_str()).to_string().len()
    }

    pub(crate) fn failed<O: Operation>(&self, error: &ReadError) -> FailedRead {
        tell_failure(O::ID, &error.to_string());
        if error.is_of_gone_revision() {
            return self.failure(
                ReadErrorTag::RevisionExpired,
                "The requested report revision is unavailable.",
            );
        }
        self.query_failed()
    }

    pub(crate) fn query_failed(&self) -> FailedRead {
        self.failure(ReadErrorTag::QueryFailed, "The report query could not be completed.")
    }

    fn failure(&self, tag: ReadErrorTag, message: &str) -> FailedRead {
        FailedRead {
            error: ToldError {
                message: message.to_owned(),
                revision: self.revision.clone(),
                tag,
            },
            ok: Is,
            request_fingerprint: self.fingerprint.clone(),
            revision: self.revision.clone(),
        }
    }
}

impl Services {
    /// Reads a revision with the time it is.
    pub(crate) async fn read_revision<T: Send + 'static>(
        &self,
        read: impl FnOnce(&StoreSnapshot, i64) -> Result<T, ReadError> + Send + 'static,
    ) -> Result<Result<T, ReadError>, Failure> {
        let clock = self.clock;
        self.read_served(move |snapshot| read(snapshot, clock.now().as_millisecond()))
            .await
    }
}

pub(crate) fn filter_of(filters: contract::SessionFilters, range: contract::SessionRange) -> SessionFilter {
    let contract::SessionFilters {
        fields,
        harness,
        local_time_cell,
        machine,
        origin,
        query,
    } = filters;
    let values = |values: Option<ExactValues>| values.map(ExactValues::into_list).unwrap_or_default();
    let instant = |instant: Option<Instant>| {
        instant.and_then(|instant| ai_usage_domain::instant::Instant::from_ms(instant.epoch_ms()))
    };
    SessionFilter {
        campaign_keys: values(fields.campaign),
        harnesses: harness,
        local_time: local_time_cell.map(|cell| LocalTimeCell {
            hour: cell.hour,
            weekday: cell.weekday,
        }),
        machine_ids: machine,
        model_keys: values(fields.model),
        origins: origin.unwrap_or_default().into_iter().map(origin_of).collect(),
        project_keys: values(fields.project),
        providers: values(fields.provider),
        text: query,
        from: instant(range.from),
        to: instant(range.to),
    }
}

const fn origin_of(origin: contract::SessionOrigin) -> SessionOrigin {
    match origin {
        contract::SessionOrigin::Human => SessionOrigin::Human,
        contract::SessionOrigin::Subagent => SessionOrigin::Subagent,
        contract::SessionOrigin::Classifier => SessionOrigin::Classifier,
    }
}
