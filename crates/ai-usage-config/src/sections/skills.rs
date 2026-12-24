//! Where Skills are kept, and the places they are linked into.
//!
//! The settings stay a JSON object, whose members are checked here and are the only ones left in it. What they mean
//! belongs to the Skills workflows.

use serde_json::{Map, Value};

use crate::field::{object_of, shown};
use crate::vocabulary::{is_blank, is_kebab_case};

const TARGET_KINDS: [&str; 3] = ["standard-interop", "native", "custom"];
const TARGET_SCOPES: [&str; 2] = ["system", "project"];
/// The members whose entries the home and the installation add up, where any other member is one or the other's.
const ADDED_UP: [&str; 2] = ["targets", "connectors"];

/// The first setting that cannot be used, in the words the API answers with. They repeat the names of the settings, so
/// they go back to who sent them and not into a log.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("{message}")]
pub struct InvalidSkillSettings {
    message: String,
    place: String,
}

impl InvalidSkillSettings {
    /// Where the setting stands in the document whose member `name` holds the settings.
    pub(crate) fn place_below(&self, name: &str) -> String {
        joined(name, &self.place)
    }
}

/// What is wrong, and where. Both ways to tell it grow on the way out.
struct Refusal {
    /// With the names as they are.
    path: String,
    /// With the names that a log may repeat.
    place: String,
    reason: Reason,
}

