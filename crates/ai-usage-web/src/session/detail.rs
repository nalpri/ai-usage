//! The chronology of a Session, from the history that its harness keeps on this machine. Only the identity of a published
//! row comes from the caller: the report says which harness and which Session that is.

mod histories;

use ai_usage_contract::bounds;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::session::{
    Detail, SessionDetailAvailable, SessionDetailAvailableStatus, SessionDetailCannotCompare,
    SessionDetailCannotCompareReason, SessionDetailCannotCompareStatus, SessionDetailComparableField,
    SessionDetailConsistency, SessionDetailDiffersFromReport, SessionDetailDiffersFromReportStatus,
    SessionDetailMatchesReport, SessionDetailMatchesReportStatus, SessionDetailRequest, SessionDetailResponse,
    SessionDetailUnavailable, SessionDetailUnavailableReason as Reason, SessionDetailUnavailableStatus,
};
use ai_usage_contract::text::{Instant, Revision};
use ai_usage_platform::clock::Clock;
use ai_usage_session_detail::{Consistency, Facts, Field, Harness, LocalSession, NotCompared, Unread};
use ai_usage_store::served::ServedRevision;
use ai_usage_store::session_anchor::{Locality, SessionAnchor};
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

#[cfg(test)]
pub(crate) use histories::held;
pub(crate) use histories::{Histories, keep_defects_private};

impl Answer<Detail> for Services {
    async fn answer(&self, request: SessionDetailRequest) -> Result<Encoded<Detail>, Failure> {
        let clock = self.clock;
        let revision = request.revision.clone();
        let read = self
            .read_served(move |snapshot| session_of(snapshot, &request, clock))
            .await?;
        let ReportedSession {
            anchor,
            facts,
            harness,
            source_session_id,
        } = match read {
            Ok(Ok(session)) => session,
            Ok(Err(why)) => return why.encoded(),
            Err(error) => return Unavailable::of_store(&error).encoded(),
        };
        // The snapshot and the reader's turn are free again. A history takes as long as it is long.
        let told = self
            .histories
            .tell(harness, source_session_id, &self.stopping, move |session| {
                available(&session, &facts, revision)
            })
            .await;
        match told {
            Ok(Some(answer)) => Ok(answer),
            Ok(None) => {
                // The date only adds to the answer, which stays without one when the store fails.
                let seen = self.read_served(move |snapshot| anchor.last_seen(snapshot)).await;
                let seen = seen.ok().and_then(Result::ok).flatten();
                Unavailable {
                    last_read_from_local_history_at: seen.and_then(|seen| Instant::parse(&seen.to_string())),
                    ..Unavailable::new(
                        Reason::NotFound,
                        format!(
                            "The local {} history for this session is no longer available.",
                            harness.label()
                        ),
                    )
                }
                .encoded()
            }
            Err(Unread::Unreadable) => Unavailable::new(
                Reason::HistoryUnavailable,
                format!("The local {} history could not be read safely.", harness.label()),
            )
            .encoded(),
            // Nobody is told of a read that its page gave up.
            Err(Unread::Cancelled) => Err(Failure::new(
                Refusal::of_operation::<Detail>(
                    Family::Unavailable,
                    "Session detail could not be read safely.",
                    Some("session-detail-unavailable"),
                ),
                "the server was told to stop",
            )),
        }
    }
}

/// Why a page gets no detail. The words are those of the TypeScript application, and hold nothing of the row or of a history.
struct Unavailable {
    reason: Reason,
    message: String,
    last_read_from_local_history_at: Option<Instant>,
}

impl Unavailable {
    fn new(reason: Reason, message: impl Into<String>) -> Self {
        Self {
            reason,
            message: message.into(),
            last_read_from_local_history_at: None,
        }
    }

    fn of_store(error: &StoreError) -> Self {
        if matches!(
            error.reason(),
            StoreErrorReason::RevisionExpired | StoreErrorReason::RevisionUnavailable
        ) {
            Self::new(Reason::RevisionExpired, "This report revision is no longer available.")
        } else {
            Self::of_unread_row()
        }
    }

    fn of_unread_row() -> Self {
        Self::new(Reason::HistoryUnavailable, "The report row could not be read safely.")
    }

    fn of_missing_provenance() -> Self {
        Self::new(
            Reason::ReportProvenanceUnavailable,
            "This report row does not include enough provenance to find local history.",
        )
    }

    fn encoded(self) -> Result<Encoded<Detail>, Failure> {
        Encoded::of(&SessionDetailResponse::Unavailable(SessionDetailUnavailable {
            last_read_from_local_history_at: self.last_read_from_local_history_at,
            message: self.message,
            reason: self.reason,
            status: SessionDetailUnavailableStatus::Unavailable,
        }))
    }
}

