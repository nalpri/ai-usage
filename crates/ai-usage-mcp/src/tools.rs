//! The tools: what a client is told of them, and what it gets for a call.
//!
//! `tools.json` holds the definitions of the TypeScript server, as `tests/golden/make-protocol.js` found them. Three of
//! them are of tools that this server does not have: `work.context`, `delegation.status` and `delegation.list` read what
//! no crate reads yet.

use ai_usage_domain::json_output::stringify;
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Tool {
    Qualify,
    Start,
    Cancel,
    Evaluate,
}

impl Tool {
    fn named(name: &str) -> Option<Self> {
        match name {
            "delegation.qualify" => Some(Self::Qualify),
            "delegation.start" => Some(Self::Start),
            "delegation.cancel" => Some(Self::Cancel),
            "delegation.evaluate" => Some(Self::Evaluate),
            _ => None,
        }
    }
}

/// The tools of this server, with their definitions.
pub(crate) fn definitions() -> Result<Vec<(Tool, Value)>, serde_json::Error> {
    let definitions: Vec<Value> = serde_json::from_str(include_str!("tools.json"))?;
    let known = definitions.into_iter().filter_map(|definition| {
        let tool = Tool::named(definition["name"].as_str()?)?;
        Some((tool, definition))
    });
    Ok(known.collect())
}

/// The result of a call that did what it was for. An engine never answers with more than 48 KiB, a quarter of what the
/// TypeScript server lets through.
pub(crate) fn succeeded(payload: &Value) -> Value {
    json!({ "content": [{ "type": "text", "text": stringify(payload) }], "structuredContent": payload })
}

/// The result of a call that failed, which a model reads as well.
pub(crate) fn failed(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}
