//! The five delegation commands. The engine decides whether a route can be chosen.
use crate::arguments::{ArgumentError, number, value_of};
use crate::report::arguments::count_of;
use ai_usage_domain::delegation::AbstentionReason;
use ai_usage_domain::review::QualificationPurpose;
use ai_usage_domain::vocabulary::Vocabulary;
use serde_json::{Map, Value, json};

const OPERATOR: &str = "operator/ai-usage-cli";

#[derive(Debug, PartialEq)]
pub(crate) struct DelegationArguments {
    pub(super) json: bool,
    pub(super) action: Action,
}
#[derive(Debug, PartialEq)]
pub(super) enum Action {
    List {
        limit: usize,
        live: bool,
    },
    Status(String),
    Cancel(String),
    Qualify {
        source: String,
        purpose: QualificationPurpose,
    },
    Start {
        source: String,
        key: String,
        selection: Map<String, Value>,
    },
}

fn uuid(text: &str) -> bool {
    uuid::Uuid::try_parse(text).is_ok_and(|id| id.to_string() == text)
}

impl DelegationArguments {
    pub(crate) fn parse(options: &[String]) -> Result<Self, ArgumentError> {
        let mut rest = options.iter().map(String::as_str);
        let name = rest.next().unwrap_or_default();
        let mut json = false;
        let unknown = |option: &str| ArgumentError(format!("Unknown option for delegation {name}: {option}"));
        let action = match name {
            "cancel" | "status" => {
                let id = rest
                    .next()
                    .filter(|s| !s.starts_with("--"))
                    .ok_or_else(|| ArgumentError(format!("delegation {name} expects a job id")))?;
                if !uuid(id) {
                    return Err(ArgumentError(format!(
                        "delegation {name} expects the lowercase UUID of a job"
                    )));
                }
                for option in rest {
                    if option != "--json" {
                        return Err(unknown(option));
                    }
                    json = true;
                }
                if name == "cancel" {
                    Action::Cancel(id.into())
                } else {
                    Action::Status(id.into())
                }
            }
            "list" => {
                let (mut live, mut limit) = (false, 20);
                while let Some(option) = rest.next() {
                    match option {
                        "--live" => live = true,
                        "--json" => json = true,
                        "--limit" => {
                            let value = rest.next();
                            count_of(option, value)?;
                            limit = value
                                .and_then(|n| n.parse().ok())
                                .filter(|n| *n <= 50)
                                .ok_or_else(|| ArgumentError("--limit expects an integer from 1 to 50".into()))?;
                        }
                        _ => return Err(unknown(option)),
                    }
                }
                Action::List { limit, live }
            }
            "qualify" => {
                let mut source = None;
                let mut purpose = QualificationPurpose::Delegation;
                while let Some(option) = rest.next() {
                    match option {
                        "--request" => source = Some(value_of(option, rest.next())?.to_owned()),
                        "--simulation" => purpose = QualificationPurpose::Simulation,
                        "--json" => json = true,
                        _ => return Err(unknown(option)),
                    }
                }
                Action::Qualify {
                    source: source
                        .ok_or_else(|| ArgumentError("delegation qualify expects --request <file|->".into()))?,
                    purpose,
                }
            }
            "start" => start(rest, &mut json)?,
            _ => {
                return Err(ArgumentError(
                    format!("Unknown delegation subcommand: {name}").trim_end().into(),
                ));
            }
        };
        Ok(Self { action, json })
    }
}

fn start<'a>(mut rest: impl Iterator<Item = &'a str>, json: &mut bool) -> Result<Action, ArgumentError> {
    let (mut source, mut qualification, mut key) = (None, None, None);
    let (mut route, mut selector, mut confidence, mut abstain) = (None, None, None, None);
    while let Some(option) = rest.next() {
        let mut value = || value_of(option, rest.next());
        match option {
            "--request" => source = Some(value()?),
            "--qualification" => {
                let id = value()?;
                if !uuid(id) {
                    return Err(ArgumentError(
                        "--qualification expects the lowercase UUID of a qualification".into(),
                    ));
                }
                qualification = Some(id);
            }
            "--key" => {
                let value = value()?;
                if !(8..=128).contains(&value.len())
                    || !value.bytes().all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
                {
                    return Err(ArgumentError(
                        "--key expects 8 to 128 characters of letters, digits, dots, underscores, colons or dashes"
                            .into(),
                    ));
                }
                key = Some(value);
            }
            "--route" => route = Some(value()?),
            "--selector-version" => selector = Some(value()?),
            "--confidence" => {
                confidence = Some(
                    number(value()?)
                        .filter(|n| (0.0..=1.0).contains(n))
                        .ok_or_else(|| ArgumentError("--confidence expects a number from 0 to 1".into()))?,
                );
            }
            "--abstain" => {
                abstain = Some(AbstentionReason::parse(value()?).ok_or_else(|| {
                    let reasons = AbstentionReason::ALL
                        .iter()
                        .map(|reason| reason.as_str())
                        .collect::<Vec<_>>()
                        .join(", ");
                    ArgumentError(format!("--abstain expects one of: {reasons}"))
                })?);
            }
            "--json" => *json = true,
            _ => return Err(ArgumentError(format!("Unknown option for delegation start: {option}"))),
        }
    }
    let (Some(source), Some(id), Some(key)) = (source, qualification, key) else {
        return Err(ArgumentError(
            "delegation start expects --request <file|->, --qualification <id> and --key <idempotency-key>".into(),
        ));
    };
    let mut selection = Map::new();
    match (route, abstain) {
        (Some(route), None) => {
            if let Some(value) = confidence {
                selection.insert("confidence".into(), json!(value));
            }
            selection.insert("kind".into(), json!("choice"));
            selection.insert("routeId".into(), json!(route));
        }
        (None, Some(reason)) => {
            if selector.is_some() || confidence.is_some() {
                return Err(ArgumentError(
                    "--selector-version and --confidence describe a route choice; they cannot accompany --abstain"
                        .into(),
                ));
            }
            selection.insert("kind".into(), json!("abstain"));
            selection.insert("reason".into(), json!(reason));
        }
        _ => {
            return Err(ArgumentError(
                "delegation start expects exactly one of --route <id> or --abstain <reason>".into(),
            ));
        }
    }
    selection.insert("qualificationId".into(), json!(id));
    selection.insert("selectorVersion".into(), json!(selector.unwrap_or(OPERATOR)));
    Ok(Action::Start {
        source: source.into(),
        key: key.into(),
        selection,
    })
}