/// A Session of the report that this machine read, from a harness whose history tells more of it.
struct ReportedSession {
    anchor: SessionAnchor,
    facts: Facts,
    harness: Harness,
    source_session_id: String,
}

fn session_of(
    snapshot: &StoreSnapshot,
    request: &SessionDetailRequest,
    clock: Clock,
) -> Result<Result<ReportedSession, Unavailable>, StoreError> {
    let revision = Some(request.revision.as_str());
    let now = || clock.now().as_millisecond();
    let anchor = ServedRevision::read_when(snapshot, revision, now, |revision| {
        SessionAnchor::read(revision, &request.row_id)
    })?;
    Ok(local_session(snapshot, anchor))
}

fn local_session(snapshot: &StoreSnapshot, anchor: Option<SessionAnchor>) -> Result<ReportedSession, Unavailable> {
    let anchor = anchor.ok_or_else(|| {
        Unavailable::new(
            Reason::ReportRowNotFound,
            "This row does not exist in the requested report revision.",
        )
    })?;
    let facts = Facts::of_row(&anchor.row).ok_or_else(Unavailable::of_unread_row)?;
    let (Some(harness_key), Some(_), Some(source_session_id)) =
        (&anchor.harness_key, &anchor.machine_id, &anchor.source_session_id)
    else {
        return Err(Unavailable::of_missing_provenance());
    };
    let source_session_id = source_session_id.clone();
    let harness = Harness::of_key(harness_key).ok_or_else(|| {
        Unavailable::new(
            Reason::Unsupported,
            "Detailed chronology is not available for this harness yet.",
        )
    })?;
    match anchor.locality(snapshot) {
        Locality::Local => Ok(ReportedSession {
            anchor,
            facts,
            harness,
            source_session_id,
        }),
        Locality::NotLocal => Err(Unavailable::new(
            Reason::NotLocal,
            "Detailed chronology is only available on the session source machine.",
        )),
        Locality::Untold => Err(Unavailable::of_missing_provenance()),
        Locality::UnknownHere => Err(Unavailable::new(
            Reason::HistoryUnavailable,
            "The local machine identity could not be read safely.",
        )),
    }
}

/// What a page would refuse is a history that cannot be read. The error is dropped: it may hold a text of the history.
fn available(session: &LocalSession, report: &Facts, revision: Revision) -> Result<Encoded<Detail>, Unread> {
    let detail = serde_json::to_value(&session.detail).and_then(serde_json::from_value);
    let answer = SessionDetailResponse::Available(SessionDetailAvailable {
        consistency: told(report.compared_with(&session.facts)),
        detail: detail.map_err(|_| Unread::Unreadable)?,
        revision,
        status: SessionDetailAvailableStatus::Available,
    });
    bounds::check(&answer).map_err(|_| Unread::Unreadable)?;
    Encoded::of(&answer).map_err(|_| Unread::Unreadable)
}

fn told(consistency: Consistency) -> SessionDetailConsistency {
    let fields = |fields: Vec<Field>| fields.into_iter().map(told_field).collect();
    match consistency {
        Consistency::MatchesReport { checked_fields } => {
            SessionDetailConsistency::Matches(SessionDetailMatchesReport {
                checked_fields: fields(checked_fields),
                status: SessionDetailMatchesReportStatus::MatchesReport,
            })
        }
        Consistency::DiffersFromReport {
            checked_fields,
            differing_fields,
        } => SessionDetailConsistency::Differs(SessionDetailDiffersFromReport {
            checked_fields: fields(checked_fields),
            differing_fields: fields(differing_fields),
            status: SessionDetailDiffersFromReportStatus::DiffersFromReport,
        }),
        Consistency::CannotCompare {
            checked_fields,
            reason: NotCompared::InsufficientComparableFacts,
        } => SessionDetailConsistency::NotCompared(SessionDetailCannotCompare {
            checked_fields: fields(checked_fields),
            reason: SessionDetailCannotCompareReason::InsufficientComparableFacts,
            status: SessionDetailCannotCompareStatus::CannotCompare,
        }),
    }
}

const fn told_field(field: Field) -> SessionDetailComparableField {
    match field {
        Field::Calls => SessionDetailComparableField::Calls,
        Field::Duration => SessionDetailComparableField::Duration,
        Field::ModelAttribution => SessionDetailComparableField::ModelAttribution,
        Field::Coverage => SessionDetailComparableField::Coverage,
        Field::Tokens => SessionDetailComparableField::Tokens,
        Field::Tools => SessionDetailComparableField::Tools,
        Field::Turns => SessionDetailComparableField::Turns,
    }
}
