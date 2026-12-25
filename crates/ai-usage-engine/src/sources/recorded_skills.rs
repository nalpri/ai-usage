//! What the store has of the Skills of a harness already.
//!
//! A pass over the histories finds every observation again, and nearly all of them are in the store as they are. To compare
//! each one there holds the store for as long as it takes, at every pass. So a source remembers what it recorded last, and
//! hands over the Sessions of which something else is known now.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_domain::skill_observation::SkillEvidence;

/// Nothing at first, so a new process records everything once.
#[derive(Clone, Default)]
pub(super) struct RecordedSkills(Arc<Mutex<Digests>>);

/// Of all observations of a Session, by its id.
#[derive(Default)]
pub(super) struct Digests(HashMap<String, u64>);

impl RecordedSkills {
    /// Leaves out the Sessions of which the store has the same. The others stay whole: two histories may tell of one
    /// observation, and the last one counts.
    pub(super) fn leave_out_known(&self, evidence: &mut SkillEvidence) -> Digests {
        let mut hashers: HashMap<&str, DefaultHasher> = HashMap::new();
        for observation in &evidence.observations {
            observation.hash(hashers.entry(&observation.session_id).or_default());
        }
        let digests = hashers.into_iter().map(|(id, hasher)| (id.to_owned(), hasher.finish()));
        let digests: HashMap<String, u64> = digests.collect();
        let recorded = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        evidence.observations.retain(|observation| {
            let id = &observation.session_id;
            recorded.0.get(id) != digests.get(id)
        });
        Digests(digests)
    }

    /// The store has them now. A Session that is not among them is handed over again when it comes back.
    pub(super) fn remember(&self, digests: Digests) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = digests;
    }
}
