//! What a report or a file of Sessions says that a reader should know: the counterpart of `isUsageReportWarnings`.

use serde_json::Value;

const REASONS: [&str; 4] = ["broad-selector", "legacy-alias", "partial-group", "unmatched-group"];
const SELECTOR_MEMBERS: [&str; 4] = ["gitRemote", "machineId", "project", "sourcePath"];

/// Whether a warning says something, and nothing that no version knows.
pub fn is_warning(value: &Value) -> bool {
    value.as_object().is_some_and(|warning| {
        warning.contains_key("message")
            && warning.iter().all(|(name, value)| match name.as_str() {
                "groupId" | "groupName" | "harness" | "message" | "operation" | "path" | "sql" => value.is_string(),
                "reason" => value.as_str().is_some_and(|reason| REASONS.contains(&reason)),
                "selectors" => value
                    .as_array()
                    .is_some_and(|selectors| selectors.iter().all(is_selector)),
                _ => false,
            })
    })
}

fn is_selector(value: &Value) -> bool {
    value.as_object().is_some_and(|selector| {
        !selector.is_empty()
            && selector.iter().all(|(name, value)| {
                SELECTOR_MEMBERS.contains(&name.as_str()) && value.as_str().is_some_and(|text| !text.is_empty())
            })
    })
}