enum Reason {
    /// The end of a sentence, whose subject is the place.
    Must(&'static str),
    Sentence(&'static str),
}

type Checked = Result<Value, Refusal>;
type Check = fn(&Value) -> Checked;

const TARGET_ID: &str = "target id must be lowercase kebab-case";

/// The settings with the members this version knows, in the order they are written.
pub fn parse(value: &Value) -> Result<Map<String, Value>, InvalidSkillSettings> {
    object(value)
        .and_then(|settings| {
            known_members(
                settings,
                &[
                    ("sourceRepoPath", non_blank_text),
                    ("projectsRootPath", non_blank_text),
                    ("projectPaths", non_blank_texts),
                    ("targets", |value| by_target_id(value, target)),
                    ("connectors", |value| by_target_id(value, connector)),
                    ("tokenThresholds", token_thresholds),
                    ("ignoredTargetFindings", texts),
                ],
            )
        })
        .map_err(|Refusal { path, place, reason }| InvalidSkillSettings {
            message: match reason {
                Reason::Sentence(sentence) => sentence.to_owned(),
                Reason::Must(predicate) if path.is_empty() => format!("skills config must {predicate}"),
                Reason::Must(predicate) => format!("{path} must {predicate}"),
            },
            place,
        })
}

/// What the home and the installation say together. The installation has the last word.
pub(crate) fn merge(home: Map<String, Value>, installation: Map<String, Value>) -> Map<String, Value> {
    let mut merged = home;
    for (name, value) in installation {
        match (merged.get_mut(&name), value) {
            (Some(Value::Object(entries)), Value::Object(added)) if ADDED_UP.contains(&name.as_str()) => {
                entries.extend(added);
            }
            (_, value) => {
                merged.insert(name, value);
            }
        }
    }
    merged
}

fn here(reason: Reason) -> Refusal {
    Refusal {
        path: String::new(),
        place: String::new(),
        reason,
    }
}

fn must(predicate: &'static str) -> Refusal {
    here(Reason::Must(predicate))
}

/// The place `rest` of what is called `name`.
fn joined(name: &str, rest: &str) -> String {
    match rest {
        "" => name.to_owned(),
        rest if rest.starts_with('[') => format!("{name}{rest}"),
        rest => format!("{name}.{rest}"),
    }
}

fn below(name: &str, refusal: Refusal) -> Refusal {
    below_shown(name, name, refusal)
}

fn below_shown(name: &str, shown: &str, Refusal { path, place, reason }: Refusal) -> Refusal {
    Refusal {
        path: if path.is_empty() {
            name.to_owned()
        } else {
            format!("{name}.{path}")
        },
        place: joined(shown, &place),
        reason,
    }
}

fn object(value: &Value) -> Result<&Map<String, Value>, Refusal> {
    object_of(value).ok_or_else(|| must("be an object"))
}

fn known_members(members: &Map<String, Value>, checks: &[(&str, Check)]) -> Result<Map<String, Value>, Refusal> {
    let mut known = Map::new();
    for (name, check) in checks {
        if let Some(value) = members.get(*name) {
            let checked = check(value).map_err(|refusal| below(name, refusal))?;
            known.insert((*name).to_owned(), checked);
        }
    }
    Ok(known)
}

/// An object with all these members. One that is missing is refused as one of another type is.
fn whole_object(value: &Value, checks: &[(&str, Check)]) -> Result<Map<String, Value>, Refusal> {
    let members = object(value)?;
    let mut whole = Map::new();
    for (name, check) in checks {
        let member = members.get(*name).unwrap_or(&Value::Null);
        let checked = check(member).map_err(|refusal| below(name, refusal))?;
        whole.insert((*name).to_owned(), checked);
    }
    Ok(whole)
}

fn by_target_id(value: &Value, check: Check) -> Checked {
    let mut checked = Map::new();
    for (position, (id, entry)) in object(value)?.iter().enumerate() {
        let refused = |refusal| below_shown(id, &shown("", id, position), refusal);
        if !is_kebab_case(id) {
            return Err(refused(here(Reason::Sentence(TARGET_ID))));
        }
        checked.insert(id.clone(), check(entry).map_err(refused)?);
    }
    Ok(Value::Object(checked))
}

fn target(value: &Value) -> Checked {
    let mut target = whole_object(
        value,
        &[
            ("kind", |value| {
                one_of(value, &TARGET_KINDS, "be a supported target kind")
            }),
            ("scope", |value| {
                one_of(value, &TARGET_SCOPES, "be a supported target scope")
            }),
            ("enabled", flag),
            ("path", non_blank_text),
        ],
    )?;
    let written = ["enabled", "kind", "path", "scope"]
        .into_iter()
        .filter_map(|name| target.remove(name).map(|value| (name.to_owned(), value)));
    Ok(Value::Object(written.collect()))
}

fn connector(value: &Value) -> Checked {
    let connector = whole_object(value, &[("consumesTargets", texts), ("enabled", flag)])?;
    let consumed = connector.get("consumesTargets").and_then(Value::as_array);
    if consumed
        .into_iter()
        .flatten()
        .any(|id| !id.as_str().is_some_and(is_kebab_case))
    {
        return Err(below("consumesTargets", here(Reason::Sentence(TARGET_ID))));
    }
    Ok(Value::Object(connector))
}

fn token_thresholds(value: &Value) -> Checked {
    let threshold: Check =
        |value| whole_object(value, &[("high", positive_number), ("warn", positive_number)]).map(Value::Object);
    whole_object(
        value,
        &[
            ("referenceFile", threshold),
            ("skillMd", threshold),
            ("totalSkill", threshold),
        ],
    )
    .map(Value::Object)
}

fn accepted(value: &Value, is_accepted: bool, predicate: &'static str) -> Checked {
    if is_accepted {
        Ok(value.clone())
    } else {
        Err(must(predicate))
    }
}

fn one_of(value: &Value, choices: &[&str], predicate: &'static str) -> Checked {
    let is_one = value.as_str().is_some_and(|text| choices.contains(&text));
    accepted(value, is_one, predicate)
}

fn flag(value: &Value) -> Checked {
    accepted(value, value.is_boolean(), "be a boolean")
}

fn positive_number(value: &Value) -> Checked {
    let is_positive = value.as_f64().is_some_and(|number| number > 0.0);
    accepted(value, is_positive, "be a positive number")
}

fn non_blank_text(value: &Value) -> Checked {
    let is_text = value.as_str().is_some_and(|text| !is_blank(text));
    accepted(value, is_text, "be a non-empty string")
}

fn texts(value: &Value) -> Checked {
    let is_list = value
        .as_array()
        .is_some_and(|entries| entries.iter().all(Value::is_string));
    accepted(value, is_list, "be an array of strings")
}

fn non_blank_texts(value: &Value) -> Checked {
    let entries = texts(value)?;
    let has_blank = entries
        .as_array()
        .into_iter()
        .flatten()
        .any(|entry| entry.as_str().is_some_and(is_blank));
    accepted(value, !has_blank, "contain only non-empty strings")
}
