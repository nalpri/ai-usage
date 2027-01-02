//! A proposed judgment. Only the edge knows who is making it.

use ai_usage_domain::json_output::members_in_order;
use ai_usage_domain::review::{AcceptanceVerdict, EvaluationAuthor, EvaluationKind, VerificationVerdict};
use ai_usage_domain::text::{CutText, single_spaced};
use ai_usage_domain::vocabulary::Vocabulary;
use serde::Serialize;
use serde_json::Value;

use super::request::TextList;
use super::result::lines;
use crate::issues::{Issues, record};

const CHECKS: TextList = TextList {
    characters: 300,
    entries: 12,
};
const MAX_NOTE: usize = 2000;
const MAX_LABEL: usize = 256;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvaluationInput {
    pub author: EvaluationAuthor,
    /// Use CutText::json for the exact slice. Serialization uses the text SQLite would store.
    #[serde(serialize_with = "stored_label")]
    pub author_label: Option<CutText>,
    pub checks: Vec<String>,
    pub kind: EvaluationKind,
    pub note: Option<String>,
    pub verdict: &'static str,
}

fn stored_label<S: serde::Serializer>(label: &Option<CutText>, serializer: S) -> Result<S::Ok, S::Error> {
    label.as_ref().map(ToString::to_string).serialize(serializer)
}

impl EvaluationInput {
    /// All the issues, in the order the caller sees them. Never echo a value.
    pub fn read(value: &Value, author: EvaluationAuthor, label: Option<&str>) -> Result<Self, Vec<String>> {
        let Some(fields) = record(value) else {
            return Err(vec!["evaluation must be an object with kind and verdict".to_owned()]);
        };
        let mut issues = Vec::new();
        for (key, _) in members_in_order(fields) {
            match key.as_str() {
                "author" | "authorLabel" => {
                    issues.push(format!("{key} is set by the recording edge, not by the payload"));
                }
                "checks" | "kind" | "note" | "verdict" => (),
                _ => issues.push(format!("unknown field: {key}")),
            }
        }
        let kind = value["kind"].as_str().and_then(EvaluationKind::parse);
        let verdict = match kind {
            Some(EvaluationKind::Verification) => verdict::<VerificationVerdict>(value, &mut issues),
            Some(EvaluationKind::Acceptance) => verdict::<AcceptanceVerdict>(value, &mut issues),
            None => {
                issues.push("kind must be one of verification, acceptance".to_owned());
                None
            }
        };
        let note = lines(&value["note"], MAX_NOTE);
        if !value["note"].is_null() && note.is_none() {
            issues.push(format!("note must be text of at most {MAX_NOTE} characters"));
        }
        let checks = match fields.get("checks") {
            None => Vec::new(),
            Some(list) => CHECKS
                .read(Some(list), "checks", &mut Issues::default())
                .unwrap_or_else(|| {
                    issues.push(format!(
                        "checks must be at most {} lines of at most {} characters",
                        CHECKS.entries, CHECKS.characters
                    ));
                    Vec::new()
                }),
        };
        match (kind, verdict) {
            (Some(kind), Some(verdict)) if issues.is_empty() => Ok(Self {
                author,
                author_label: label
                    .map(single_spaced)
                    .filter(|s| !s.is_empty())
                    .map(|s| CutText::new(&s, MAX_LABEL)),
                checks,
                kind,
                note,
                verdict,
            }),
            _ => Err(issues),
        }
    }
}

fn verdict<T: Vocabulary>(value: &Value, issues: &mut Vec<String>) -> Option<&'static str> {
    let verdict = value["verdict"].as_str().and_then(T::from_text);
    if verdict.is_none() {
        let words = T::ALL.iter().map(|word| word.text()).collect::<Vec<_>>().join(", ");
        let kind = value["kind"].as_str().unwrap_or_default();
        issues.push(format!("verdict must be one of {words} for a {kind}"));
    }
    verdict.map(T::text)
}
