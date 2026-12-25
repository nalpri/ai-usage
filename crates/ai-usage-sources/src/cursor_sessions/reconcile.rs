//! Which conversation each request of the exports belongs to. The Rust counterpart of `cursor-reconcile.ts` in
//! `packages/local-collectors`.
//!
//! An export does not say. So a request goes to the conversation that began last before it, unless that is too long ago.
//! What no conversation takes becomes Sessions of its own.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::Arc;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::source_turn::{HeldRow, MAX_TURNS_OF_A_ROW};
use ai_usage_domain::usage_row::{Cost, ModelSegment, OriginProvenance, RowSource, UsageRow, UsageRowInput};
use tokio_util::sync::CancellationToken;

use super::ReconcileRules;
use super::conversation::Conversation;
use super::exports::Turn;
use crate::input::{HistoryFault, go_on};

/// When a conversation takes requests, both ends included.
struct Window {
    /// Its place among the conversations.
    conversation: usize,
    begins: i64,
    ends: i64,
    /// What its own database says.
    tokens: u64,
}

/// The windows of all conversations that say when they began, in that order.
pub(super) struct Windows {
    windows: Vec<Window>,
    lead: i64,
}

/// The conversation that takes a request.
struct Taken {
    conversation: usize,
    /// Another one might have asked as well.
    is_ambiguous: bool,
}

impl Windows {
    pub(super) fn of(conversations: &[Conversation], rules: ReconcileRules) -> Self {
        let begun = |(index, conversation): (usize, &Conversation)| {
            let begins = conversation.start()?.ms();
            Some(Window {
                conversation: index,
                begins,
                ends: begins.saturating_add(signed(rules.longest_session_ms)),
                tokens: conversation.tokens().total(),
            })
        };
        let mut windows: Vec<Window> = conversations.iter().enumerate().filter_map(begun).collect();
        windows.sort_by_key(|window| window.begins);
        let mut next = None;
        for window in windows.iter_mut().rev() {
            window.ends = next.map_or(window.ends, |next: i64| window.ends.min(next - 1));
            next = Some(window.begins);
        }
        Self {
            windows,
            lead: signed(rules.lead_ms),
        }
    }

    /// The ones that a request at this moment may belong to. Neither the beginnings nor the ends ever go back from one
    /// window to the next, so they are neighbours.
    fn around(&self, at: Instant) -> &[Window] {
        let first = self.windows.partition_point(|window| window.ends < at.ms());
        let last = self.begun_until(at.ms().saturating_add(self.lead));
        self.windows.get(first..last).unwrap_or_default()
    }

    /// How many began until then.
    fn begun_until(&self, ms: i64) -> usize {
        self.windows.partition_point(|window| window.begins <= ms)
    }

    pub(super) fn is_orphan(&self, turn: &Turn) -> bool {
        self.around(turn.source.at).is_empty()
    }

    /// The conversation that began nearest to the request, and of two the one that used less until now.
    fn take(&self, turn: &Turn) -> Option<Taken> {
        let at = turn.source.at.ms();
        let candidates = self.around(turn.source.at);
        let nearest = candidates
            .iter()
            .min_by_key(|window| (window.begins.abs_diff(at), window.tokens))?;
        let begun_nearby = self.begun_until(at.saturating_add(self.lead))
            - self
                .windows
                .partition_point(|window| window.begins < at.saturating_sub(self.lead));
        Some(Taken {
            conversation: nearest.conversation,
            is_ambiguous: candidates.len() > 1 || begun_nearby > 1,
        })
    }
}

/// No moment is further away than the largest number.
fn signed(ms: u64) -> i64 {
    i64::try_from(ms).unwrap_or(i64::MAX)
}

/// The requests of one Session, in the order of their dates. There is always one.
pub(super) struct Turns {
    first: Arc<Turn>,
    others: Vec<Arc<Turn>>,
}

