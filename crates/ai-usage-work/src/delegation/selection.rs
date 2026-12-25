//! What a caller answers to a qualification.

use ai_usage_domain::delegation::AbstentionReason;
use ai_usage_domain::json_output::{canonical, sha256_hex};
use serde::Serialize;
use serde_json::{Map, Value};

use super::issues::{Issue, Issues, printable, record, text_reason, unknown_members, words};
use super::request::{TextList, is_uuid};

const MAX_NOTE: usize = 500;
const MAX_ROUTE_ID: usize = 512;
const MAX_SELECTOR_VERSION: usize = 128;
const RATIONALE: TextList = TextList {
    characters: 300,
    entries: 4,
};

/// One of the routes that were offered, or none.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Selection {
    Choice(Choice),
    Abstention(Abstention),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    #[serde(skip_serializing_if = "Option::is_none")]
    confidence: Option<f64>,
    kind: &'static str,
    pub qualification_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    rationale: Option<Vec<String>>,
    /// Whether the qualification offers it is looked at where that is known.
    pub route_id: String,
    pub selector_version: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Abstention {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    pub qualification_id: String,
    pub reason: AbstentionReason,
    pub selector_version: String,
}

impl Selection {
    pub fn read(value: &Value) -> Result<Self, Vec<Issue>> {
        let mut issues = Issues::default();
        let selection = match record(value) {
            None => {
                issues.add("", "must be an object");
                None
            }
            Some(members) => match members.get("kind").and_then(Value::as_str) {
                Some("choice") => read_choice(members, &mut issues).map(Self::Choice),
                Some("abstain") => read_abstention(members, &mut issues).map(Self::Abstention),
                _ => {
                    issues.add("kind", "must be 'choice' or 'abstain'");
                    None
                }
            },
        };
        let issues = issues.into_vec();
        selection.filter(|_| issues.is_empty()).ok_or(issues)
    }

    pub fn qualification_id(&self) -> &str {
        match self {
            Self::Choice(choice) => &choice.qualification_id,
            Self::Abstention(abstention) => &abstention.qualification_id,
        }
    }

    /// Of what starts a review: why it was chosen is no part of it.
    pub fn digest(&self) -> String {
        let mut chosen = Map::new();
        let mut add = |name: &str, text: &str| chosen.insert(name.to_owned(), Value::from(text));
        match self {
            Self::Choice(choice) => {
                add("kind", choice.kind);
                add("qualificationId", &choice.qualification_id);
                add("routeId", &choice.route_id);
            }
            Self::Abstention(abstention) => {
                add("kind", abstention.kind);
                add("qualificationId", &abstention.qualification_id);
            }
        }
        sha256_hex(&canonical(&Value::Object(chosen)))
    }
}

fn read_choice(members: &Map<String, Value>, issues: &mut Issues) -> Option<Choice> {
    const KNOWN: [&str; 6] = [
        "confidence",
        "kind",
        "qualificationId",
        "rationale",
        "routeId",
        "selectorVersion",
    ];
    if let Some(unknown) = unknown_members(members, &KNOWN) {
        issues.add("", format!("unknown field(s) for a choice: {unknown}"));
        return None;
    }
    let (qualification_id, selector_version) = read_origin(members, issues);
    let route_id = members.get("routeId").and_then(|route| printable(route, MAX_ROUTE_ID));
    if route_id.is_none() {
        issues.add("routeId", "must be a route id offered by the qualification");
    }
    let confidence = members.get("confidence").map(|confidence| {
        confidence
            .as_f64()
            .filter(|confidence| (0.0..=1.0).contains(confidence))
    });
    if confidence == Some(None) {
        issues.add("confidence", "must be a finite number between 0 and 1");
    }
    let rationale = members
        .get("rationale")
        .map(|rationale| RATIONALE.read(Some(rationale), "rationale", issues));
    Some(Choice {
        confidence: confidence.flatten(),
        kind: "choice",
        qualification_id: qualification_id?,
        rationale: rationale.flatten(),
        route_id: route_id?.to_owned(),
        selector_version: selector_version?,
    })
}

fn read_abstention(members: &Map<String, Value>, issues: &mut Issues) -> Option<Abstention> {
    if let Some(unknown) = unknown_members(
        members,
        &["kind", "note", "qualificationId", "reason", "selectorVersion"],
    ) {
        issues.add("", format!("unknown field(s) for an abstention: {unknown}"));
        return None;
    }
    let (qualification_id, selector_version) = read_origin(members, issues);
    let reason = members
        .get("reason")
        .and_then(Value::as_str)
        .and_then(AbstentionReason::parse);
    if reason.is_none() {
        issues.add("reason", format!("must be one of {}", words::<AbstentionReason>()));
    }
    let note = members.get("note").map(|note| printable(note, MAX_NOTE));
    if note == Some(None) {
        issues.add("note", text_reason(MAX_NOTE));
    }
    Some(Abstention {
        kind: "abstain",
        note: note.flatten().map(str::to_owned),
        qualification_id: qualification_id?,
        reason: reason?,
        selector_version: selector_version?,
    })
}

/// The qualification that is answered, and what answered it.
fn read_origin(members: &Map<String, Value>, issues: &mut Issues) -> (Option<String>, Option<String>) {
    let qualification = members
        .get("qualificationId")
        .and_then(Value::as_str)
        .filter(|id| is_uuid(id));
    if qualification.is_none() {
        issues.add("qualificationId", "must be the lowercase UUID of a qualification");
    }
    let selector = members
        .get("selectorVersion")
        .and_then(|version| printable(version, MAX_SELECTOR_VERSION));
    if selector.is_none() {
        issues.add("selectorVersion", text_reason(MAX_SELECTOR_VERSION));
    }
    (qualification.map(str::to_owned), selector.map(str::to_owned))
}
