//! `session.page`, `session.campaignChildren`, `session.neighbors` and `session.lookup`.

use std::sync::Arc;

use ai_usage_contract::answer::Unwritten;
use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::session as contract;
use ai_usage_contract::text::{Instant, Revision};
use ai_usage_domain::campaigns::CampaignChronology;
use ai_usage_domain::usage_row::SessionOrigin;
use ai_usage_reports::sessions::{
    ChildrenPage, SessionPage, SessionQuery, SessionReadError, SessionReference, campaign_children, session,
    session_neighbors,
};
use ai_usage_store::session_filter::{LocalTimeCell, SessionFilter, SessionSort};
use ai_usage_store::session_read::{ServedCampaign, SessionSource};
use ai_usage_store::session_row::SessionRow;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::operation::{Answer, Encoded, Failure};
use crate::output::tell_failure;
use crate::services::Services;

impl Answer<contract::Page> for Services {
    async fn answer(&self, request: contract::SessionQuery) -> Result<Encoded<contract::Page>, Failure> {
        let query = query_of(request);
        let question = Question::new(query.page_fingerprint(), query.revision());
        let lists = Arc::clone(&self.sessions);
        self.read_sessions(
            question,
            move |snapshot, now| lists.page(snapshot, &query, now),
            |page, question| {
                Ok(contract::SessionPageResult::Read(contract::ReadSessionPage {
                    data: page_of(page, question)?,
                    ok: Is,
                    request_fingerprint: question.fingerprint.clone(),
                    revision: question.revision.clone(),
                }))
            },
            contract::SessionPageResult::Failed,
        )
        .await
    }
}

impl Answer<contract::CampaignChildren> for Services {
    async fn answer(
        &self,
        request: contract::SessionCampaignChildrenRequest,
    ) -> Result<Encoded<contract::CampaignChildren>, Failure> {
        let contract::SessionCampaignChildrenRequest { campaign_key, query } = request;
        let query = query_of(query);
        let question = Question::new(query.children_fingerprint(&campaign_key), query.revision());
        let key = campaign_key.clone();
        self.read_sessions(
            question,
            move |snapshot, now| campaign_children(snapshot, &query, &key, now),
            |page, question| {
                Ok(contract::SessionCampaignChildrenResult::Read(
                    contract::ReadSessionCampaignChildren {
                        data: children_of(page, campaign_key, question)?,
                        ok: Is,
                        request_fingerprint: question.fingerprint.clone(),
                        revision: question.revision.clone(),
                    },
                ))
            },
            contract::SessionCampaignChildrenResult::Failed,
        )
        .await
    }
}

impl Answer<contract::Neighbors> for Services {
    async fn answer(&self, request: contract::SessionNeighborRequest) -> Result<Encoded<contract::Neighbors>, Failure> {
        let contract::SessionNeighborRequest { query, row_id } = request;
        let query = query_of(query);
        let question = Question::new(query.neighbors_fingerprint(&row_id), query.revision());
        self.read_sessions(
            question,
            move |snapshot, now| session_neighbors(snapshot, &query, &row_id, now),
            |neighbors, question| {
                let found = neighbors.is_some();
                let (previous, next) = neighbors.map_or((None, None), |neighbors| (neighbors.previous, neighbors.next));
                Ok(contract::SessionNeighborResult::Read(contract::ReadSessionNeighbors {
                    data: contract::SessionNeighbors {
                        found,
                        next: next.map(row_of).transpose()?.map(Box::new),
                        previous: previous.map(row_of).transpose()?.map(Box::new),
                        request_fingerprint: question.fingerprint.clone(),
                        revision: question.revision.clone(),
                    },
                    ok: Is,
                    request_fingerprint: question.fingerprint.clone(),
                    revision: question.revision.clone(),
                }))
            },
            contract::SessionNeighborResult::Failed,
        )
        .await
    }
}

