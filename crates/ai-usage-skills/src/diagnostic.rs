//! What a person should know of a Skill, a target or a project, beside what was found.

use std::borrow::Cow;

use serde::Serialize;
use serde_json::Number;

use crate::name::SkillName;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Info,
    Warning,
    Error,
}

/// How many tokens there are, and from how many on that is said.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TokenMeasurement {
    pub observed: u64,
    pub threshold: Number,
    pub unit: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub code: &'static str,
    pub message: Cow<'static, str>,
    pub severity: Severity,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_name: Option<SkillName>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_measurement: Option<TokenMeasurement>,
}

impl Diagnostic {
    fn new(severity: Severity, code: &'static str, message: impl Into<Cow<'static, str>>) -> Self {
        Self {
            code,
            message: message.into(),
            severity,
            path: None,
            skill_name: None,
            target_id: None,
            token_measurement: None,
        }
    }

    pub(crate) fn info(code: &'static str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(Severity::Info, code, message)
    }

    pub(crate) fn warning(code: &'static str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(Severity::Warning, code, message)
    }

    pub(crate) fn error(code: &'static str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(Severity::Error, code, message)
    }

    pub(crate) fn at(self, path: &str) -> Self {
        Self {
            path: Some(path.to_owned()),
            ..self
        }
    }

    pub(crate) fn of_skill(self, name: &SkillName) -> Self {
        Self {
            skill_name: Some(name.clone()),
            ..self
        }
    }

    pub(crate) fn of_target(self, id: &str) -> Self {
        Self {
            target_id: Some(id.to_owned()),
            ..self
        }
    }

    pub(crate) fn measured(self, measurement: TokenMeasurement) -> Self {
        Self {
            token_measurement: Some(measurement),
            ..self
        }
    }
}