/// What a row is made of.
pub(super) enum Session {
    /// The exports tell nothing of it.
    Conversation(Conversation),
    Exported {
        conversation: Conversation,
        turns: Turns,
        is_ambiguous: bool,
    },
    /// Requests that belong to no conversation.
    Orphan(Turns),
}

/// Gives each request to its conversation. The conversations stay in their order, and the Sessions of nobody come after
/// them.
pub(super) fn reconcile(
    conversations: Vec<Conversation>,
    turns: Vec<Arc<Turn>>,
    windows: &Windows,
    rules: ReconcileRules,
    cancellation: &CancellationToken,
) -> Result<Vec<Session>, HistoryFault> {
    let mut taken: HashMap<usize, (Turns, bool)> = HashMap::new();
    let mut orphans = Vec::new();
    for turn in turns {
        go_on(cancellation)?;
        let Some(Taken {
            conversation,
            is_ambiguous,
        }) = windows.take(&turn)
        else {
            orphans.push(turn);
            continue;
        };
        match taken.entry(conversation) {
            Entry::Occupied(mut held) => {
                let (turns, was_ambiguous) = held.get_mut();
                turns.others.push(turn);
                *was_ambiguous |= is_ambiguous;
            }
            Entry::Vacant(none) => {
                none.insert((Turns::of(turn), is_ambiguous));
            }
        }
    }
    let with_turns = |(index, conversation)| match taken.remove(&index) {
        None => Session::Conversation(conversation),
        Some((turns, is_ambiguous)) => Session::Exported {
            conversation,
            turns,
            is_ambiguous,
        },
    };
    let mut sessions: Vec<Session> = conversations.into_iter().enumerate().map(with_turns).collect();
    sessions.extend(clusters(orphans, rules).into_iter().map(Session::Orphan));
    Ok(sessions)
}

/// The Sessions of requests that belong to no conversation. They come in the order of their dates.
pub(super) fn clusters(turns: Vec<Arc<Turn>>, rules: ReconcileRules) -> Vec<Turns> {
    let mut clusters: Vec<Turns> = Vec::new();
    for turn in turns {
        let is_near = |cluster: &&mut Turns| {
            let apart = turn.source.at.ms() - cluster.last().source.at.ms();
            apart <= signed(rules.gap_ms)
        };
        match clusters.last_mut().filter(is_near) {
            Some(cluster) => cluster.others.push(turn),
            None => clusters.push(Turns::of(turn)),
        }
    }
    clusters
}

impl Turns {
    const fn of(first: Arc<Turn>) -> Self {
        Self {
            first,
            others: Vec::new(),
        }
    }

    fn last(&self) -> &Turn {
        self.others.last().unwrap_or(&self.first)
    }

    fn iter(&self) -> impl Iterator<Item = &Turn> {
        std::iter::once(&self.first).chain(&self.others).map(Arc::as_ref)
    }

    const fn count(&self) -> usize {
        1 + self.others.len()
    }

    /// The row of a Session that no database knows.
    pub(super) fn row(&self, now: Instant) -> UsageRow {
        let input = UsageRowInput {
            provider: "Cursor sub".to_owned(),
            name: format!("Cursor export {}", self.first.source.at),
            origin_provenance: Some(OriginProvenance::OriginUnsupported),
            date: Some(self.first.source.at),
            turns: count(self.count()),
            source: RowSource {
                harness_key: "cursor".to_owned(),
                ..RowSource::default()
            },
            ..UsageRowInput::default()
        };
        self.measured(input).normalize(now)
    }

    /// The row of a conversation, of which the exports have the last word on the models, the tokens and the costs.
    fn row_of(&self, conversation: UsageRow, is_ambiguous: bool, now: Instant) -> UsageRow {
        let input = UsageRowInput {
            provider: conversation.provider,
            name: conversation.name,
            title_source: conversation.title_source,
            origin_provenance: conversation.origin_provenance,
            project: conversation.project,
            date: conversation.date,
            turns: match conversation.turns {
                0 => count(self.count()),
                turns => turns,
            },
            tools: conversation.tools,
            lines_added: conversation.lines_added,
            lines_deleted: conversation.lines_deleted,
            ambiguous: is_ambiguous.then_some(true),
            source: conversation.source,
            ..UsageRowInput::default()
        };
        self.measured(input).normalize(now)
    }