impl Answer<contract::Lookup> for Services {
    async fn answer(&self, request: contract::SessionLookupRequest) -> Result<Encoded<contract::Lookup>, Failure> {
        let question = Question::new(reference_to(&request).fingerprint(), &request.revision);
        // The request takes any text for a revision, and the store only the names it gives.
        if Revision::parse(&request.revision).is_none() {
            return Err(Failure::new(
                unavailable::<contract::Lookup>(),
                "the revision that it names is none",
            ));
        }
        self.read_sessions(
            question,
            move |snapshot, now| session(snapshot, reference_to(&request), now),
            |row, question| {
                Ok(contract::SessionLookupResult::Read(contract::ReadSession {
                    data: contract::FoundSession {
                        found: row.is_some(),
                        request_fingerprint: question.fingerprint.clone(),
                        revision: question.revision.clone(),
                        row: row.map(row_of).transpose()?.map(Box::new),
                    },
                    ok: Is,
                    request_fingerprint: question.fingerprint.clone(),
                    revision: question.revision.clone(),
                }))
            },
            contract::SessionLookupResult::Failed,
        )
        .await
    }
}

impl Services {
    /// Reads the store with the time it is, and writes the answer: `describe` makes it of what was read, `failed` of why
    /// nothing was.
    async fn read_sessions<O: Operation<Answer: 'static> + 'static, T>(
        &self,
        question: Question,
        read: impl FnOnce(&StoreSnapshot, i64) -> Result<T, SessionReadError> + Send + 'static,
        describe: impl FnOnce(T, &Question) -> Result<O::Answer, Failure> + Send + 'static,
        failed: fn(contract::FailedSessionRead) -> O::Answer,
    ) -> Result<Encoded<O>, Failure> {
        let clock = self.clock;
        let asked = question.clone();
        let read = self.read_served(move |snapshot| {
            let read = read(snapshot, clock.now().as_millisecond())?;
            Ok(describe(read, &question).and_then(|answer| question.encoded(&answer, failed)))
        });
        match read.await? {
            Ok(answer) => answer,
            Err(error) => Encoded::of(&failed(asked.failed::<O>(&error))),
        }
    }
}

/// What an answer repeats of its question.
#[derive(Clone)]
struct Question {
    fingerprint: String,
    revision: String,
}

impl Question {
    fn new(fingerprint: String, revision: &str) -> Self {
        Self {
            fingerprint,
            revision: revision.to_owned(),
        }
    }

    /// Writes the answer, unless it is too large. When its data alone passes the limit, the page is told that the question
    /// failed and can ask for less. When only the whole does, the operation refuses.
    fn encoded<O: Operation>(
        &self,
        answer: &O::Answer,
        failed: fn(contract::FailedSessionRead) -> O::Answer,
    ) -> Result<Encoded<O>, Failure> {
        // What stands around the data, whose length only depends on these two.
        let envelope = r#"{"data":,"ok":true,"requestFingerprint":,"revision":}"#.len()
            + Value::from(self.fingerprint.as_str()).to_string().len()
            + Value::from(self.revision.as_str()).to_string().len();
        match Encoded::within(answer, O::MAXIMUM_ANSWER_BYTES + envelope) {
            Ok(encoded) if encoded.len() > O::MAXIMUM_ANSWER_BYTES => {
                let cause = format!("its answer has {} bytes", encoded.len());
                Err(Failure::new(unavailable::<O>(), cause))
            }
            Ok(encoded) => Ok(encoded),
            Err(Unwritten::TooLarge(_)) => {
                let cause = format!("its data has more than {} bytes", O::MAXIMUM_ANSWER_BYTES);
                tell_failure(O::ID, &cause);
                Encoded::of(&failed(self.query_failed()))
            }
            Err(Unwritten::Json(error)) => Err(Failure::new(Refusal::invalid_answer(), error)),
        }
    }

    fn failed<O: Operation>(&self, error: &SessionReadError) -> contract::FailedSessionRead {
        tell_failure(O::ID, &error.to_string());
        match error {
            SessionReadError::Store(error) if is_gone(error) => self.failure(
                contract::SessionReadErrorTag::RevisionExpired,
                "The requested report revision is unavailable.",
            ),
            SessionReadError::Store(_) | SessionReadError::Cursor | SessionReadError::Answer(_) => self.query_failed(),
        }
    }

    fn query_failed(&self) -> contract::FailedSessionRead {
        self.failure(
            contract::SessionReadErrorTag::QueryFailed,
            "The report query could not be completed.",
        )
    }

