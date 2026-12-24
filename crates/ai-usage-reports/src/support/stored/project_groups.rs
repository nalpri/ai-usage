//! The project groups that a revision was published with: as they were configured, and what each of them came to.

use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::{Map, Value};

use super::{has_exactly, has_some, is_amount, is_count, is_filled, is_list};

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
        && !do_share_a_source(groups)
}

/// What the reference says of groups that [`are_configs`] refuses.
pub(crate) fn refusal_of(value: &Value) -> Option<String> {
    if are_configs(value) {
        return None;
    }
    let refused = |reason: &str| Some(format!("Invalid project groups: {reason}"));
    let Some(groups) = value.as_array().filter(|groups| groups.iter().all(is_config)) else {
        return refused("every group must have an id, name, and at least one source selector");
    };
    let id_of = |group: &Value| group.get("id").and_then(Value::as_str).unwrap_or_default().to_owned();
    let mut ids = HashSet::new();
    if let Some(repeated) = groups.iter().map(id_of).find(|id| !ids.insert(id.clone())) {
        return refused(&format!("duplicate id \"{repeated}\""));
    }
    let pairs = groups.iter().zip(1..).flat_map(|(left, next)| {
        let later = groups.iter().skip(next);
        later.map(move |right| [left.clone(), right.clone()])
    });
    let [left, right] = pairs.into_iter().find(|pair| do_share_a_source(pair))?;
    refused(&format!(
        "overlapping selectors between \"{}\" and \"{}\"",
        id_of(&left),
        id_of(&right)
    ))
}

/// Whether the groups have the members that this version knows and no other.
pub(super) fn are_known(configs: &Value) -> bool {
    is_list(configs, |group| {
        has_exactly(group, &["id", "name", "sources"], |name, value| {
            name != "sources"
                || is_list(value, |selector| {
                    has_some(selector, &[], |name, _| SELECTOR_MEMBERS.contains(&name))
                })
        })
    })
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

/// What a selector names, in the order of [`SELECTOR_MEMBERS`]. It takes any value of the others.
type Named<'a> = [Option<Cow<'a, str>>; SELECTOR_MEMBERS.len()];
/// Which members a selector names, a bit for each.
type Shape = usize;

/// Whether selectors of two groups agree on every member that both name.
///
/// A configuration may hold tens of thousands of selectors, too many to compare each with each. So each is noted by what it
/// shares with every shape that occurs, and looked for among those of the groups before.
fn do_share_a_source(groups: &[Value]) -> bool {
    let selectors: Vec<(usize, Named<'_>)> = (0..)
        .zip(groups)
        .flat_map(|(group, config)| sources_of(config).map(move |source| (group, named_by(source))))
        .collect();
    let shapes: BTreeSet<Shape> = selectors.iter().map(|(_, named)| shape_of(named)).collect();
    // The first group with a selector of this shape that names these values.
    let mut owners: HashMap<(Shape, [Option<&str>; SELECTOR_MEMBERS.len()]), usize> = HashMap::new();
    for (group, named) in &selectors {
        let shape = shape_of(named);
        let shared_with = |other: Shape| {
            let mut index = 0..;
            named.each_ref().map(|value| {
                let is_shared = index.next().is_some_and(|index: usize| other & (1 << index) != 0);
                value.as_deref().filter(|_| is_shared)
            })
        };
        let is_taken = |other: &Shape| {
            let owner = owners.get(&(*other, shared_with(*other)));
            owner.is_some_and(|owner| owner != group)
        };
        if shapes.iter().any(is_taken) {
            return true;
        }
        for other in &shapes {
            owners.entry((shape, shared_with(*other))).or_insert(*group);
        }
    }
    false
}

fn sources_of(group: &Value) -> impl Iterator<Item = &Map<String, Value>> {
    let sources = group.get("sources").and_then(Value::as_array);
    sources.into_iter().flatten().filter_map(Value::as_object)
}

fn named_by(selector: &Map<String, Value>) -> Named<'_> {
    SELECTOR_MEMBERS.map(|name| {
        let text = selector.get(name)?.as_str()?;
        Some(if name == "project" {
            Cow::Owned(text.to_lowercase())
        } else {
            Cow::Borrowed(text)
        })
    })
}

fn shape_of(named: &Named<'_>) -> Shape {
    let bits = named.iter().enumerate().filter(|(_, value)| value.is_some());
    bits.map(|(index, _)| 1 << index).sum()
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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn configs(groups: &[&[Value]]) -> Value {
        let group = |(index, sources): (usize, &&[Value])| json!({ "id": index.to_string(), "name": "A group", "sources": sources });
        groups.iter().enumerate().map(group).collect()
    }

    #[test]
    fn no_two_groups_take_the_same_source() {
        let on = |machine: &str, path: &str| json!({ "machineId": machine, "sourcePath": path });
        for (groups, is_apart) in [
            (
                configs(&[&[on("a", "/1"), on("a", "/1")], &[on("a", "/2")], &[on("b", "/1")]]),
                true,
            ),
            (configs(&[&[on("a", "/1")], &[on("b", "/1"), on("a", "/1")]]), false),
            // One that names less takes more, wherever it stands.
            (configs(&[&[json!({ "machineId": "a" })], &[on("b", "/1")]]), true),
            (configs(&[&[json!({ "machineId": "a" })], &[on("a", "/1")]]), false),
            (configs(&[&[on("a", "/1")], &[json!({ "machineId": "a" })]]), false),
            // What one names and the other does not keeps nothing apart.
            (
                configs(&[&[json!({ "gitRemote": "g" })], &[json!({ "project": "p" })]]),
                false,
            ),
            (
                configs(&[&[json!({ "project": "Same" })], &[json!({ "project": "sAME" })]]),
                false,
            ),
            // Of two selectors that agree on a part, the first one is noted. The other counts too.
            (
                configs(&[&[on("a", "/1")], &[on("a", "/2")], &[json!({ "sourcePath": "/2" })]]),
                false,
            ),
        ] {
            assert_eq!(are_configs(&groups), is_apart, "{groups}");
        }
    }

    #[test]
    fn a_large_configuration_takes_no_time() {
        let group = |id: &str| {
            let sources: Vec<Value> = (0..50_000)
                .map(|index| json!({ "sourcePath": format!("/{id}/{index}") }))
                .collect();
            json!({ "id": id, "name": id, "sources": sources })
        };
        assert!(are_configs(&json!([group("a"), group("b")])));
    }
}
