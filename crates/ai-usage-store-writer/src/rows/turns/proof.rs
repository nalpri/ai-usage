//! Which turns a row was made of that was stored without a record of them, told by what they add up to.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::source_turn::TurnKey;
use ai_usage_domain::usage_row::{TokenCounts, UsageRow};

use super::{Held, HeldTurn};

/// How far two costs may be apart that are the same but for the order in which they were added: this much of a dollar, or
/// of the cost when that is more.
const COST_TOLERANCE: f64 = 1e-9;

/// The turns that are held now and that add up to everything that the row says. A row of a Session has them all in its
/// time. A row of no Session may leave out those that a Session holds, as it was made before the Session was found.
pub(super) fn turns_of(row: &UsageRow, held: &Held, lead_ms: u64) -> Option<Vec<TurnKey>> {
    let is_session = row.source.source_session_id.is_some();
    if is_session && row.source.artifact().is_none_or(str::is_empty) {
        return None;
    }
    let (start, end) = (row.date?.ms(), row.active_at()?.ms());
    let from = if is_session {
        start.saturating_sub_unsigned(lead_ms)
    } else {
        start
    };
    let first = held.turns.partition_point(|held| held.turn.at.ms() < from);
    let last = held.turns.partition_point(|held| held.turn.at.ms() <= end);
    let all: Vec<&HeldTurn> = held.turns.get(first..last)?.iter().collect();
    let begins_and_ends = |turns: &[&HeldTurn]| {
        let at = |turn: Option<&&HeldTurn>| turn.map(|held| held.turn.at.ms());
        at(turns.last()) == Some(end) && (is_session || at(turns.first()) == Some(start))
    };
    let is_proved = |turns: &[&HeldTurn]| begins_and_ends(turns) && add_up(row, turns);
    if is_proved(&all) {
        return Some(keys(&all));
    }
    if is_session {
        return None;
    }
    let count = all.len();
    let of_nobody: Vec<&HeldTurn> = all
        .into_iter()
        .filter(|turn| !held.holders[turn.holder].is_session)
        .collect();
    (of_nobody.len() < count && is_proved(&of_nobody)).then(|| keys(&of_nobody))
}

fn keys(turns: &[&HeldTurn]) -> Vec<TurnKey> {
    turns.iter().map(|held| held.turn.key).collect()
}

fn add_up(row: &UsageRow, turns: &[&HeldTurn]) -> bool {
    let Some(cost_actual) = row.cost_actual else {
        return false;
    };
    let mut all = TokenCounts::default();
    let mut of_models: HashMap<&str, TokenCounts> = HashMap::new();
    let (mut actual, mut quota) = (0.0, 0.0);
    for HeldTurn { turn, .. } in turns {
        add(&mut all, &turn.tokens);
        add(of_models.entry(&turn.model).or_default(), &turn.tokens);
        actual += turn.cost_actual;
        quota += turn.cost_quota;
    }
    u64::try_from(turns.len()) == Ok(row.calls)
        && all == row.tokens()
        && are_close(actual, cost_actual)
        && row.cost_quota.flatten().is_none_or(|cost| are_close(quota, cost))
        && are_of_models(row, &of_models)
}

fn are_of_models(row: &UsageRow, turns: &HashMap<&str, TokenCounts>) -> bool {
    let segments = row.model_segments.as_deref().unwrap_or_default();
    if segments.is_empty() {
        let models: HashSet<&str> = match &row.models {
            Some(models) => models.iter().map(String::as_str).collect(),
            None => HashSet::from([row.model.as_str()]),
        };
        return models.len() == turns.len() && models.iter().all(|model| turns.contains_key(model));
    }
    let models: HashSet<&str> = segments.iter().map(|segment| segment.model.as_str()).collect();
    models.len() == segments.len()
        && models.len() == turns.len()
        && segments
            .iter()
            .all(|segment| turns.get(segment.model.as_str()) == Some(&segment.tokens()))
}

/// A sum that no number holds is more than any row has.
const fn add(sum: &mut TokenCounts, tokens: &TokenCounts) {
    sum.input = sum.input.saturating_add(tokens.input);
    sum.output = sum.output.saturating_add(tokens.output);
    sum.cache_read = sum.cache_read.saturating_add(tokens.cache_read);
    sum.cache_write = sum.cache_write.saturating_add(tokens.cache_write);
}

fn are_close(sum: f64, cost: f64) -> bool {
    (sum - cost).abs() <= COST_TOLERANCE * cost.abs().max(1.0)
}
