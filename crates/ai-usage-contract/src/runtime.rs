//! How the web server runs, for a page that wants to know.

use serde::Serialize;
use utoipa::ToSchema;

use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::EmptyRequest;

/// Whether the server measures what its reads take, which a benchmark asks for when it starts the server.
#[derive(Clone, Copy, Debug)]
pub struct ReportPerfEnabled;

impl Operation for ReportPerfEnabled {
    const ID: &'static str = "runtime.reportPerfEnabled";
    const SUMMARY: &'static str = "Whether the server measures what its reads take.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[(Family::ForbiddenDemo, 500)];

    type Request = EmptyRequest;
    type Answer = IsMeasured;
}

/// Whether `AI_USAGE_PERF` asked for it.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(transparent)]
pub struct IsMeasured(pub bool);
