//! The requests of the person, the answers of the models, and which answer belongs to which request.
//!
//! An answer is written as several records, each with the usage so far, and a Session that goes on may repeat records it
//! wrote. Each answer counts once.

pub(super) mod detail;

use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pricing::rates_for;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, ModelSegment, TokenCounts};

use super::graph::{Ancestry, Graph};
use super::names::{Name, Names};
use super::record::{Content, Event, ModelReply, Reply, Usage, total};

/// The later requests are not told apart, and the count is a lower bound.
const MAX_REQUESTS: usize = 1024;
/// The requests with what is worked on for each.
const MAX_ROUNDS: usize = 1024;
const MAX_REQUEST_BYTES: usize = 32 * 1024;
/// Of the requests together.
const MAX_REQUESTS_BYTES: usize = 1024 * 1024;

/// What was counted in a transcript.
pub(super) struct Counted {
    pub(super) requests: usize,
    prompts: Requests,
    placed: Placed,
    rounds: Rounds,
    cycle: bool,
    exhausted: bool,
    /// Why there may be no usage when there is neither a request nor an answer.
    pub(super) answers: Answers,
    /// The time that Claude Code says it worked. `None` when it never does.
    pub(super) active_ms: Option<i64>,
    /// Something could not be placed, or was too much.
    pub(super) is_partial: bool,
}

/// What the models answered.
#[derive(Default)]
pub(super) struct Answers {
    counted: Vec<Answer>,
    pub(super) unreadable_usages: u64,
    /// The answers whose usage is not said, which is not the same as none.
    pub(super) without_usage: u64,
}

struct Answer {
    at: Instant,
    model: Name,
    tokens: TokenCounts,
    tools: usize,
    uuid: Option<Name>,
}

/// The work that one request led to.
#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Round {
    /// By the place of the request.
    Of(usize),
    /// No request is known for this answer.
    Alone(Name),
    /// The same, for an answer that has no identity either.
    Unnamed(usize),
}

/// The events are in the order of their dates, and there is one at least.
pub(super) fn count(events: &[Event], graph: &Graph) -> Counted {
    let requests = Requests::of(events, graph);
    let targets = requests.by_uuid.keys().copied().collect();
    let mut ancestry = Ancestry::new(graph, &targets);
    let mut placed = Placed::default();
    let mut answers = Answers::default();
    let mut reading = Reading::default();
    for event in events {
        let Content::Answer { reply, .. } = &event.content else {
            continue;
        };
        match reply {
            Reply::Local => {}
            Reply::Malformed => answers.unreadable_usages += 1,
            Reply::Model(reply) => {
                let round = || requests.round_of(event, graph, &mut ancestry);
                reading.add(event, reply, graph, round, &mut answers, &mut placed);
            }
        }
    }
    let is_partial = requests.is_partial || placed.is_partial || ancestry.is_broken;
    let mut rounds = Rounds::new(requests.count);
    rounds.add_answers(&answers.counted, &placed);
    rounds.add_times(events, graph, &placed);
    Counted {
        requests: requests.count,
        answers,
        active_ms: rounds.active_ms(),
        is_partial: is_partial || rounds.is_partial,
        prompts: requests,
        placed,
        rounds,
        cycle: ancestry.cycle,
        exhausted: ancestry.exhausted,
    }
}

#[derive(Default)]
struct Requests {
    count: usize,
    indices: Vec<usize>,
    omitted: usize,
    grouping_partial: bool,
    by_uuid: HashMap<Name, usize>,
    by_prompt_id: HashMap<Name, usize>,
    is_partial: bool,
}

impl Requests {
    fn of(events: &[Event], graph: &Graph) -> Self {
        let mut requests = Self {
            is_partial: graph.has_conflicts,
            ..Self::default()
        };
        let mut all_bytes = 0;
        for (index, event) in events.iter().enumerate() {
            let Content::Request { bytes } = event.content else {
                continue;
            };
            if requests.count >= MAX_REQUESTS {
                requests.is_partial = true;
                requests.grouping_partial = true;
                requests.omitted += 1;
                continue;
            }
            let uuid = graph.identity(event);
            if uuid.is_some_and(|uuid| requests.by_uuid.contains_key(&uuid)) {
                requests.is_partial = true;
                requests.grouping_partial = true;
                continue;
            }
            // The reference keeps the texts, for another reader, and says when it cuts one.
            all_bytes += bytes;
            requests.is_partial |= bytes > MAX_REQUEST_BYTES || all_bytes > MAX_REQUESTS_BYTES;
            requests.indices.push(index);
            let place = requests.count;
            requests.count += 1;
            requests.by_uuid.extend(uuid.map(|uuid| (uuid, place)));
            if let Some(prompt_id) = event.prompt_id {
                requests.by_prompt_id.entry(prompt_id).or_insert(place);
            }
        }
        requests
    }

