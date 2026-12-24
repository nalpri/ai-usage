//! What a harness says of the progress of a Session: when the person last wrote, and what the Session asked them.
//! These facts help the Work view on this machine. They are part of no row and of no snapshot.

use serde::{Deserialize, Serialize};

use crate::instant::Instant;

pub const MAX_REQUESTS: usize = 16;
pub const MAX_QUESTIONS: usize = 3;
/// In UTF-16 units, as the two others.
pub const MAX_QUESTION_UNITS: usize = 512;
pub const MAX_ID_UNITS: usize = 256;

/// One Session of Codex.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkObservation {
    pub format: WorkFormat,
    pub source_session_id: String,
    pub originator: Option<String>,
    pub source: Option<String>,
    pub thread_source: Option<String>,
    pub forked_from_id: Option<String>,
    pub last_event_at: Instant,
    pub latest_user_message_at: Option<Instant>,
    /// The latest ones.
    pub requests: Vec<WorkRequest>,
    pub omitted_requests: u64,
    /// Requests and answers that were recognized and could not be read.
    pub rejected_records: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum WorkFormat {
    #[serde(rename = "codex-work-v1")]
    CodexV1,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkRequest {
    pub call_id: String,
    pub tool: WorkTool,
    pub asked_at: Instant,
    /// When the tool took the request. It does not say that the person answered.
    pub acknowledged_at: Option<Instant>,
    /// When the tool refused it: nobody saw these questions.
    pub rejected_at: Option<Instant>,
    pub questions: Vec<WorkQuestion>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkTool {
    RequestUserInput,
    /// Its questions have no identity, so no answer can be told to be the one of a question.
    RequestUserInputAsync,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkQuestion {
    pub id: Option<String>,
    pub text: String,
    pub text_truncated: bool,
    pub answered_at: Option<Instant>,
}
