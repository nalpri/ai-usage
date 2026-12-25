//! What the project groups of a publication come to when only a part of its Sessions is asked for. The Rust counterpart of
//! `filteredProjectGroups` of `apps/cli/src/usage-read-model.ts`.

use std::cmp::Ordering;
use std::collections::HashMap;

use ai_usage_domain::json_input::ExactJson;
use serde_json::{Map, Value, json};

use super::number::count;
use super::{Origin, Report, ReportError, usage_of};

#[derive(Default)]
struct Sums {
    cache: f64,
    cost: f64,
    fresh: f64,
    lines_added: f64,
    lines_deleted: f64,
    priced: u64,
    sessions: u64,
    tokens: f64,
    tools: f64,
    turns: f64,
    sources: HashMap<String, SourceSums>,
}

#[derive(Default)]
struct SourceSums {
    sessions: u64,
    tokens: f64,
}

/// `None` when the report was published without groups. The ones of files are of all the Sessions, whatever is asked for.
pub(super) fn project_groups(report: &mut Report<'_>) -> Result<Option<Vec<Value>>, ReportError> {
    let exact = &report.support;
    let Some(published) = exact.value().get("projectGroups").and_then(Value::as_array) else {
        return Ok(None);
    };
    let Origin::Published { rows, grouped } = &mut report.origin else {
        return Ok(Some(published.clone()));
    };
    let mut sums: HashMap<String, Sums> = HashMap::new();
    for membership in grouped {
        let usage = usage_of(&rows.read(membership.ordinal)?)?;
        let group = sums.entry(membership.group.clone()).or_default();
        group.cache += count(usage.tok_cr);
        group.cost += usage.api_price()?.known_cost;
        // One after the other: a sum that no integer holds exactly depends on their order.
        for tokens in [usage.tok_in, usage.tok_out, usage.tok_cw] {
            group.fresh += count(tokens);
        }
        group.lines_added += count(usage.lines_added.unwrap_or(0));
        group.lines_deleted += count(usage.lines_deleted.unwrap_or(0));
        group.priced += u64::from(usage.cost_known);
        group.sessions += 1;
        group.tokens += count(usage.token_total());
        group.tools += count(usage.tools);
        group.turns += count(usage.turns);
        if let Some(source) = &membership.source {
            let source = group.sources.entry(source.clone()).or_default();
            source.sessions += 1;
            source.tokens += count(usage.token_total());
        }
    }
    let mut groups: Vec<(Value, &Sums)> = published
        .iter()
        .filter_map(|group| {
            let sums = sums.get(&*exact.stored(group.get("id")?.as_str()?))?;
            Some((with_sums(group.as_object()?.clone(), sums, exact), sums))
        })
        .collect();
    groups.sort_by(|(_, left), (_, right)| {
        let descending = |left: f64, right: f64| right.partial_cmp(&left).unwrap_or(Ordering::Equal);
        descending(left.cost, right.cost).then_with(|| descending(left.fresh, right.fresh))
    });
    Ok(Some(groups.into_iter().map(|(group, _)| group).collect()))
}

/// The group with these sums in the places of the ones that it was published with.
fn with_sums(mut group: Map<String, Value>, sums: &Sums, exact: &ExactJson) -> Value {
    let sources = group.get("sources").and_then(Value::as_array).into_iter().flatten();
    let sources = sources.filter_map(|source| {
        let mut source = source.as_object()?.clone();
        let sums = sums.sources.get(&*exact.stored(source.get("id")?.as_str()?))?;
        source.insert("sessions".to_owned(), sums.sessions.into());
        source.insert("tokens".to_owned(), json!(sums.tokens));
        Some(Value::Object(source))
    });
    let sources: Vec<Value> = sources.collect();
    for (name, value) in [
        ("cache", json!(sums.cache)),
        ("cost", json!(sums.cost)),
        ("fresh", json!(sums.fresh)),
        ("linesAdded", json!(sums.lines_added)),
        ("linesDeleted", json!(sums.lines_deleted)),
        ("priced", json!(sums.priced)),
        ("sessions", json!(sums.sessions)),
        ("sources", Value::Array(sources)),
        ("tokens", json!(sums.tokens)),
        ("tools", json!(sums.tools)),
        ("turns", json!(sums.turns)),
    ] {
        group.insert(name.to_owned(), value);
    }
    Value::Object(group)
}
