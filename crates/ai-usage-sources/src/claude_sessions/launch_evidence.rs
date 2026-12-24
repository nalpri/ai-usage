//! The calls by which a Session started other ones, or wrote to them. The Rust counterpart of the launch evidence of
//! `packages/report-core/src/session-lineage.ts`.
//!
//! It outlives the transcript, so it holds no text: only who was called, how, when, and the id of the call.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_blank, is_longer};
use serde::{Deserialize, Serialize};

/// Of one Session.
pub(super) const MAX_LAUNCHES: usize = 2048;
const MAX_ID_UNITS: usize = 512;

/// What is known of the launches of one Session.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct LaunchEvidence {
    pub parent_session_id: String,
    /// `false` when a launch may be missing. Then nothing can be said of what is not here.
    pub is_complete: bool,
    /// Each call once, in the order of the calls.
    pub launches: Vec<Launch>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Launch {
    /// The id that Claude Code gave the call.
    pub key: String,
    pub kind: LaunchKind,
    pub at: Instant,
    /// `None` when Claude Code does not say which Session it started.
    pub child_session_id: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LaunchKind {
    /// To an agent that runs already.
    Message,
    Spawn,
}

impl LaunchEvidence {
    /// The calls have distinct ids.
    pub(super) fn new(session_id: &str, calls: impl IntoIterator<Item = Launch>, is_complete: bool) -> Self {
        let mut evidence = Self {
            parent_session_id: session_id.to_owned(),
            is_complete,
            launches: Vec::new(),
        };
        for launch in calls {
            let ids = [Some(session_id), Some(&launch.key), launch.child_session_id.as_deref()];
            if ids.into_iter().flatten().all(is_id) {
                evidence.launches.push(launch);
            } else {
                evidence.is_complete = false;
            }
        }
        evidence
    }
}

fn is_id(text: &str) -> bool {
    !text.chars().all(is_blank) && !is_longer(text, MAX_ID_UNITS) && !text.contains(char::is_control)
}
