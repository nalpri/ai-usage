//! A pass over the histories of a harness that found no use of a Skill, and how much of them it read.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::{Missed, SkillEvidence, SkillGathering};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::skills::record_skills;
use jiff::Timestamp;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Pass {
    completeness: Completeness,
    harness_key: String,
    imported_at: Timestamp,
    machine_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Completeness {
    exposure: Part,
    invocation: Part,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Part {
    rejected: u64,
    truncated: bool,
}

impl From<Part> for Missed {
    fn from(Part { rejected, truncated }: Part) -> Self {
        Self {
            rejected,
            is_cut: truncated,
        }
    }
}

impl Pass {
    /// Whether the store knew less, or something else.
    pub(super) fn record(self, store: &mut StoreWriter) -> Result<bool, StoreError> {
        let Completeness { exposure, invocation } = self.completeness;
        let now = Instant::from_ms(self.imported_at.as_millisecond());
        let evidence = now.map_or_else(SkillEvidence::default, |now| {
            SkillGathering::at(now).finish(invocation.into(), exposure.into())
        });
        record_skills(store, &self.machine_id, &self.harness_key, &evidence, self.imported_at)
    }
}
