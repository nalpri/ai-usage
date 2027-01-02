//! The Sessions of a published revision: the pages of a list, the Sessions of a campaign, the ones around a Session, and
//! one alone. Two more operations look past the revision, for a Session of this machine: at its pull requests, and at the
//! chronology in the history of its harness.
//!
//! A store that does not answer is an answer here, with `ok` false: the page that asked keeps what it shows and says so.
//! Each list or lookup answer repeats the revision and the fingerprint of its question, so that a page knows a late one.

mod detail;
pub(crate) mod request;
mod row;
mod vcs;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

pub use detail::{
    Detail, SessionDetail, SessionDetailAvailable, SessionDetailAvailableStatus, SessionDetailCannotCompare,
    SessionDetailCannotCompareReason, SessionDetailCannotCompareStatus, SessionDetailChildEvidence,
    SessionDetailChildLink, SessionDetailComparableField, SessionDetailConsistency, SessionDetailCostKind,
    SessionDetailCoverage, SessionDetailCoverageFact, SessionDetailCoverageReason, SessionDetailCoverageState,
    SessionDetailCoverageStatus, SessionDetailDiffersFromReport, SessionDetailDiffersFromReportStatus,
    SessionDetailEffortKind, SessionDetailInteraction, SessionDetailInteractionKind, SessionDetailInterval,
    SessionDetailMatchesReport, SessionDetailMatchesReportStatus, SessionDetailPhase, SessionDetailPrompt,
    SessionDetailRequest, SessionDetailResponse, SessionDetailTimingStatus, SessionDetailTokenCounts,
    SessionDetailTurn, SessionDetailTurnTimingStatus, SessionDetailUnavailable, SessionDetailUnavailableReason,
    SessionDetailUnavailableStatus,
};
pub use request::{
    ExactValues, LocalTimeCell, SessionCampaignChildrenRequest, SessionFieldFilters, SessionFilters,
    SessionLookupRequest, SessionLookupSource, SessionNeighborRequest, SessionQuery, SessionRange, SessionSort,
    SessionSortColumn,
};
pub use row::{
    DelegatedHarness, DelegatedSession, LaunchMode, ModelSegment, OriginProvenance, PriceMeasurement, PriceState,
    PullRequestProvenance, SessionOrigin, SessionRow, SessionSource, TitleSource, VcsBranch, VcsCommit, VcsContext,
    VcsProvenance, VcsPullRequest, VcsRepository,
};
pub use vcs::{
    SessionVcsAvailable, SessionVcsAvailableStatus, SessionVcsResolveRequest, SessionVcsResolveResponse,
    SessionVcsResolveUnavailableReason, SessionVcsUnavailable, SessionVcsUnavailableStatus, Vcs,
};

use crate::choice::{Is, choice};
use crate::number::Count;
use crate::operation::{Access, Operation};
use crate::read::FailedRead;
use crate::refusal::Family;
use crate::text::Instant;

const MAXIMUM_ANSWER_BYTES: usize = 2 * 1024 * 1024;
const FAMILIES: &[(Family, u16)] = &[
    (Family::ForbiddenDemo, 500),
    (Family::IncompatibleStore, 500),
    (Family::InvalidInput, 500),
    (Family::RevisionExpired, 500),
];

