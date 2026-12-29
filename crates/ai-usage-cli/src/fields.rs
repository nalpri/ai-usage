//! Terminal spellings for the checked JSON projections of Work and delegation.
use ai_usage_domain::usage_row::exact_count;
use serde_json::Value;

pub(crate) fn text(value: &Value) -> &str {
    value.as_str().unwrap_or("—")
}

pub(crate) fn items(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

pub(crate) fn count(value: &Value) -> u64 {
    value.as_number().and_then(exact_count).unwrap_or_default()
}

pub(crate) fn joined(values: &Value) -> String {
    items(values).iter().map(text).collect::<Vec<_>>().join(", ")
}
