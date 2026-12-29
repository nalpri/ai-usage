//! What a reviewer has to end with, and how its last message is read.
//!
//! A review counts only when the message is one object of the contract, as a whole or in its last fenced block. Nothing
//! else is guessed at: a reviewer that ends otherwise leaves an excerpt, and the reason why it is one.

use std::sync::LazyLock;

use ai_usage_domain::delegation::Severity;
use ai_usage_domain::json_input;
use ai_usage_domain::text::{is_blank, is_longer, trimmed};
use ai_usage_domain::vocabulary::Vocabulary;
use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::issues::{printable, record, unknown_members};

/// So many entries, of so many UTF-16 units each.
#[derive(Clone, Copy)]
struct Lines {
    entries: usize,
    units: usize,
}

const CHECKS: Lines = Lines {
    entries: 20,
    units: 300,
};
const LIMITS: Lines = Lines {
    entries: 20,
    units: 300,
};
const NOT_REVIEWED: Lines = Lines {
    entries: 50,
    units: 512,
};
const MAX_REVIEWED: usize = 2_000;
const MAX_SUMMARY: usize = 4_000;
pub(super) const MAX_FINDINGS: usize = 50;
pub(super) const MAX_TITLE: usize = 200;
pub(super) const MAX_DETAIL: usize = 2_000;
pub(super) const MAX_EVIDENCE: usize = 8;
const MAX_PATH: usize = 512;
/// What is kept of a message that is no review.
const MAX_EXCERPT: usize = 4_000;
const LARGEST_LINE: f64 = 9_007_199_254_740_991.0;

/// A review that keeps to the contract.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Review {
    pub checks: Vec<String>,
    pub coverage: Coverage,
    pub findings: Vec<Finding>,
    pub limits: Vec<String>,
    pub summary: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub not_reviewed: Vec<String>,
    pub reviewed: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Finding {
    pub detail: String,
    pub evidence: Vec<Evidence>,
    pub severity: Severity,
    pub title: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Evidence {
    pub line: Option<u64>,
    pub path: String,
}

/// What the last message of a reviewer is.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Output {
    Review(Review),
    /// The start of the message, unless it says nothing, and which rule it breaks.
    Unstructured {
        excerpt: Option<String>,
        reason: &'static str,
    },
}

impl Output {
    pub fn read(message: Option<&str>) -> Self {
        let message = message.map_or("", trimmed);
        if message.is_empty() {
            return Self::Unstructured {
                excerpt: None,
                reason: "the worker produced no final message",
            };
        }
        let unstructured = |reason| Self::Unstructured {
            excerpt: excerpt(message),
            reason,
        };
        let whole = message.starts_with('{').then(|| object(message)).flatten();
        let Some(found) = whole.or_else(|| object(trimmed(last_fenced_block(message)?))) else {
            return unstructured("the final message is not a JSON object");
        };
        match Review::read(&found) {
            Some(review) => Self::Review(review),
            None => unstructured("the JSON object does not satisfy the review output contract"),
        }
    }
}

impl Review {
    /// Nothing for whatever breaks a rule of the contract, or says more than it asks for.
    pub fn read(value: &Value) -> Option<Self> {
        let members = members(value, &["checks", "coverage", "findings", "limits", "summary"])?;
        let coverage = self::members(&members["coverage"], &["notReviewed", "reviewed"])?;
        Some(Self {
            checks: CHECKS.read(&members["checks"])?,
            coverage: Coverage {
                not_reviewed: NOT_REVIEWED.read(&coverage["notReviewed"])?,
                reviewed: lines(&coverage["reviewed"], MAX_REVIEWED)?,
            },
            findings: list(&members["findings"], MAX_FINDINGS, Finding::read)?,
            limits: LIMITS.read(&members["limits"])?,
            summary: lines(&members["summary"], MAX_SUMMARY).filter(|summary| !is_empty(summary))?,
        })
    }
}

impl Finding {
    fn read(value: &Value) -> Option<Self> {
        let members = members(value, &["detail", "evidence", "severity", "title"])?;
        Some(Self {
            detail: lines(&members["detail"], MAX_DETAIL)?,
            evidence: list(&members["evidence"], MAX_EVIDENCE, Evidence::read)?,
            severity: Severity::parse(members["severity"].as_str()?)?,
            title: line(&members["title"], MAX_TITLE)?,
        })
    }
}

impl Evidence {
    fn read(value: &Value) -> Option<Self> {
        let members = members(value, &["line", "path"])?;
        let line = &members["line"];
        let line = if line.is_null() { None } else { Some(whole_line(line)?) };
        Some(Self {
            line,
            path: self::line(&members["path"], MAX_PATH)?,
        })
    }
}

