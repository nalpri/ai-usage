//! `report.focusedSupport`: what a page shows of a revision before it asks for any list, for a revision that it names.

use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::ReportSupport;
use crate::choice::{Is, choice};
use crate::operation::{Access, Operation};
use crate::read::FailedRead;
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::session::request::revision;
use crate::text::Revision;

#[derive(Clone, Copy, Debug)]
pub struct FocusedSupport;

impl Operation for FocusedSupport {
    const ID: &'static str = "report.focusedSupport";
    const SUMMARY: &'static str = "What a page first shows of the revision that it names.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = super::FOCUSED_FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = super::MAXIMUM_ANSWER_BYTES;

    type Request = SupportRequest;
    type Answer = SupportResult;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SupportRequest {
    pub revision: Revision,
}

impl Request for SupportRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["revision"]);
        let revision = reader.member(&mut members, "revision", |reader, value| revision(reader, &value));
        reader.finish(revision.map(|revision| Self { revision }))
    }
}

choice!(SupportResult by "ok" {
    "true" => Read(ReadSupport),
    "false" => Failed(FailedRead),
});

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadSupport {
    pub data: Box<ReportSupport>,
    #[schema(inline)]
    pub ok: Is<true>,
    pub request_fingerprint: String,
    pub revision: String,
}
