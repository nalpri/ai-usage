//! What a history file says of one Session of Codex, once it was read to its end.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, TokenCounts};
use ai_usage_domain::work_observation::WorkObservation;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::skills::SessionSkills;

/// The model of a Session that names none.
pub(super) const UNNAMED_MODEL: &str = "codex";

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CodexSession {
    pub(super) id: Option<String>,
    /// The Session that started this one.
    pub(super) parent: Option<String>,
    /// The Session that this one reviews.
    pub(super) reviewed: Option<String>,
    pub(super) subagent: Option<SubagentKind>,
    pub(super) agent_name: Option<String>,
    pub(super) thread_source: Option<String>,
    /// The program that it was started from: `cli`, `vscode`, or `exec` when nobody is there to answer.
    pub(super) launched_from: Option<String>,
    pub(super) directory: Option<String>,
    /// The start of the first request, for a title.
    pub(super) title: Option<String>,
    pub(super) start: Option<Instant>,
    pub(super) end: Option<Instant>,
    /// Milliseconds during which at least one task was running.
    pub(super) active_ms: i64,
    /// The one that did most of the work.
    pub(super) model: String,
    pub(super) models: Vec<String>,
    pub(super) phases: Vec<Phase>,
    /// Those of the phases, and those that no phase can be told for.
    pub(super) tokens: Tokens,
    /// The largest counter that Codex wrote, which goes on from the Session that this one continues.
    pub(super) largest_total: u64,
    pub(super) has_usage: bool,
    /// Codex counted more than what it had just used: some of it may be the work of another Session.
    pub(super) has_earlier_usage: bool,
    pub(super) is_subscription: bool,
    pub(super) turns: u64,
    pub(super) tools: u64,
    /// Some of its facts are missing, and the counters are lower bounds.
    pub(super) is_partial: bool,
    /// Tasks that another harness did, and that Codex copied into its history.
    pub(super) imported_tasks: u64,
    pub(super) unreadable_records: u64,
    /// Too long to be read.
    pub(super) oversized_records: u64,
    pub(super) refused_counters: u64,
    pub(super) last_refused_at: Option<Instant>,
    /// Records of a type that this reader does not know. Nothing depends on them.
    pub(super) unknown_records: u64,
    pub(super) unknown_types: Vec<String>,
    pub(super) vcs: Option<Value>,
    pub(super) work: Option<WorkObservation>,
    pub(super) skills: SessionSkills,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) enum SubagentKind {
    /// Decides whether another Session may go on.
    Guardian,
    Review,
    /// Works for the Session that started it.
    Worker,
}

/// Work that one model did with one effort, without another one in between.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(super) struct Phase {
    pub(super) model: String,
    pub(super) effort: Option<String>,
    pub(super) start: Instant,
    pub(super) end: Instant,
    pub(super) tokens: Tokens,
}

/// Codex says nothing of what it writes to the cache.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Tokens {
    /// Without what came from the cache.
    pub(super) input: u64,
    pub(super) cache_read: u64,
    pub(super) output: u64,
}

impl Tokens {
    pub(super) const fn total(self) -> u64 {
        self.input.saturating_add(self.cache_read).saturating_add(self.output)
    }

    /// `None` when the total is one that JavaScript does not hold exactly.
    pub(super) fn plus(self, other: Self) -> Option<Self> {
        let sum = Self {
            input: self.input.checked_add(other.input)?,
            cache_read: self.cache_read.checked_add(other.cache_read)?,
            output: self.output.checked_add(other.output)?,
        };
        (sum.total() <= MAX_EXACT_INTEGER).then_some(sum)
    }

    /// `None` when `other` holds more of something.
    pub(super) fn minus(self, other: Self) -> Option<Self> {
        Some(Self {
            input: self.input.checked_sub(other.input)?,
            cache_read: self.cache_read.checked_sub(other.cache_read)?,
            output: self.output.checked_sub(other.output)?,
        })
    }

    pub(super) const fn counts(self) -> TokenCounts {
        TokenCounts {
            input: self.input,
            output: self.output,
            cache_read: self.cache_read,
            cache_write: 0,
        }
    }
}

impl CodexSession {
    /// Whether this is the history of another harness that the Desktop application copied, and no work of Codex. A file
    /// that was not read whole is never one: the rest of it may be work of Codex.
    pub(super) const fn is_import(&self) -> bool {
        self.imported_tasks > 0
            && self.turns == 0
            && self.tokens.total() == 0
            && self.oversized_records == 0
            && self.unreadable_records == 0
            && self.refused_counters == 0
    }

    /// Those of the work that a model is known for.
    pub(super) fn phase_tokens(&self) -> Tokens {
        self.phases.iter().fold(Tokens::default(), |sum, phase| Tokens {
            input: sum.input.saturating_add(phase.tokens.input),
            cache_read: sum.cache_read.saturating_add(phase.tokens.cache_read),
            output: sum.output.saturating_add(phase.tokens.output),
        })
    }
}
