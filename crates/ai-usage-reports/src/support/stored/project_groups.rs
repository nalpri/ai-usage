//! The project groups that a revision was published with: as they were configured, and what each of them came to.

use std::collections::HashSet;

use serde_json::{Map, Value};

use super::{has_exactly, is_amount, is_count, is_filled, is_list};

/// What a selector may name a source by.
pub(super) const SELECTOR_MEMBERS: [&str; 4] = ["gitRemote", "machineId", "project", "sourcePath"];

/// Whether these are configured groups that share neither an identity nor a source. Unlike everywhere else, a group and a
/// selector may have members that nobody knows.
pub(super) fn are_configs(value: &Value) -> bool {
    let Some(groups) = value.as_array() else {
        return false;
    };
    let mut ids = HashSet::new();
    groups
        .iter()
        .all(|group| is_config(group) && ids.insert(group.get("id").and_then(Value::as_str)))
        && groups
            .iter()
            .enumerate()
            .all(|(index, left)| groups.iter().skip(index + 1).all(|right| !do_overlap(left, right)))
}

fn is_config(value: &Value) -> bool {
    ["id", "name"].iter().all(|name| value.get(name).is_some_and(is_filled))
        && value.get("sources").is_some_and(|sources| {
            is_list(sources, is_selector) && sources.as_array().is_some_and(|sources| !sources.is_empty())
        })
}

fn is_selector(value: &Value) -> bool {
    let named: Vec<&Value> = SELECTOR_MEMBERS.iter().filter_map(|name| value.get(name)).collect();
    !named.is_empty() && named.into_iter().all(is_filled)
}

fn do_overlap(left: &Value, right: &Value) -> bool {
    sources_of(left)
        .any(|left| sources_of(right).any(|right| SELECTOR_MEMBERS.iter().all(|name| do_agree(name, left, right))))
}

fn sources_of(group: &Value) -> impl Iterator<Item = &Map<String, Value>> {
    let sources = group.get("sources").and_then(Value::as_array);
    sources.into_iter().flatten().filter_map(Value::as_object)
}

/// Whether one source could have both: a selector that does not name the member takes any.
fn do_agree(name: &str, left: &Map<String, Value>, right: &Map<String, Value>) -> bool {
    let text_of = |selector: &Map<String, Value>| {
        let text = selector.get(name)?.as_str()?;
        Some(if name == "project" {
            text.to_lowercase()
        } else {
            text.to_owned()
        })
    };
    match (text_of(left), text_of(right)) {
        (Some(left), Some(right)) => left == right,
        _ => true,
    }
}

pub(super) fn is_group(value: &Value) -> bool {
    has_exactly(
        value,
        &[
            "cache",
            "cost",
            "fresh",
            "grouped",
            "id",
            "linesAdded",
            "linesDeleted",
            "name",
            "priced",
            "sessions",
            "sources",
            "tokens",
            "tools",
            "turns",
        ],
        |name, value| match name {
            "cost" => is_amount(value),
            "grouped" => value.is_boolean(),
            "id" | "name" => value.is_string(),
            "sources" => is_list(value, is_source),
            _ => is_count(value),
        },
    )
}

fn is_source(value: &Value) -> bool {
    has_exactly(
        value,
        &[
            "gitRemote",
            "id",
            "machineId",
            "machineLabel",
            "project",
            "sessions",
            "sourcePath",
            "tokens",
        ],
        |name, value| match name {
            "sessions" | "tokens" => is_count(value),
            _ => value.is_string(),
        },
    )
}
