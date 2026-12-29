//! The pull requests of the last branch recorded for a Session on this machine.

use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::VcsPullRequest;
use super::request::revision;
use crate::choice::choice;
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::text::Revision;

#[derive(Clone, Copy, Debug)]
pub struct Vcs;

impl Operation for Vcs {
    const ID: &'static str = "session.vcs";
    const SUMMARY: &'static str = "Ask GitHub for the pull requests of the last branch recorded for a local Session.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::Forbidden, 500),
        (Family::ForbiddenDemo, 500),
        (Family::InvalidInput, 500),
        (Family::Unavailable, 500),
    ];

    type Request = SessionVcsResolveRequest;
    type Answer = SessionVcsResolveResponse;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionVcsResolveRequest {
    pub revision: Revision,
    #[schema(min_length = 1, max_length = 512)]
    pub row_id: String,
}

impl Request for SessionVcsResolveRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["revision", "rowId"]);
        let revision = reader.member(&mut members, "revision", |reader, value| revision(reader, &value));
        let row_id = reader.member(&mut members, "rowId", |reader, value| {
            reader.bounded_text(value, 1, 512)
        });
        reader.finish(revision.zip(row_id).map(|(revision, row_id)| Self { revision, row_id }))
    }
}

choice!(SessionVcsResolveResponse by "status" {
    "available" => Available(SessionVcsAvailable),
    "unavailable" => Unavailable(SessionVcsUnavailable),
});

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionVcsAvailable {
    /// Each canonical URL once, in text order.
    #[schema(max_items = 16)]
    pub pull_requests: Vec<VcsPullRequest>,
    #[schema(min_length = 1, max_length = 2048)]
    pub repository_url: String,
    #[schema(inline)]
    pub status: SessionVcsAvailableStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionVcsAvailableStatus {
    Available,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SessionVcsUnavailable {
    pub reason: SessionVcsResolveUnavailableReason,
    #[schema(inline)]
    pub status: SessionVcsUnavailableStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SessionVcsUnavailableStatus {
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SessionVcsResolveUnavailableReason {
    NotLocal,
    ProvenanceUnavailable,
    ResolverUnavailable,
    RepositoryUnsupported,
    NotFound,
    TimedOut,
}
