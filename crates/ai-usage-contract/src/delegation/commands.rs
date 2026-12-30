//! What a person says of a delegation that somebody started: that it has to end, or what its result is worth.

use ai_usage_domain::review;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::{COMMAND_FAMILIES, WRITE_FAMILIES};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::word::Word;
use crate::work_routing::forms::Uuid;
use crate::work_threads::word;

type AcceptanceVerdict = Word<review::AcceptanceVerdict>;
type JobState = Word<review::JobState>;

const MAX_NOTE_UNITS: usize = 2000;

/// Ends a delegation.
#[derive(Clone, Copy, Debug)]
pub struct Cancel;

impl Operation for Cancel {
    const ID: &'static str = "delegation.cancel";
    const SUMMARY: &'static str = "Asks for the end of a delegation that runs. Its own row says when it has ended.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = COMMAND_FAMILIES;

    type Request = JobToCancel;
    type Answer = CancelledJob;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobToCancel {
    pub job_id: Uuid,
}

impl Request for JobToCancel {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["jobId"]);
        let job_id = reader.member(&mut members, "jobId", identity);
        reader.finish(job_id.map(|job_id| Self { job_id }))
    }
}

fn identity(reader: &mut Reader, value: Value) -> Option<Uuid> {
    let text = reader.text(value)?;
    Uuid::parse(text).or_else(|| reader.refuse("a lowercase UUID."))
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CancelledJob {
    pub job_id: Uuid,
    pub result: JobCancellation,
    /// How it was found. Null when there is none of that name.
    #[schema(required)]
    pub state: Option<JobState>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum JobCancellation {
    AlreadyEnded,
    /// It may still run for a while.
    Cancelling,
    /// Nobody knows whether it still runs, and the engine stops nothing that it did not start.
    NotCancellableLost,
    NotFound,
}

/// Records what the person says of a result.
#[derive(Clone, Copy, Debug)]
pub struct RecordAcceptance;

impl Operation for RecordAcceptance {
    const ID: &'static str = "delegation.recordAcceptance";
    const SUMMARY: &'static str = "Records what the person at this machine says of the result of a delegation. An earlier verdict stays recorded.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = WRITE_FAMILIES;

    type Request = NewAcceptance;
    type Answer = RecordedAcceptance;
}

/// Whose verdict it is, is not for the page to say.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewAcceptance {
    pub job_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 2000)]
    pub note: Option<String>,
    pub verdict: AcceptanceVerdict,
}

impl Request for NewAcceptance {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["jobId", "note", "verdict"]);
        let job_id = reader.member(&mut members, "jobId", identity);
        let note = reader.optional_member(&mut members, "note", |reader, value| {
            reader.optional_text(value, MAX_NOTE_UNITS)
        });
        let verdict = reader.member(&mut members, "verdict", word);
        let acceptance = || {
            Some(Self {
                job_id: job_id?,
                note: note?,
                verdict: verdict?,
            })
        };
        reader.finish(acceptance())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordedAcceptance {
    #[schema(min_length = 1, max_length = 512)]
    pub evaluation_id: String,
}
