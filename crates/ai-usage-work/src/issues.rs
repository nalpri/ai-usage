//! What is wrong with a document that somebody wrote: where, and why, and never the value itself.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::is_out_of_range;
use ai_usage_domain::json_output::members_in_order;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{is_blank, is_longer};
use ai_usage_domain::vocabulary::Vocabulary;
use jiff::tz::TimeZone;
use serde::Serialize;
use serde_json::{Map, Value};

/// Where a document is read.
#[derive(Clone, Copy, Debug)]
pub struct Here<'a> {
    /// The machine of whatever is written without one, when it is known.
    pub machine: Option<&'a str>,
    /// The one of a moment that is written without an offset.
    pub zone: &'a TimeZone,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Issue {
    /// Inside the document, such as `scope.commit`. Empty for the document itself.
    pub path: String,
    pub reason: String,
}

/// Issues in the order in which they were found.
#[derive(Debug, Default)]
pub(crate) struct Issues(Vec<Issue>);

impl Issues {
    pub(crate) fn add(&mut self, path: impl Into<String>, reason: impl Into<String>) {
        self.0.push(Issue {
            path: path.into(),
            reason: reason.into(),
        });
    }

    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }

    pub(crate) fn into_vec(self) -> Vec<Issue> {
        self.0
    }
}

pub(crate) const LOST_NAME: &str = "holds U+FFFD or half of a character, so that two of its names may be read as one";

/// What is said of a document that is refused because one of its entries [has a lost name](has_lost_name).
pub(crate) fn lost_name(path: &str) -> Vec<Issue> {
    let mut issues = Issues::default();
    issues.add(path, LOST_NAME);
    issues.into_vec()
}

/// Whether a name in an entry has U+FFFD, which is also what half of a character reads as
/// ([`json_input`](ai_usage_domain::json_input)). The TypeScript application still tells two such names apart, and would
/// refuse the account that one of them names where the other is allowed. An entry like that cannot be left out alone,
/// since it may be what forbids an account.
///
/// Asked of an entry that is read, and of no other: one that is left out anyway names nothing. `shown` are its members
/// that are no names.
pub(crate) fn has_lost_name(entry: &Value, shown: &[&str]) -> bool {
    let is_lost = |(name, member): (&String, &Value)| !shown.contains(&name.as_str()) && has_lost_text(member);
    entry.as_object().is_some_and(|members| members.iter().any(is_lost))
}

pub(crate) fn has_lost_text(value: &Value) -> bool {
    let is_lost = |text: &str| text.contains(char::REPLACEMENT_CHARACTER);
    match value {
        Value::String(text) => is_lost(text),
        Value::Array(items) => items.iter().any(has_lost_text),
        Value::Object(members) => members
            .iter()
            .any(|(name, member)| is_lost(name) || has_lost_text(member)),
        Value::Null | Value::Bool(_) | Value::Number(_) => false,
    }
}

/// The members of an object.
pub(crate) fn record(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object().filter(|_| !is_out_of_range(value))
}

/// The members that nobody knows, as a reason names them.
pub(crate) fn unknown_members(members: &Map<String, Value>, known: &[&str]) -> Option<String> {
    let unknown: Vec<&str> = members_in_order(members)
        .into_iter()
        .map(|(name, _)| name.as_str())
        .filter(|name| !known.contains(name))
        .collect();
    (!unknown.is_empty()).then(|| unknown.join(", "))
}

/// Text that a person can be shown: not blank, without a control character, and of at most `maximum` UTF-16 units.
pub(crate) fn printable(value: &Value, maximum: usize) -> Option<&str> {
    value
        .as_str()
        .filter(|text| !is_longer(text, maximum) && !text.chars().all(is_blank) && !text.chars().any(char::is_control))
}

pub(crate) fn text_reason(maximum: usize) -> String {
    format!("must be a non-blank printable string of at most {maximum} characters")
}

/// All words of a list, as a reason names them: `'one', 'other'`.
pub(crate) fn words<T: Vocabulary>() -> String {
    let words: Vec<String> = T::ALL.iter().map(|word| format!("'{}'", word.text())).collect();
    words.join(", ")
}

/// A day with a time.
pub(crate) fn moment(value: &Value, zone: &TimeZone) -> Option<Instant> {
    const DAY_AND_MINUTE: &[u8] = b"0000-00-00T00:00";
    let text = value.as_str()?;
    let begins_with_both = text.len() >= DAY_AND_MINUTE.len()
        && text.bytes().zip(DAY_AND_MINUTE).all(|(byte, asked)| {
            if *asked == b'0' {
                byte.is_ascii_digit()
            } else {
                byte == *asked
            }
        });
    let at = begins_with_both.then(|| instant_ms_in(text, zone))??;
    Instant::from_ms(at)
}