    /// Adds what the requests add up to.
    #[expect(clippy::cast_precision_loss, reason = "JavaScript counts tokens in doubles")]
    fn measured(&self, session: UsageRowInput) -> UsageRowInput {
        let mut places: HashMap<&str, usize> = HashMap::new();
        let mut segments: Vec<ModelSegment> = Vec::new();
        let mut totals: Vec<f64> = Vec::new();
        let (mut cost_actual, mut cost_quota) = (0.0, 0.0);
        for Turn {
            source,
            cost_approx,
            is_cost_known,
            ..
        } in self.iter()
        {
            let place = *places.entry(&source.model).or_insert_with(|| {
                segments.push(ModelSegment::empty(source.model.clone()));
                totals.push(0.0);
                totals.len() - 1
            });
            segments[place].add(&ModelSegment {
                cost_approx: *cost_approx,
                cost_known: *is_cost_known,
                model: String::new(),
                tok_cr: source.tokens.cache_read,
                tok_cw: source.tokens.cache_write,
                tok_in: source.tokens.input,
                tok_out: source.tokens.output,
            });
            totals[place] += source.tokens.total() as f64;
            cost_actual += source.cost_actual;
            cost_quota += source.cost_quota;
        }
        let mut dominant = 0;
        for (place, total) in totals.iter().enumerate() {
            if *total > totals[dominant] {
                dominant = place;
            }
        }
        let names: Vec<String> = segments.iter().map(|segment| segment.model.clone()).collect();
        UsageRowInput {
            harness: "Cursor".to_owned(),
            end_date: Some(self.last().source.at),
            model: names[dominant].clone(),
            models: (names.len() > 1).then_some(names),
            model_segments: segments,
            cost: Cost::Charged(Some(cost_actual)),
            cost_quota: Some(Some(cost_quota)),
            calls: count(self.count()),
            source: RowSource {
                artifact_path: Some(Some(self.first.path.to_string())),
                ..session.source
            },
            ..session
        }
    }
}

impl Session {
    /// The requests of a Session that is no conversation.
    pub(super) const fn of_nobody(&self) -> Option<&Turns> {
        match self {
            Self::Orphan(turns) => Some(turns),
            Self::Conversation(_) | Self::Exported { .. } => None,
        }
    }

    /// Whether it has more requests than the store remembers of one row.
    pub(super) fn has_too_many_turns(&self) -> bool {
        match self {
            Self::Conversation(_) => false,
            Self::Exported { turns, .. } | Self::Orphan(turns) => turns.count() > MAX_TURNS_OF_A_ROW,
        }
    }

    /// The row, with the requests that it holds, unless there are too many.
    pub(super) fn held_row(self, folders: &[String], read_at: Instant) -> HeldRow {
        let has_too_many_turns = self.has_too_many_turns();
        let (row, turns) = match self {
            Self::Conversation(conversation) => (conversation.row(folders, read_at), None),
            Self::Exported {
                conversation,
                turns,
                is_ambiguous,
            } => {
                let row = conversation.row(folders, read_at);
                (turns.row_of(row, is_ambiguous, read_at), Some(turns))
            }
            Self::Orphan(turns) => (turns.row(read_at), Some(turns)),
        };
        let turns = turns.filter(|_| !has_too_many_turns);
        HeldRow {
            row,
            turns: turns.map_or_else(Vec::new, |turns| turns.iter().map(|turn| turn.source.clone()).collect()),
        }
    }
}

const fn count(turns: usize) -> u64 {
    turns as u64
}