    /// The request above a record, or else the one that Claude Code gives it: a record that was too long breaks the chain.
    fn round_of(&self, event: &Event, graph: &Graph, ancestry: &mut Ancestry<'_>) -> Option<Round> {
        let above = ancestry.nearest(event.parent);
        let place = above.map_or_else(
            || self.by_prompt_id.get(&graph.prompt_id(event)?),
            |uuid| self.by_uuid.get(&uuid),
        );
        place.map(|place| Round::Of(*place))
    }
}

/// The round of each record of an answer that has an identity.
#[derive(Default)]
struct Placed {
    unattributed: u64,
    rounds: HashMap<Name, Round>,
    is_partial: bool,
}

/// What was seen of the answers so far.
#[derive(Default)]
struct Reading {
    /// The place of each message among the answers.
    messages: HashMap<(Name, Option<Name>), usize>,
    tools: HashSet<Name>,
}

impl Reading {
    fn add(
        &mut self,
        event: &Event,
        reply: &ModelReply,
        graph: &Graph,
        round: impl FnOnce() -> Option<Round>,
        answers: &mut Answers,
        placed: &mut Placed,
    ) {
        let place = reply.key.and_then(|key| self.messages.get(&key)).copied();
        if let Some(first) = place.and_then(|place| answers.counted.get_mut(place)) {
            // A call without an id may be one that was counted.
            first.tools += self.new_tools(reply.tools.iter().filter(|id| id.is_some()));
            let uuid = graph.identity(event);
            if let Some(round) = first.uuid.and_then(|first| placed.rounds.get(&first)).copied()
                && let Some(uuid) = uuid
            {
                placed.rounds.entry(uuid).or_insert(round);
            }
            let is_read = match &reply.usage {
                Usage::NotSaid => true,
                Usage::Unreadable => false,
                Usage::Counted(tokens) => first.goes_on_to(tokens),
            };
            answers.unreadable_usages += u64::from(!is_read);
            return;
        }
        let tokens = match &reply.usage {
            Usage::NotSaid => {
                answers.without_usage += 1;
                return;
            }
            Usage::Unreadable => {
                answers.unreadable_usages += 1;
                return;
            }
            Usage::Counted(tokens) => *tokens,
        };
        if let Some(key) = reply.key {
            self.messages.insert(key, answers.counted.len());
        }
        answers.counted.push(Answer {
            at: event.at,
            model: reply.model,
            tokens,
            tools: self.new_tools(&reply.tools),
            uuid: event.uuid,
        });
        let Some(uuid) = graph.identity(event) else {
            placed.is_partial = true;
            return;
        };
        let round = round();
        placed.unattributed += u64::from(round.is_none());
        placed.is_partial |= round.is_none();
        placed.rounds.insert(uuid, round.unwrap_or(Round::Alone(uuid)));
    }

    fn new_tools<'a>(&mut self, ids: impl IntoIterator<Item = &'a Option<Name>>) -> usize {
        let is_new = |id: &&Option<Name>| id.is_none_or(|id| self.tools.insert(id));
        ids.into_iter().filter(is_new).count()
    }
}

impl Answer {
    /// Takes the usage that a later record of the same message gives: what was asked stays, and what was answered grows.
    /// `false` when the counters are too large together.
    fn goes_on_to(&mut self, later: &TokenCounts) -> bool {
        let tokens = TokenCounts {
            output: self.tokens.output.max(later.output),
            ..self.tokens
        };
        let is_counter = total(&tokens) <= MAX_EXACT_INTEGER;
        if is_counter {
            self.tokens = tokens;
        }
        is_counter
    }
}

struct Rounds {
    timing_partial: bool,
    ungrouped: bool,
    known: HashMap<Round, RoundTimes>,
    is_partial: bool,
}

#[derive(Default)]
struct RoundTimes {
    last_answer: Option<Instant>,
    tokens: u64,
    /// In milliseconds since 1970.
    spans: Vec<(i64, i64)>,
    /// One of its times is wrong, so none of them counts.
    is_refused: bool,
}

impl Rounds {
    fn new(requests: usize) -> Self {
        let rounds = (0..requests).map(|place| (Round::Of(place), RoundTimes::default()));
        Self {
            known: rounds.collect(),
            timing_partial: false,
            ungrouped: false,
            is_partial: false,
        }
    }

