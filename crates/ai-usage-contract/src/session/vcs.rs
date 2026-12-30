//! The pull requests of the last branch recorded for a Session on this machine.

use serde::Serialize;
use utoipa::ToSchema;

use super::VcsPullRequest;
use super::request::row_request;
use crate::choice::choice;
use crate::operation::{Access, Operation};
use crate::refusal::Family;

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

row_request!(SessionVcsResolveRequest);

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
