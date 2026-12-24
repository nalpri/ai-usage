//! What a collection could not do, for the state of its source.

use ai_usage_domain::instant::Instant;

/// One thing that is missing from a collection, or that cost it time.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CollectionWarning {
    /// What it is about. The state of a source has a sentence for each of them.
    pub operation: &'static str,
    /// How many records, files or Sessions were left out.
    pub rejected_records: Option<u64>,
    /// How many Sessions keep the row they have, because a better copy of them may be in what was left out.
    pub withheld_sessions: Option<u64>,
    pub affected_sessions: Option<u64>,
    pub last_observed_at: Option<Instant>,
    /// For the log of this machine only: it may hold a path.
    pub detail: String,
}
