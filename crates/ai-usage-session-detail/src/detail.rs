//! A detail as a page is given it, and what it is held to: `parseSessionDetail` of `packages/report-core`.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::to_vec;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::values::{Amount, Body, Count, Id, Label, List, nullable};

/// Of the whole detail, as `JSON.stringify` writes it.
const MAX_BYTES: usize = 2 * 1024 * 1024;

/// The chronology of one Session. Whoever holds one may show it, since it keeps every rule of the page.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionDetail {
    #[serde(deserialize_with = "nullable")]
    active_duration_ms: Option<Amount>,
    children: List<Child, 512>,
    coverage: Coverage,
    duration_status: DurationStatus,
    efforts: List<Label, 256>,
    elapsed_duration_ms: Amount,
    ended_at: Instant,
    #[serde(deserialize_with = "nullable")]
    idle_duration_ms: Option<Amount>,
    interactions: List<Interaction, 2048>,
    models: List<Label, 256>,
    observed_at: Instant,
    phases: List<Phase, 256>,
    prompts: List<Prompt, 1024>,
    prompts_truncated: bool,
    source_session_id: Id,
    started_at: Instant,
    turns: List<Turn, 1024>,
    turns_status: TurnsStatus,
}

/// The time that a history recorded of a Session.
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum DurationStatus {
    Recorded,
    Partial,
    Unavailable,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum TurnsStatus {
    Recorded,
    Partial,
}

/// Another Session that this one started.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Child {
    #[serde(deserialize_with = "nullable")]
    agent_type: Option<Label>,
    evidence: Evidence,
    #[serde(deserialize_with = "nullable")]
    label: Option<Label>,
    source_session_id: Id,
    #[serde(deserialize_with = "nullable")]
    spawn_turn_index: Option<Count>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Evidence {
    ClaudeAgentLink,
    ClaudeAgentMeta,
    CodexThreadEdge,
    OpencodeSessionParent,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Interaction {
    at: Instant,
    #[serde(deserialize_with = "nullable")]
    child_source_session_id: Option<Id>,
    kind: InteractionKind,
    #[serde(deserialize_with = "nullable")]
    label: Option<Label>,
    tool_use_id: Id,
    #[serde(deserialize_with = "nullable")]
    turn_index: Option<Count>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum InteractionKind {
    Message,
    Spawn,
}

/// What the history leaves out of the detail.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Coverage {
    child_discovery: CoverageFact,
    grouping: CoverageFact,
    interaction_attribution: CoverageFact,
    prompt_bodies: CoverageFact,
    recorded_timing: CoverageFact,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CoverageFact {
    /// `None` when nobody knows how many.
    #[serde(deserialize_with = "nullable")]
    omitted_count: Option<Count>,
    reasons: List<Reason, 16>,
    status: CoverageStatus,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum CoverageStatus {
    Complete,
    Partial,
    Unavailable,
}

#[derive(Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Reason {
    AncestryBudget,
    AncestryConflict,
    AncestryCycle,
    ChildBudget,
    ChildMetadataUnreadable,
    ChildResultMissing,
    HarnessNoChildEvidence,
    HarnessNoSpawnEvidence,
    InteractionBudget,
    PromptBodyBudget,
    PromptBudget,
    RecordBudget,
    RecordMalformed,
    RecordOversized,
    ThreadMetadataUnreadable,
    TimingNotRecorded,
    TimingRejected,
    TurnBudget,
    UnattributedActivity,
}

/// What one model did, from its first call to its last.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Phase {
    #[serde(deserialize_with = "nullable")]
    cost: Option<Amount>,
    cost_kind: CostKind,
    #[serde(deserialize_with = "nullable")]
    effort: Option<Label>,
    effort_kind: EffortKind,
    end_at: Instant,
    model: Label,
    start_at: Instant,
    tokens: Tokens,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum CostKind {
    Approximate,
    Reported,
    Unknown,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum EffortKind {
    Default,
    Recorded,
    Unavailable,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Tokens {
    cache_read: Count,
    cache_write: Count,
    input: Count,
    output: Count,
    total: Count,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Prompt {
    id: Id,
    text: Body,
    timestamp: Instant,
    truncated: bool,
}

/// What followed a prompt, up to the next one.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Turn {
    #[serde(deserialize_with = "nullable")]
    calls: Option<Count>,
    #[serde(deserialize_with = "nullable")]
    cost: Option<Amount>,
    cost_kind: CostKind,
    #[serde(deserialize_with = "nullable")]
    duration_ms: Option<Amount>,
    #[serde(deserialize_with = "nullable")]
    effort: Option<Label>,
    effort_kind: EffortKind,
    end_at: Instant,
    index: Count,
    intervals: List<Span, 2048>,
    model: Label,
    prompt_ids: List<Label, 1024>,
    start_at: Instant,
    timing_status: TimingStatus,
    tokens: Tokens,
    tools: Count,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum TimingStatus {
    Recorded,
    Unavailable,
}

/// From one instant to another.
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Span {
    end_at: Instant,
    start_at: Instant,
}

impl SessionDetail {
    /// `None` when it breaks a rule. Which one is not told, since the reason may quote the history.
    pub(crate) fn checked(value: Value) -> Option<Self> {
        let detail: Self = serde_json::from_value(value).ok()?;
        let is_small = to_vec(&detail).is_ok_and(|bytes| bytes.len() <= MAX_BYTES);
        (is_small && detail.keeps_its_rules()).then_some(detail)
    }

    pub(crate) fn is_of(&self, source_session_id: &str) -> bool {
        self.source_session_id.as_str() == source_session_id
    }

    fn keeps_its_rules(&self) -> bool {
        let session = Span {
            end_at: self.ended_at,
            start_at: self.started_at,
        };
        self.coverage.is_sound()
            && self.prompts.iter().all(Prompt::is_sound)
            && self.phases.iter().all(|phase| phase.is_sound(session))
            && self.turns.iter().all(|turn| turn.is_sound(session))
            // No time is less than nothing, so the Session does not end before it starts.
            && session.length() == self.elapsed_duration_ms
            && self.gives_each_prompt_one_turn()
            && self.names_what_it_lists(session)
            && self.adds_up()
    }

    /// A prompt opens one turn at most. Two of them would make two rounds with one identity.
    fn gives_each_prompt_one_turn(&self) -> bool {
        let mut waiting: HashSet<&str> = self.prompts.iter().map(|prompt| prompt.id.as_str()).collect();
        let mut opening = self.turns.iter().flat_map(|turn| turn.prompt_ids.iter());
        waiting.len() == self.prompts.len() && opening.all(|id| waiting.remove(id.as_str()))
    }

    /// Whoever names a turn or a child names one of this detail, and none of them is there twice.
    fn names_what_it_lists(&self, session: Span) -> bool {
        let turns: HashSet<Count> = self.turns.iter().map(|turn| turn.index).collect();
        let children: HashSet<&Id> = self.children.iter().map(|child| &child.source_session_id).collect();
        let has_turn = |index: Option<Count>| index.is_none_or(|index| turns.contains(&index));
        let has_child = |id: &Option<Id>| id.as_ref().is_none_or(|id| children.contains(id));
        turns.len() == self.turns.len()
            && children.len() == self.children.len()
            && self.children.iter().all(|child| has_turn(child.spawn_turn_index))
            && self.interactions.iter().all(|interaction| {
                session.holds(interaction.at)
                    && has_turn(interaction.turn_index)
                    && has_child(&interaction.child_source_session_id)
            })
    }

    /// The time of the recorded turns is the active one, and the idle one is the rest of the Session.
    fn adds_up(&self) -> bool {
        let is_recorded = |turn: &&Turn| turn.timing_status == TimingStatus::Recorded;
        let recorded = self.turns.iter().filter(is_recorded).count();
        let (Some(active), Some(idle)) = (self.active_duration_ms, self.idle_duration_ms) else {
            return self.active_duration_ms.is_none()
                && self.idle_duration_ms.is_none()
                && matches!(self.duration_status, DurationStatus::Unavailable)
                && recorded == 0;
        };
        let has_its_status = match self.duration_status {
            DurationStatus::Recorded => recorded == self.turns.len(),
            DurationStatus::Partial => recorded > 0 && idle != Amount(0.0),
            DurationStatus::Unavailable => false,
        };
        // Neither is longer than the Session then, since neither is less than nothing.
        has_its_status
            && Amount(active.0 + idle.0) == self.elapsed_duration_ms
            && time_of(self.turns.iter().flat_map(|turn| turn.intervals.iter())) == active
    }
}

impl Coverage {
    fn is_sound(&self) -> bool {
        let Self {
            child_discovery,
            grouping,
            interaction_attribution,
            prompt_bodies,
            recorded_timing,
        } = self;
        [
            child_discovery,
            grouping,
            interaction_attribution,
            prompt_bodies,
            recorded_timing,
        ]
        .into_iter()
        .all(CoverageFact::is_sound)
    }
}

impl CoverageFact {
    /// Where something is left out, a reason says why.
    fn is_sound(&self) -> bool {
        let reasons: HashSet<&Reason> = self.reasons.iter().collect();
        reasons.len() == self.reasons.len()
            && match self.status {
                CoverageStatus::Complete => reasons.is_empty() && self.omitted_count == Some(Count(0)),
                CoverageStatus::Partial | CoverageStatus::Unavailable => !reasons.is_empty(),
            }
    }
}

impl Phase {
    fn is_sound(&self, session: Span) -> bool {
        let span = Span {
            end_at: self.end_at,
            start_at: self.start_at,
        };
        is_priced(self.cost, self.cost_kind)
            && is_told(self.effort.as_ref(), self.effort_kind)
            && self.tokens.is_sound()
            && session.encloses(span)
    }
}

impl Tokens {
    fn is_sound(&self) -> bool {
        self.total.0 == self.input.0 + self.output.0 + self.cache_read.0 + self.cache_write.0
    }
}

impl Prompt {
    /// One without a text is there for the turn that it opened. Its text did not fit.
    fn is_sound(&self) -> bool {
        self.truncated || !self.text.is_empty()
    }
}

impl Turn {
    fn is_sound(&self, session: Span) -> bool {
        let span = Span {
            end_at: self.end_at,
            start_at: self.start_at,
        };
        is_priced(self.cost, self.cost_kind)
            && is_told(self.effort.as_ref(), self.effort_kind)
            && self.tokens.is_sound()
            && session.encloses(span)
            && self.intervals.iter().all(|interval| span.encloses(*interval))
            && match (self.timing_status, self.duration_ms) {
                (TimingStatus::Recorded, Some(duration)) => {
                    !self.intervals.is_empty() && time_of(self.intervals.iter()) == duration
                }
                (TimingStatus::Unavailable, None) => self.intervals.is_empty(),
                (TimingStatus::Recorded, None) | (TimingStatus::Unavailable, Some(_)) => false,
            }
    }
}

fn is_priced(cost: Option<Amount>, kind: CostKind) -> bool {
    cost.is_none() == (kind == CostKind::Unknown)
}

fn is_told(effort: Option<&Label>, kind: EffortKind) -> bool {
    effort.is_some() == (kind == EffortKind::Recorded)
}

impl Span {
    fn holds(self, instant: Instant) -> bool {
        self.start_at <= instant && instant <= self.end_at
    }

    /// Whether the other one is a span at all, and within this one.
    fn encloses(self, other: Self) -> bool {
        self.start_at <= other.start_at && other.start_at <= other.end_at && other.end_at <= self.end_at
    }

    fn length(self) -> Amount {
        Amount(self.end_at.ms_since(self.start_at))
    }
}

/// For how long at least one of them lasts.
fn time_of<'a>(spans: impl Iterator<Item = &'a Span>) -> Amount {
    let mut spans: Vec<Span> = spans.copied().collect();
    spans.sort_by_key(|span| (span.start_at, span.end_at));
    let mut spans = spans.into_iter();
    let Some(mut current) = spans.next() else {
        return Amount(0.0);
    };
    let mut time = 0.0;
    for span in spans {
        if span.start_at > current.end_at {
            time += current.length().0;
            current = span;
        } else {
            current.end_at = current.end_at.max(span.end_at);
        }
    }
    Amount(time + current.length().0)
}
