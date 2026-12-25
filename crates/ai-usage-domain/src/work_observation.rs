//! What a harness says of the progress of a Session: when the person last wrote, and what the Session asked them.
//! These facts help the Work view on this machine. They are part of no row and of no snapshot.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::instant::Instant;
use crate::text::{is_blank, is_longer};
use crate::usage_row::MAX_EXACT_INTEGER;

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

impl WorkObservation {
    /// Whether it may be stored. The page of Work shows a question for as long as nothing answers it, so what contradicts
    /// itself is no fact.
    pub fn is_sound(&self) -> bool {
        let texts = [
            &self.originator,
            &self.source,
            &self.thread_source,
            &self.forked_from_id,
        ];
        let is_past = |at: Option<Instant>| at.is_none_or(|at| at <= self.last_event_at);
        let mut calls = HashSet::new();
        is_id(&self.source_session_id)
            && texts.into_iter().flatten().all(|text| is_id(text))
            && is_past(self.latest_user_message_at)
            && self.omitted_requests.max(self.rejected_records) <= MAX_EXACT_INTEGER
            && self.requests.len() <= MAX_REQUESTS
            && self.requests.iter().all(|request| {
                calls.insert(&request.call_id) && request.is_sound() && request.instants().all(|at| is_past(Some(at)))
            })
    }
}

impl WorkRequest {
    fn is_sound(&self) -> bool {
        let mut ids = HashSet::new();
        let has_named_questions = self.tool == WorkTool::RequestUserInput;
        is_id(&self.call_id)
            && (1..=MAX_QUESTIONS).contains(&self.questions.len())
            && !(self.acknowledged_at.is_some() && self.rejected_at.is_some())
            && self.instants().all(|at| at >= self.asked_at)
            && self.questions.iter().all(|question| {
                is_said(&question.text, MAX_QUESTION_UNITS)
                    && question.id.is_some() == has_named_questions
                    && question.id.as_ref().is_none_or(|id| is_id(id) && ids.insert(id))
                    && (question.answered_at.is_none() || (has_named_questions && self.rejected_at.is_none()))
            })
    }

    fn instants(&self) -> impl Iterator<Item = Instant> {
        let answers = self.questions.iter().map(|question| question.answered_at);
        [Some(self.asked_at), self.acknowledged_at, self.rejected_at]
            .into_iter()
            .chain(answers)
            .flatten()
    }
}

/// Whether the text can name a Session, a call, a question or a machine.
pub fn is_id(text: &str) -> bool {
    is_said(text, MAX_ID_UNITS)
}

fn is_said(text: &str, units: usize) -> bool {
    !text.chars().all(is_blank) && !is_longer(text, units) && !text.contains(char::is_control)
}