impl Lines {
    fn read(self, value: &Value) -> Option<Vec<String>> {
        list(value, self.entries, |entry| line(entry, self.units))
    }

    fn schema(self) -> Value {
        json!({ "items": { "maxLength": self.units, "type": "string" }, "maxItems": self.entries, "type": "array" })
    }
}

/// The members of an object that has all of these and no other one.
pub(super) fn members<'a>(value: &'a Value, names: &[&str]) -> Option<&'a Map<String, Value>> {
    let members = record(value)?;
    let has_these = names.iter().all(|name| members.contains_key(*name));
    (has_these && unknown_members(members, names).is_none()).then_some(members)
}

fn list<T>(value: &Value, entries: usize, read: impl Fn(&Value) -> Option<T>) -> Option<Vec<T>> {
    let list = value.as_array().filter(|list| list.len() <= entries)?;
    list.iter().map(read).collect()
}

fn line(value: &Value, units: usize) -> Option<String> {
    printable(value, units).map(str::to_owned)
}

/// Text that may be empty, and may have tabs and ends of lines.
pub(super) fn lines(value: &Value, units: usize) -> Option<String> {
    let text = value.as_str()?;
    (!is_longer(text, units) && text.chars().all(is_shown)).then(|| text.to_owned())
}

/// Whether a page shows the character, or breaks a line at it.
fn is_shown(character: char) -> bool {
    matches!(character, '\t' | '\n' | '\r') || !character.is_control()
}

fn is_empty(text: &str) -> bool {
    text.chars().all(is_blank)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a whole number from 1 to 2^53 - 1"
)]
fn whole_line(value: &Value) -> Option<u64> {
    let number = value.as_f64()?;
    let is_a_line = number.fract() == 0.0 && (1.0..=LARGEST_LINE).contains(&number);
    is_a_line.then_some(number as u64)
}

fn object(text: &str) -> Option<Value> {
    let value: Value = json_input::from_str(text).ok()?;
    record(&value)?;
    Some(value)
}

fn last_fenced_block(message: &str) -> Option<&str> {
    static BLOCK: LazyLock<Option<Regex>> =
        LazyLock::new(|| Regex::new(r"(?i)```json[ \t]*\r?\n((?s:.*?))\r?\n[ \t]*```").ok());
    let block = BLOCK.as_ref()?.captures_iter(message).last()?;
    block.get(1).map(|content| content.as_str())
}

/// The start of a message without the characters that no page shows, and without half a character at its end.
pub fn excerpt(message: &str) -> Option<String> {
    let shown: String = message.chars().filter(|character| is_shown(*character)).collect();
    if is_empty(&shown) {
        return None;
    }
    let mut units = 0;
    let start = shown.chars().take_while(|character| {
        units += character.len_utf16();
        units <= MAX_EXCERPT
    });
    Some(start.collect())
}

/// The contract as a JSON Schema for the client that takes one. It only helps a reviewer; [`Output::read`] decides.
pub fn output_schema() -> Value {
    let text = |units: usize| json!({ "maxLength": units, "type": "string" });
    let title = |units: usize| json!({ "maxLength": units, "minLength": 1, "type": "string" });
    let closed = |properties: Value, required: &[&str]| json!({ "additionalProperties": false, "properties": properties, "required": required, "type": "object" });
    let evidence = closed(
        json!({ "line": { "minimum": 1, "type": ["integer", "null"] }, "path": title(MAX_PATH) }),
        &["path", "line"],
    );
    let finding = closed(
        json!({
            "detail": text(MAX_DETAIL),
            "evidence": { "items": evidence, "maxItems": MAX_EVIDENCE, "type": "array" },
            "severity": { "enum": Severity::ALL, "type": "string" },
            "title": title(MAX_TITLE),
        }),
        &["severity", "title", "detail", "evidence"],
    );
    let coverage = closed(
        json!({ "notReviewed": NOT_REVIEWED.schema(), "reviewed": text(MAX_REVIEWED) }),
        &["reviewed", "notReviewed"],
    );
    closed(
        json!({
            "checks": CHECKS.schema(),
            "coverage": coverage,
            "findings": { "items": finding, "maxItems": MAX_FINDINGS, "type": "array" },
            "limits": LIMITS.schema(),
            "summary": title(MAX_SUMMARY),
        }),
        &["summary", "findings", "coverage", "checks", "limits"],
    )
}
