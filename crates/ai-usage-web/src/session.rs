//! `session.page`, `session.campaignChildren`, `session.neighbors`, `session.lookup`, `session.detail` and `session.vcs`.

mod detail;
mod vcs;
#[cfg(test)]
pub(crate) use detail::held;
pub(crate) use detail::{Histories, keep_defects_private};
pub(crate) use vcs::PullRequests;

use std::sync::{Arc, OnceLock};

use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::read::FailedRead;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::session as contract;
use ai_usage_contract::text::Revision;
use ai_usage_domain::campaigns::CampaignChronology;
use ai_usage_reports::scope::ReadError;
use ai_usage_reports::sessions::{
    ChildrenPage, SessionPage, SessionQuery, SessionReference, campaign_children, session, session_neighbors,
};
use ai_usage_store::StoreSnapshot;
use ai_usage_store::session_filter::SessionSort;
use ai_usage_store::session_read::{ServedCampaign, SessionSource};
use ai_usage_store::session_row::SessionRow;
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::events::{ListEvent, Listed};
use crate::operation::{Answer, Encoded, Failure};
use crate::question::{Question, filter_of};
use crate::services::Services;

impl Answer<contract::Page> for Services {
    async fn answer(&self, request: contract::SessionQuery) -> Result<Encoded<contract::Page>, Failure> {
        let (has_cursor, page_size) = (request.cursor.is_some(), request.page_size);
        let query = query_of(request);
        let question = Question::new(query.page_fingerprint(), query.revision());
        let event = ListEvent::begin(self.log(), &question);
        let (reading, describing) = (event.reading(), event.within());
        let listed = Arc::new(OnceLock::new());
        let held = Arc::clone(&listed);
        let lists = Arc::clone(&self.sessions);
        let told = self.told_from_revision(
            question,
            move |snapshot, now| {
                let page = lists.page(snapshot, &query, now);
                // One that failed may have been given up because nobody waits for it any more, which the event knows.
                if page.is_ok() {
                    reading.end();
                }
                page
            },
            move |page, question| {
                let parsing = describing.step("revision.parse");
                let data = page_of(page, question)?;
                let _is_first = held.set(Listed {
                    parsing,
                    has_cursor,
                    has_more: data.next_cursor.is_some(),
                    items: data.item_count.get(),
                    page_size: page_size.into(),
                    sessions: data.session_count.get(),
                });
                Ok(contract::SessionPageResult::Read(contract::ReadSessionPage {
                    data,
                    ok: Is,
                    request_fingerprint: question.fingerprint.clone(),
                    revision: question.revision.clone(),
                }))
            },
            contract::SessionPageResult::Failed,
            unavailable::<contract::Page>().into(),
        );
        let told = told.await;
        event.end(Arc::into_inner(listed).and_then(OnceLock::into_inner), &told);
        told.map(|(answer, _)| answer)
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
    /// Answers from the Sessions of a revision: `describe` makes the answer of what was read, `failed` of why nothing was.
    async fn read_sessions<O: Operation<Answer: 'static> + 'static, T>(
        &self,
        question: Question,
        read: impl FnOnce(&StoreSnapshot, i64) -> Result<T, ReadError> + Send + 'static,
        describe: impl FnOnce(T, &Question) -> Result<O::Answer, Failure> + Send + 'static,
        failed: fn(FailedRead) -> O::Answer,
    ) -> Result<Encoded<O>, Failure> {
        self.answer_from_revision(question, read, describe, failed, unavailable::<O>().into())
            .await
    }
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
    let sort = sort
        .into_iter()
        .map(|sort| SessionSort {
            field: sort.id.0,
            is_descending: sort.desc,
        })
        .collect();
    SessionQuery::new(
        revision.as_str().to_owned(),
        filter_of(filters, range),
        sort,
        page_size,
        cursor,
    )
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

pub(crate) fn row_of(row: SessionRow) -> Result<contract::SessionRow, Failure> {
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
