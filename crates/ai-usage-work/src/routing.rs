//! Which account of which client may review something now: what the settings declare of it, what was observed of the
//! client and of its limits, and what is missing for a review to begin.
//!
//! Nothing is concluded from one source for another. Only a declaration allows a review, only an observation says that a
//! client can be used, and only a reading of its limits says that it has any left.

pub mod candidates;
pub mod declarations;
pub mod evaluation;
mod reading;
pub mod recommendation;
pub mod review_targets;
pub(crate) mod windows;

use ai_usage_domain::text::{is_blank, is_longer};

use crate::delegation::request::is_checkout_path;

/// The most of an id, in UTF-16 units.
const MAX_ID: usize = 512;

/// What is to be reviewed.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Target {
    pub kind: TargetKind,
    pub machine_id: String,
    /// The name of its project, by which a declaration may admit it. It is no part of what the target is.
    pub project: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TargetKind {
    /// At the path of the machine that was looked up there.
    Checkout {
        path: String,
    },
    Session {
        harness: String,
        session_id: String,
    },
}

impl Target {
    /// Whether it is named in a way that one thing answers to.
    fn is_named(&self) -> bool {
        is_id(&self.machine_id)
            && match &self.kind {
                TargetKind::Checkout { path } => is_checkout_path(path),
                TargetKind::Session { harness, session_id } => is_id(harness) && is_id(session_id),
            }
    }

    /// Whether what one of them allows is allowed for the other.
    fn is_same_as(&self, other: &Self) -> bool {
        self.machine_id == other.machine_id && self.kind == other.kind
    }

    const fn noun(&self) -> &'static str {
        match self.kind {
            TargetKind::Checkout { .. } => "checkout",
            TargetKind::Session { .. } => "session",
        }
    }
}

pub(crate) fn is_id(text: &str) -> bool {
    !text.chars().all(is_blank) && !is_longer(text, MAX_ID)
}