/// Declares an operation on the Sessions of a revision.
macro_rules! operation {
    ($(#[$attribute:meta])* $name:ident, $id:literal, $summary:literal, $request:ty => $answer:ty) => {
        $(#[$attribute])*
        #[derive(Clone, Copy, Debug)]
        pub struct $name;

        impl Operation for $name {
            const ID: &'static str = $id;
            const SUMMARY: &'static str = $summary;
            const ACCESS: Access = Access::Query;
            const FAMILIES: &'static [(Family, u16)] = FAMILIES;
            const MAXIMUM_ANSWER_BYTES: usize = MAXIMUM_ANSWER_BYTES;

            type Request = $request;
            type Answer = $answer;
        }
    };
}

operation!(
    /// The campaigns of a list, page by page.
    Page,
    "session.page",
    "One page of the campaigns that a filter keeps, in order.",
    SessionQuery => SessionPageResult
);
operation!(
    /// The Sessions that a list shows below the first one of a campaign.
    CampaignChildren,
    "session.campaignChildren",
    "One page of the Sessions of a campaign that a filter keeps, with its automated reviews.",
    SessionCampaignChildrenRequest => SessionCampaignChildrenResult
);
operation!(
    /// The Sessions before and after one.
    Neighbors,
    "session.neighbors",
    "The Sessions before and after one in the order of a list.",
    SessionNeighborRequest => SessionNeighborResult
);
operation!(
    /// One Session.
    Lookup,
    "session.lookup",
    "One Session, by the identity of its row or by what its harness calls it.",
    SessionLookupRequest => SessionLookupResult
);

choice!(SessionPageResult by "ok" {
    "true" => Read(ReadSessionPage),
    "false" => Failed(FailedRead),
});
choice!(SessionCampaignChildrenResult by "ok" {
    "true" => Read(ReadSessionCampaignChildren),
    "false" => Failed(FailedRead),
});
choice!(SessionNeighborResult by "ok" {
    "true" => Read(ReadSessionNeighbors),
    "false" => Failed(FailedRead),
});
choice!(SessionLookupResult by "ok" {
    "true" => Read(ReadSession),
    "false" => Failed(FailedRead),
});

/// Declares what an operation answers when the store does.
macro_rules! read {
    ($name:ident of $data:ty) => {
        #[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name {
            pub data: $data,
            #[schema(inline)]
            pub ok: Is<true>,
            pub request_fingerprint: String,
            pub revision: String,
        }
    };
}

read!(ReadSessionPage of SessionPage);
read!(ReadSessionCampaignChildren of SessionCampaignChildren);
read!(ReadSessionNeighbors of SessionNeighbors);
read!(ReadSession of FoundSession);

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionPage {
    /// The campaigns of the whole list.
    pub item_count: Count,
    #[schema(max_items = 200)]
    pub items: Vec<SessionPageItem>,
    /// Null on the last page.
    #[schema(required, max_length = 4096, pattern = r"^sq1\.([0-9a-f]{16})\.([0-9a-z]+)$")]
    pub next_cursor: Option<String>,
    pub request_fingerprint: String,
    pub revision: String,
    /// The Sessions of the whole list.
    pub session_count: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionPageItem {
    #[schema(min_length = 1, max_length = 4096)]
    pub campaign_key: String,
    pub chronology: CampaignChronology,
    #[schema(inline)]
    pub kind: SessionPageItemKind,
    pub row: Box<SessionRow>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionPageItemKind {
    #[default]
    Campaign,
}

/// When the Sessions of a campaign took place, whether they pass the filter or not.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CampaignChronology {
    /// The last end.
    #[schema(required)]
    pub ended_at: Option<Instant>,
    /// The first moment that is known, an end too when its start is not.
    #[schema(required)]
    pub observed_from: Option<Instant>,
    /// The last one, a start too.
    #[schema(required)]
    pub observed_to: Option<Instant>,
    pub session_count: Count,
    /// The first start.
    #[schema(required)]
    pub started_at: Option<Instant>,
    /// The Sessions with both a start and an end.
    pub timed_session_count: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionCampaignChildren {
    pub campaign_key: String,
    /// The Sessions of the whole list, automated reviews that the filter leaves out included.
    pub item_count: Count,
    #[schema(max_items = 200)]
    pub items: Vec<SessionRow>,
    /// Null on the last page.
    #[schema(required, max_length = 4096, pattern = r"^sq1\.([0-9a-f]{16})\.([0-9a-z]+)$")]
    pub next_cursor: Option<String>,
    pub request_fingerprint: String,
    pub revision: String,
    /// The first Session of the campaign. Null when the revision has no such campaign.
    #[schema(required)]
    pub root: Option<Box<SessionRow>>,
    /// The Sessions that the filter keeps.
    pub session_count: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionNeighbors {
    /// Whether the list has the Session.
    pub found: bool,
    #[schema(required)]
    pub next: Option<Box<SessionRow>>,
    #[schema(required)]
    pub previous: Option<Box<SessionRow>>,
    pub request_fingerprint: String,
    pub revision: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FoundSession {
    pub found: bool,
    pub request_fingerprint: String,
    pub revision: String,
    /// Null when there is none, or when a source names several.
    #[schema(required)]
    pub row: Option<Box<SessionRow>>,
}
