//! The calls by which a Session started other ones, or wrote to them. The Rust counterpart of the launch evidence of
//! `packages/report-core/src/session-lineage.ts`.
//!
//! It outlives the transcript, so it holds no text: only who was called, how, when, and the id of the call.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_blank, is_longer};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::input::{HistoryFault, go_on};

/// Of one Session, in one transcript or in all the copies of it.
pub(super) const MAX_LAUNCHES: usize = 2048;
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

impl LaunchEvidence {
    pub(super) fn new(session_id: &str, is_complete: bool) -> Self {
        Self {
            parent_session_id: session_id.to_owned(),
            is_complete,
            launches: Vec::new(),
        }
    }

    /// Each call has another id. One that is no id is left out, before it is copied: many calls may have started the same
    /// Session, and its id may be as long as a record.
    pub(super) fn add(&mut self, key: &str, kind: LaunchKind, at: Instant, child: Option<&str>) {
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

    /// Adds what the other copies of the same Session know. `None` is a copy that could not be understood. There may be many
    /// copies, so what is too much is left out at once.
    pub(super) fn add_copies<'a>(
        &mut self,
        copies: impl IntoIterator<Item = Option<&'a Self>>,
        cancellation: &CancellationToken,
    ) -> Result<(), HistoryFault> {
        let places = self.launches.iter().enumerate();
        let mut places: HashMap<String, usize> = places.map(|(place, launch)| (launch.key.clone(), place)).collect();
        for copy in copies {
            go_on(cancellation)?;
            self.is_complete &= copy.is_some_and(|copy| copy.is_complete);
            for launch in copy.into_iter().flat_map(|copy| &copy.launches) {
                let known = places.get(&launch.key).and_then(|place| self.launches.get_mut(*place));
                if let Some(known) = known {
                    let child = known.child_session_id.take();
                    known.child_session_id = child.or_else(|| launch.child_session_id.clone());
                } else if self.launches.len() < MAX_LAUNCHES {
                    places.insert(launch.key.clone(), self.launches.len());
                    self.launches.push(launch.clone());
                } else {
                    self.is_complete = false;
                }
            }
        }
        Ok(())
    }
}

fn is_id(text: &str) -> bool {
    !text.chars().all(is_blank) && !is_longer(text, MAX_ID_UNITS) && !text.contains(char::is_control)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use super::*;

    #[test]
    fn the_launches_of_two_copies_are_no_more_than_those_of_one_may_be() {
        let copy = |name: &str, count, child| {
            let mut evidence = LaunchEvidence::new("session", true);
            for index in 0..count {
                let at = Instant::from_ms(0).unwrap();
                evidence.add(&format!("{name}{index}"), LaunchKind::Spawn, at, child);
            }
            evidence
        };
        let go_on = CancellationToken::new();
        let mut full = copy("a", MAX_LAUNCHES - 1, None);
        full.add_copies([Some(&copy("b", 1, None))], &go_on).unwrap();
        assert_eq!((full.launches.len(), full.is_complete), (MAX_LAUNCHES, true));
        // What comes after the one that is too many still says whom a launch started.
        let more = [copy("c", 1, None), copy("a", 1, Some("agent-one"))];
        full.add_copies(more.iter().map(Some), &go_on).unwrap();
        assert_eq!((full.launches.len(), full.is_complete), (MAX_LAUNCHES, false));
        assert_eq!(full.launches[0].child_session_id.as_deref(), Some("agent-one"));
        go_on.cancel();
        assert!(full.add_copies([None], &go_on).is_err());
    }
}