    fn add_answers(&mut self, answers: &[Answer], placed: &Placed) {
        for (index, answer) in answers.iter().enumerate() {
            let round = answer.uuid.map_or(Round::Unnamed(index), |uuid| {
                let round = placed.rounds.get(&uuid).copied();
                round.unwrap_or(Round::Alone(uuid))
            });
            if !self.known.contains_key(&round) {
                self.ungrouped = true;
                self.is_partial = true;
                if self.known.len() >= MAX_ROUNDS {
                    continue;
                }
            }
            let round = self.known.entry(round).or_default();
            round.last_answer = Some(answer.at);
            let tokens = round.tokens + total(&answer.tokens);
            if tokens <= MAX_EXACT_INTEGER {
                round.tokens = tokens;
            } else {
                self.is_partial = true;
            }
        }
    }

    /// Claude Code writes at the end of a round how long it took.
    fn add_times(&mut self, events: &[Event], graph: &Graph, placed: &Placed) {
        let start = events.first().map(|event| event.at.ms());
        let targets = placed.rounds.keys().copied().collect();
        let mut ancestry = Ancestry::new(graph, &targets);
        for event in events {
            let Content::TurnEnd(duration) = event.content else {
                continue;
            };
            let answer = ancestry.nearest(event.parent);
            let round = answer.and_then(|uuid| placed.rounds.get(&uuid));
            let Some(round) = round.and_then(|round| self.known.get_mut(round)) else {
                self.timing_partial = true;
                self.is_partial = true;
                continue;
            };
            let end = event.at.ms();
            let is_last = round.last_answer.is_none_or(|last| last <= event.at);
            let span = duration
                .filter(|_| is_last)
                .and_then(|duration| end.checked_sub_unsigned(duration))
                .filter(|from| Some(*from) >= start);
            match span {
                Some(from) => round.spans.push((from, end)),
                None => {
                    round.is_refused = true;
                    self.timing_partial = true;
                    self.is_partial = true;
                }
            }
        }
    }

    /// The time in at least one of the rounds: several agents may work at once.
    fn active_ms(&self) -> Option<i64> {
        let rounds = self.known.values().filter(|round| !round.is_refused);
        union(rounds.flat_map(|round| &round.spans).copied().collect())
    }
}
fn union(mut spans: Vec<(i64, i64)>) -> Option<i64> {
    spans.sort_unstable();
    let mut spans = spans.into_iter();
    let (mut from, mut to) = spans.next()?;
    let mut active = 0;
    for (next_from, next_to) in spans {
        if next_from <= to {
            to = to.max(next_to);
        } else {
            active += to - from;
            (from, to) = (next_from, next_to);
        }
    }
    Some(active + to - from)
}

impl Answers {
    pub(super) fn len(&self) -> usize {
        self.counted.len()
    }

    pub(super) fn tools(&self) -> usize {
        self.counted.iter().map(|answer| answer.tools).sum()
    }

    /// The tokens together, and the number of answers that would have made them more than a counter holds.
    pub(super) fn tokens(&self) -> (TokenCounts, u64) {
        let mut sum = TokenCounts::default();
        let mut refused = 0;
        for Answer { tokens, .. } in &self.counted {
            if total(&sum) + total(tokens) > MAX_EXACT_INTEGER {
                refused += 1;
                continue;
            }
            sum.input += tokens.input;
            sum.output += tokens.output;
            sum.cache_read += tokens.cache_read;
            sum.cache_write += tokens.cache_write;
        }
        (sum, refused)
    }

    /// The work of each model, in the order in which they answered first, at the price of each answer's day.
    pub(super) fn segments(&self, names: &Names) -> Vec<ModelSegment> {
        let mut segments: Vec<ModelSegment> = Vec::new();
        let mut places = HashMap::new();
        for answer in &self.counted {
            let place = *places.entry(answer.model).or_insert(segments.len());
            if place == segments.len() {
                segments.push(ModelSegment {
                    cost_approx: 0.0,
                    cost_known: true,
                    model: names.owned(answer.model),
                    tok_cr: 0,
                    tok_cw: 0,
                    tok_in: 0,
                    tok_out: 0,
                });
            }
            let Some(segment) = segments.get_mut(place) else {
                continue;
            };
            let rates = rates_for(&segment.model, answer.at);
            // One answer after the other, for a sum of doubles depends on its order.
            segment.cost_approx += rates.map_or(0.0, |rates| rates.cost(&answer.tokens));
            segment.cost_known &= rates.is_some();
            segment.count(&answer.tokens);
        }
        segments
    }
}