    fn failure(&self, tag: contract::SessionReadErrorTag, message: &str) -> contract::FailedSessionRead {
        contract::FailedSessionRead {
            error: contract::SessionReadError {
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

fn is_gone(error: &StoreError) -> bool {
    matches!(
        error.reason(),
        StoreErrorReason::RevisionExpired | StoreErrorReason::RevisionUnavailable
    )
}

fn unavailable<O: Operation>() -> Refusal {
    let subject = match O::ID {
        "session.page" => "The exact Session page",
        "session.neighbors" => "The exact Session neighbor query",
        "session.lookup" => "The exact Session lookup",
        _ => "The exact Session campaign query",
    };
    Refusal::of_operation::<O>(
        Family::IncompatibleStore,
        format!("{subject} is unavailable for this report store."),
        Some("incompatible-store"),
    )
}

fn query_of(request: contract::SessionQuery) -> SessionQuery {
    let contract::SessionQuery {
        cursor,
        filters,
        page_size,
        range,
        revision,
        sort,
    } = request;
    let contract::SessionFilters {
        fields,
        harness,
        local_time_cell,
        machine,
        origin,
        query,
    } = filters;
    let values =
        |values: Option<contract::ExactValues>| values.map(contract::ExactValues::into_list).unwrap_or_default();
    let instant = |instant: Option<Instant>| {
        instant.and_then(|instant| ai_usage_domain::instant::Instant::from_ms(instant.epoch_ms()))
    };
    let filter = SessionFilter {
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
    };
    let sort = sort
        .into_iter()
        .map(|sort| SessionSort {
            field: sort.id.0,
            is_descending: sort.desc,
        })
        .collect();
    SessionQuery::new(revision.as_str().to_owned(), filter, sort, page_size, cursor)
}

const fn origin_of(origin: contract::SessionOrigin) -> SessionOrigin {
    match origin {
        contract::SessionOrigin::Human => SessionOrigin::Human,
        contract::SessionOrigin::Subagent => SessionOrigin::Subagent,
        contract::SessionOrigin::Classifier => SessionOrigin::Classifier,
    }
}

fn reference_to(request: &contract::SessionLookupRequest) -> SessionReference<'_> {
    SessionReference {
        revision: &request.revision,
        row_id: &request.row_id,
        source: request.source.as_ref().map(|source| SessionSource {
            harness: &source.harness,
            machine_id: &source.machine_id,
            source_session_id: &source.source_session_id,
        }),
    }
}

fn page_of(page: SessionPage, question: &Question) -> Result<contract::SessionPage, Failure> {
    let SessionPage {
        totals,
        campaigns,
        next_cursor,
    } = page;
    let item = |ServedCampaign { key, chronology, row }| {
        Ok(contract::SessionPageItem {
            campaign_key: key,
            chronology: chronology_of(chronology)?,
            kind: contract::SessionPageItemKind::Campaign,
            row: Box::new(row_of(row)?),
        })
    };
    Ok(contract::SessionPage {
        item_count: count_of(totals.campaigns)?,
        items: campaigns.into_iter().map(item).collect::<Result<_, Failure>>()?,
        next_cursor,
        request_fingerprint: question.fingerprint.clone(),
        revision: question.revision.clone(),
        session_count: count_of(totals.sessions)?,
    })
}

fn children_of(
    page: ChildrenPage,
    campaign_key: String,
    question: &Question,
) -> Result<contract::SessionCampaignChildren, Failure> {
    let ChildrenPage { children, next_cursor } = page;
    Ok(contract::SessionCampaignChildren {
        campaign_key,
        item_count: count_of(children.shown)?,
        items: children.rows.into_iter().map(row_of).collect::<Result<_, Failure>>()?,
        next_cursor,
        request_fingerprint: question.fingerprint.clone(),
        revision: question.revision.clone(),
        root: children.root.map(row_of).transpose()?.map(Box::new),
        session_count: count_of(children.matched)?,
    })
}

fn row_of(row: SessionRow) -> Result<contract::SessionRow, Failure> {
    described(Value::Object(row.into_members()))
}

fn chronology_of(chronology: CampaignChronology) -> Result<contract::CampaignChronology, Failure> {
    described(serde_json::to_value(chronology).map_err(|error| Failure::new(Refusal::invalid_answer(), error))?)
}

fn count_of(count: u64) -> Result<Count, Failure> {
    Count::new(count).ok_or_else(|| Failure::from(Refusal::invalid_answer()))
}

/// What the store gives has the same rules as what the API describes. A value that the description does not have is a
/// defect of this program.
fn described<T: DeserializeOwned>(value: Value) -> Result<T, Failure> {
    serde_json::from_value(value).map_err(|error| Failure::new(Refusal::invalid_answer(), error))
}
