//! What the `SKILL.md` of a Skill says: the fields before its text, and what is wrong with them.
//!
//! The fields are read as the TypeScript application reads them, which knows a small part of YAML: a line with a colon, and
//! a list in the lines after one without a value. A file whose lines end with a carriage return has no fields.

use serde::Serialize;

use ai_usage_domain::text::{is_blank, trimmed};

use crate::diagnostic::{Diagnostic, Severity};
use crate::name::SkillName;

/// The most that a `SKILL.md` may hold, in bytes.
pub const MOST_BYTES: usize = 262_144;

/// What the programs that use Skills know beside the name and the description: the reference of Claude Code for the
/// fields of a `SKILL.md`, the specification of agentskills.io, and what Cursor added.
const KNOWN_EXTENSIONS: [&str; 18] = [
    "agent",
    "allowed-tools",
    "argument-hint",
    "arguments",
    "background",
    "compatibility",
    "context",
    "disable-model-invocation",
    "disallowed-tools",
    "effort",
    "hooks",
    "license",
    "metadata",
    "model",
    "paths",
    "shell",
    "user-invocable",
    "when_to_use",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FieldKind {
    Standard,
    KnownExtension,
    UnknownExtension,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum FieldValue {
    Flag(bool),
    Text(String),
    List(Vec<String>),
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Field {
    pub key: String,
    pub kind: FieldKind,
    pub value: FieldValue,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Manifest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub fields: Vec<Field>,
    /// The text after the fields.
    pub markdown: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl Manifest {
    /// Whether only a person may ask for the Skill.
    pub(crate) fn is_manual(&self) -> bool {
        self.fields
            .iter()
            .any(|field| field.key == "disable-model-invocation" && field.value == FieldValue::Flag(true))
    }
}

/// Whether a Skill may be linked. One with warnings may.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Validation {
    Valid,
    Warning,
    Invalid,
}

impl Validation {
    /// How many tokens a Skill has never makes it invalid, however many there are.
    pub(crate) fn of(diagnostics: &[Diagnostic]) -> Self {
        let is_worst = |found: &Diagnostic| found.severity == Severity::Error && found.token_measurement.is_none();
        if diagnostics.iter().any(is_worst) {
            Self::Invalid
        } else if diagnostics.iter().any(|found| found.severity != Severity::Info) {
            Self::Warning
        } else {
            Self::Valid
        }
    }
}

/// Reads a `SKILL.md` that belongs to the Skill of this name.
pub fn parse(name: &SkillName, text: &str) -> (Manifest, Vec<Diagnostic>) {
    let (fields, markdown) = parts(text);
    let manifest = Manifest {
        description: text_of(&fields, "description"),
        name: text_of(&fields, "name"),
        markdown: markdown.to_owned(),
        fields,
    };
    let mut diagnostics = Vec::new();
    if manifest.description.is_none() {
        diagnostics.push(Diagnostic::warning(
            "MissingSkillDescription",
            "SKILL.md frontmatter should include description",
        ));
    }
    if manifest.name.as_ref().is_some_and(|said| said != name.as_str()) {
        diagnostics.push(Diagnostic::error(
            "SkillNameMismatch",
            "SKILL.md frontmatter name does not match directory name",
        ));
    }
    let unknown = manifest
        .fields
        .iter()
        .filter(|field| field.kind == FieldKind::UnknownExtension);
    diagnostics.extend(unknown.map(|field| {
        Diagnostic::warning(
            "UnknownFrontmatterField",
            format!("Unknown SKILL.md frontmatter field: {}", field.key),
        )
    }));
    (
        manifest,
        diagnostics.into_iter().map(|found| found.of_skill(name)).collect(),
    )
}

/// About how many tokens a model makes of a text.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "a file of some hundred kilobytes has no words that a double cannot count"
)]
pub(crate) fn approximate_tokens(text: &str) -> u64 {
    let words = text.split(is_blank).filter(|word| !word.is_empty()).count();
    (words as f64 * 1.35).ceil() as u64
}

/// The fields and the text after them.
fn parts(text: &str) -> (Vec<Field>, &str) {
    let split = text.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---"));
    let Some((fields, markdown)) = split else {
        return (Vec::new(), text);
    };
    let markdown = markdown.strip_prefix('\r').unwrap_or(markdown);
    (fields_of(fields), markdown.strip_prefix('\n').unwrap_or(markdown))
}

fn fields_of(text: &str) -> Vec<Field> {
    let mut lines = text.split('\n').peekable();
    let mut fields = Vec::new();
    while let Some(line) = lines.next() {
        if line.starts_with(' ') {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let (key, value) = (trimmed(key), trimmed(value));
        let value = if value.is_empty() {
            let mut entries = Vec::new();
            while let Some(entry) = lines.next_if(|line| trimmed(line).starts_with("- ")) {
                let entry = trimmed(entry).strip_prefix("- ").map(trimmed);
                entries.extend(entry.map(str::to_owned));
            }
            FieldValue::List(entries)
        } else {
            scalar(value)
        };
        fields.push(Field {
            key: key.to_owned(),
            kind: kind_of(key),
            value,
        });
    }
    fields
}

fn scalar(value: &str) -> FieldValue {
    let quoted = |mark: char| value.starts_with(mark) && value.ends_with(mark);
    match value {
        "true" => FieldValue::Flag(true),
        "false" => FieldValue::Flag(false),
        value if quoted('"') || quoted('\'') => {
            // One mark by itself is both ends, and there is nothing between them.
            FieldValue::Text(value.get(1..value.len() - 1).unwrap_or_default().to_owned())
        }
        value => FieldValue::Text(value.to_owned()),
    }
}

fn kind_of(key: &str) -> FieldKind {
    match key {
        "name" | "description" => FieldKind::Standard,
        key if KNOWN_EXTENSIONS.contains(&key) => FieldKind::KnownExtension,
        _ => FieldKind::UnknownExtension,
    }
}

/// The text of the first field that is called `key`. One that has no text hides those after it.
fn text_of(fields: &[Field], key: &str) -> Option<String> {
    match &fields.iter().find(|field| field.key == key)?.value {
        FieldValue::Text(text) if !trimmed(text).is_empty() => Some(text.clone()),
        FieldValue::Text(_) | FieldValue::Flag(_) | FieldValue::List(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    struct Counted {
        text: String,
        tokens: u64,
    }

    /// `tests/typescript.rs` compares what else is said of these texts.
    #[test]
    fn the_tokens_of_a_text_are_as_many_as_the_reference_counts() {
        let texts: Vec<Counted> = serde_json::from_str(include_str!("../tests/golden/markdown.json")).unwrap();
        assert!(texts.iter().any(|counted| counted.tokens > 10));
        for Counted { text, tokens } in texts {
            assert_eq!(approximate_tokens(&text), tokens, "{text:?}");
        }
    }
}
