//! What is wrong with a document that somebody wrote: where, and why, and never the value itself.

use ai_usage_domain::json_input::is_out_of_range;
use ai_usage_domain::json_output::members_in_order;
use ai_usage_domain::text::{is_blank, is_longer};
use ai_usage_domain::vocabulary::Vocabulary;
use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Issue {
    /// Inside the document, such as `scope.commit`. Empty for the document itself.
    pub path: String,
    pub reason: String,
}

/// Issues in the order in which they were found.
#[derive(Debug, Default)]
pub(super) struct Issues(Vec<Issue>);

impl Issues {
    pub(super) fn add(&mut self, path: impl Into<String>, reason: impl Into<String>) {
        self.0.push(Issue {
            path: path.into(),
            reason: reason.into(),
        });
    }

    pub(super) fn len(&self) -> usize {
        self.0.len()
    }

    pub(super) fn into_vec(self) -> Vec<Issue> {
        self.0
    }
}

/// The members of an object.
pub(super) fn record(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object().filter(|_| !is_out_of_range(value))
}

/// The members that nobody knows, as a reason names them.
pub(super) fn unknown_members(members: &Map<String, Value>, known: &[&str]) -> Option<String> {
    let unknown: Vec<&str> = members_in_order(members)
        .into_iter()
        .map(|(name, _)| name.as_str())
        .filter(|name| !known.contains(name))
        .collect();
    (!unknown.is_empty()).then(|| unknown.join(", "))
}

/// Text that a person can be shown: not blank, without a control character, and of at most `maximum` UTF-16 units.
pub(super) fn printable(value: &Value, maximum: usize) -> Option<&str> {
    value
        .as_str()
        .filter(|text| !is_longer(text, maximum) && !text.chars().all(is_blank) && !text.chars().any(char::is_control))
}

pub(super) fn text_reason(maximum: usize) -> String {
    format!("must be a non-blank printable string of at most {maximum} characters")
}

/// All words of a list, as a reason names them: `'one', 'other'`.
pub(super) fn words<T: Vocabulary>() -> String {
    let words: Vec<String> = T::ALL.iter().map(|word| format!("'{}'", word.text())).collect();
    words.join(", ")
}
