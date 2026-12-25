//! What the operations on a named revision have in common: the Sessions that they look at, and what they answer when the
//! store does not.

use ai_usage_contract::answer::Unwritten;
use ai_usage_contract::choice::Is;
use ai_usage_contract::operation::{MAXIMUM_BODY_BYTES, Operation};
use ai_usage_contract::read::{FailedRead, ReadError as ToldError, ReadErrorTag};
use ai_usage_contract::refusal::Refusal;
use ai_usage_contract::session::{self as contract, ExactValues};
use ai_usage_contract::text::Instant;
use ai_usage_domain::usage_row::SessionOrigin;
use ai_usage_reports::scope::ReadError;
use ai_usage_store::StoreSnapshot;
use ai_usage_store::session_filter::{LocalTimeCell, SessionFilter};
use serde_json::Value;

use crate::operation::{Encoded, Failure};
use crate::services::Services;

/// What an answer repeats of its question.
#[derive(Clone)]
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

    /// Writes the answer, unless it is too large. When its data alone passes the limit, the page is told that the question
    /// failed and can ask for less. When only the whole does, the operation refuses. An operation may allow more than what is
    /// ever sent.
    fn encoded<O: Operation>(
        &self,
        answer: &O::Answer,
        failed: fn(FailedRead) -> O::Answer,
        unavailable: Refusal,
    ) -> Result<Told<O>, Failure> {
        // What stands around the data, whose length only depends on these two.
        let envelope = r#"{"data":,"ok":true,"requestFingerprint":,"revision":}"#.len()
            + Value::from(self.fingerprint.as_str()).to_string().len()
            + Value::from(self.revision.as_str()).to_string().len();
        match Encoded::within(answer, O::MAXIMUM_ANSWER_BYTES + envelope) {
            Ok(encoded) if encoded.len() > O::MAXIMUM_ANSWER_BYTES => {
                let cause = format!("its answer has {} bytes", encoded.len());
                Err(Failure::new(unavailable, cause))
            }
            Ok(encoded) if encoded.len() > MAXIMUM_BODY_BYTES => {
                let cause = format!("its answer has {} bytes", encoded.len());
                Err(Failure::too_large_to_send(cause))
            }
            Ok(encoded) => Ok((encoded, None)),
            Err(Unwritten::TooLarge(_)) => {
                let failure = self.query_failed();
                let tag = failure.error.tag;
                Ok((Encoded::of(&failed(failure))?, Some(tag)))
            }
            Err(Unwritten::Json(error)) => Err(Failure::new(Refusal::invalid_answer(), error)),
        }
    }

    fn failed(&self, error: &ReadError) -> FailedRead {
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

/// An answer, and why the question failed when it says that it did.
pub(crate) type Told<O> = (Encoded<O>, Option<ReadErrorTag>);

impl Services {
    /// Reads a revision with the time it is. Of what was read `describe` makes the answer, on the thread that read it, and
    /// `failed` makes one of why there is none. `unavailable` refuses an answer that is too large.
    pub(crate) async fn answer_from_revision<O: Operation<Answer: 'static> + 'static, T>(
        &self,
        question: Question,
        read: impl FnOnce(&StoreSnapshot, i64) -> Result<T, ReadError> + Send + 'static,
        describe: impl FnOnce(T, &Question) -> Result<O::Answer, Failure> + Send + 'static,
        failed: fn(FailedRead) -> O::Answer,
        unavailable: Refusal,
    ) -> Result<Encoded<O>, Failure> {
        let told = self.told_from_revision(question, read, describe, failed, unavailable);
        told.await.map(|(answer, _)| answer)
    }

    /// The same, with the reason when the answer says that the question failed.
    pub(crate) async fn told_from_revision<O: Operation<Answer: 'static> + 'static, T>(
        &self,
        question: Question,
        read: impl FnOnce(&StoreSnapshot, i64) -> Result<T, ReadError> + Send + 'static,
        describe: impl FnOnce(T, &Question) -> Result<O::Answer, Failure> + Send + 'static,
        failed: fn(FailedRead) -> O::Answer,
        unavailable: Refusal,
    ) -> Result<Told<O>, Failure> {
        let clock = self.clock;
        let asked = question.clone();
        let read = self.read_served(move |snapshot| {
            let read = read(snapshot, clock.now().as_millisecond())?;
            Ok(describe(read, &question).and_then(|answer| question.encoded(&answer, failed, unavailable)))
        });
        match read.await? {
            Ok(answer) => answer,
            Err(error) => {
                let failure = asked.failed(&error);
                let tag = failure.error.tag;
                Ok((Encoded::of(&failed(failure))?, Some(tag)))
            }
        }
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
