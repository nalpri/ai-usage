//! The harnesses and the models that cost the most.

use std::collections::HashSet;

use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::text::{trimmed, utf16_order};
use ai_usage_store::StoreFailure;

use super::together;

const MAX_GROUPS: usize = 5;
/// The key of the group that stands for the ones past the first, unless one of them is called so.
const OTHER: &str = "__ai_usage_other__";

/// Each list goes from the greatest cost to the smallest. The last harness may stand for all that come after it.
#[derive(Clone, Debug, PartialEq)]
pub struct ExecutiveOverview {
    pub harnesses: Vec<ExecutiveGroup>,
    pub models: Vec<ExecutiveGroup>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ExecutiveGroup {
    pub key: String,
    pub label: String,
    pub price: ApiPrice,
    /// Those that were read from a cache too.
    pub tokens: f64,
    pub sessions: u64,
    pub unmeasured_sessions: u64,
}

impl ExecutiveOverview {
    pub(super) fn new(harnesses: Vec<ExecutiveGroup>, models: Vec<ExecutiveGroup>) -> Result<Self, StoreFailure> {
        let mut models = ranked(models);
        models.truncate(MAX_GROUPS);
        let overview = Self {
            harnesses: with_others(ranked(harnesses))?,
            models,
        };
        let is_named = |group: &ExecutiveGroup| !group.key.is_empty() && trimmed(&group.key) == group.key;
        if overview.harnesses.iter().chain(&overview.models).all(is_named) {
            return Ok(overview);
        }
        Err(StoreFailure::corrupt(
            "An executive group of the report has no name, or blanks around it",
        ))
    }
}

fn ranked(mut groups: Vec<ExecutiveGroup>) -> Vec<ExecutiveGroup> {
    groups.sort_by(|left, right| {
        let costs = right.price.known_cost.total_cmp(&left.price.known_cost);
        costs.then_with(|| utf16_order(&left.key, &right.key))
    });
    groups
}

fn with_others(mut groups: Vec<ExecutiveGroup>) -> Result<Vec<ExecutiveGroup>, StoreFailure> {
    if groups.len() <= MAX_GROUPS {
        return Ok(groups);
    }
    let key = unused_key(groups.iter().map(|group| group.key.as_str()));
    let others = groups.split_off(MAX_GROUPS - 1);
    groups.push(ExecutiveGroup {
        key,
        label: "Other".to_owned(),
        price: together(others.iter().map(|group| group.price))?,
        tokens: others.iter().fold(0.0, |tokens, group| tokens + group.tokens),
        sessions: others.iter().map(|group| group.sessions).sum(),
        // A fork has the harness of its root, so no group counts a Session that another one covers.
        unmeasured_sessions: others.iter().map(|group| group.unmeasured_sessions).sum(),
    });
    Ok(groups)
}

/// A key for the group that stands for others, which none of them has.
pub(super) fn unused_key<'a>(taken: impl Iterator<Item = &'a str>) -> String {
    let taken: HashSet<&str> = taken.collect();
    let mut key = OTHER.to_owned();
    while taken.contains(key.as_str()) {
        key.insert(0, '_');
    }
    key
}
