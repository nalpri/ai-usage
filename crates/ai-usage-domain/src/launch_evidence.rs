//! The calls by which a Session started other ones, or wrote to them. The Rust counterpart of the launch evidence of
//! `packages/report-core/src/session-lineage.ts`.
//!
//! It outlives the transcript, so it holds no text: only who was called, how, when, and the id of the call.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::instant::Instant;
use crate::text::{is_blank, is_longer};

/// Of one Session, in one transcript or in all the copies of it.
pub const MAX_LAUNCHES: usize = 2048;
const MAX_ID_UNITS: usize = 512;

/// What is known of the launches of one Session.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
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

impl LaunchKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Spawn => "spawn",
        }
    }
}

impl LaunchEvidence {
    pub fn new(session_id: &str, is_complete: bool) -> Self {
        Self {
            parent_session_id: session_id.to_owned(),
            is_complete,
            launches: Vec::new(),
        }
    }

    /// Each call has another id. One that is no id is left out, before it is copied: many calls may have started the same
    /// Session, and its id may be as long as a record.
    pub fn add(&mut self, key: &str, kind: LaunchKind, at: Instant, child: Option<&str>) {
        let ids = [Some(self.parent_session_id.as_str()), Some(key), child];
        if !ids.into_iter().flatten().all(is_id) {
            self.is_complete = false;
            return;
        }
        self.launches.push(Launch {
            key: key.to_owned(),
            kind,
            at,
            child_session_id: child.map(str::to_owned),
        });
    }

    /// Whether it may be stored. A Session whose own id is none is not found again, even when it started nothing.
    pub fn is_sound(&self) -> bool {
        let mut keys = HashSet::new();
        self.launches.len() <= MAX_LAUNCHES
            && is_id(&self.parent_session_id)
            && self.launches.iter().all(
                |Launch {
                     key, child_session_id, ..
                 }| { is_id(key) && child_session_id.as_deref().is_none_or(is_id) && keys.insert(key) },
            )
    }
}

/// Whether the text can name a Session, a call or a machine.
pub fn is_id(text: &str) -> bool {
    !text.chars().all(is_blank) && !is_longer(text, MAX_ID_UNITS) && !text.contains(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn evidence(parent: &str, launches: &[(&str, Option<&str>)]) -> LaunchEvidence {
        LaunchEvidence {
            parent_session_id: parent.to_owned(),
            is_complete: true,
            launches: launches
                .iter()
                .map(|(key, child)| Launch {
                    key: (*key).to_owned(),
                    kind: LaunchKind::Spawn,
                    at: Instant::from_ms(0).unwrap(),
                    child_session_id: child.map(str::to_owned),
                })
                .collect(),
        }
    }

    #[test]
    fn only_evidence_that_can_be_found_again_is_sound() {
        let (longest, too_long) = ("é".repeat(MAX_ID_UNITS), "é".repeat(MAX_ID_UNITS + 1));
        for parent in ["parent", " parent", &longest] {
            assert!(evidence(parent, &[]).is_sound(), "{parent}");
        }
        for parent in ["", " \u{feff}", "a\u{7}b", "a\u{85}b", &too_long] {
            assert!(!evidence(parent, &[]).is_sound(), "{parent}");
        }
        assert!(evidence("parent", &[("a", None), ("b", Some("child")), ("c", Some("child"))]).is_sound());
        for launches in [
            [("a", None), ("a", Some("child"))],
            [("a", None), ("", None)],
            [("a", None), ("b", Some("\n"))],
        ] {
            assert!(!evidence("parent", &launches).is_sound(), "{launches:?}");
        }
        let keys: Vec<String> = (0..=MAX_LAUNCHES).map(|key| key.to_string()).collect();
        let many: Vec<(&str, Option<&str>)> = keys.iter().map(|key| (key.as_str(), None)).collect();
        assert!(!evidence("parent", &many).is_sound());
        assert!(evidence("parent", many.split_first().unwrap().1).is_sound());
    }
}
