//! The projects of a report: how two spellings of one are told to be the same, and what a group or an alias of the
//! configuration takes in.

use std::sync::LazyLock;

use icu_normalizer::ComposingNormalizerBorrowed;
use regex::Regex;

use crate::text::{is_blank, trimmed};

const UNKNOWN: &str = "(unknown)";

/// A project without what does not tell it from another: its case, its punctuation and the width of its letters.
pub fn normalize_identity(name: &str) -> String {
    #[expect(clippy::expect_used, reason = "the pattern is a constant that a test uses")]
    static MARKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{P}\p{S}]+").expect("a pattern that is right"));
    let folded = ComposingNormalizerBorrowed::new_nfkc().normalize(name).to_lowercase();
    let words = MARKS.replace_all(&folded, " ");
    let words: Vec<&str> = words.split(is_blank).filter(|word| !word.is_empty()).collect();
    words.join(" ")
}

/// The name of a project in a report with several machines. A name that ends with the machine does not say it twice.
pub fn label_with_machine(project: &str, machine: &str) -> String {
    let project = Some(trimmed(project))
        .filter(|name| !name.is_empty())
        .unwrap_or(UNKNOWN);
    let machine = trimmed(machine);
    let of_machine = normalize_identity(machine);
    let of_project = normalize_identity(project);
    let ends_with_machine = of_project
        .strip_suffix(&of_machine)
        .is_some_and(|rest| !of_machine.is_empty() && (rest.is_empty() || rest.ends_with(' ')));
    if machine.is_empty() || ends_with_machine {
        project.to_owned()
    } else {
        format!("{project} — {machine}")
    }
}

/// Names the place that Sessions come from.
pub fn source_id(machine_id: &str, source_path: &str, project: &str) -> String {
    let place = if source_path.is_empty() { project } else { source_path };
    format!("{machine_id}|{place}")
}

/// A place that Sessions come from. What is not known is empty.
#[derive(Clone, Copy, Debug, Default)]
pub struct SourceFacts<'a> {
    pub git_remote: &'a str,
    pub machine_id: &'a str,
    pub project: &'a str,
    pub source_path: &'a str,
}

/// What a project group takes in. Each member that is there has to match.
#[derive(Clone, Copy, Debug, Default)]
pub struct Selector<'a> {
    pub git_remote: Option<&'a str>,
    pub machine_id: Option<&'a str>,
    /// Compared without regard to case.
    pub project: Option<&'a str>,
    pub source_path: Option<&'a str>,
}

impl Selector<'_> {
    pub fn matches(&self, source: &SourceFacts<'_>) -> bool {
        let is_same = |wanted: Option<&str>, found: &str| wanted.is_none_or(|wanted| wanted == found);
        is_same(self.machine_id, source.machine_id)
            && is_same(self.source_path, source.source_path)
            && is_same(self.git_remote, source.git_remote)
            && self
                .project
                .is_none_or(|wanted| wanted.to_lowercase() == source.project.to_lowercase())
    }

    /// Says the selector in a warning.
    pub fn label(&self) -> String {
        let members = [
            ("machine", self.machine_id),
            ("path", self.source_path),
            ("project", self.project),
            ("git", self.git_remote),
        ];
        let said = members.into_iter().filter_map(|(name, value)| {
            let value = value.filter(|value| !value.is_empty())?;
            Some(format!("{name}={value}"))
        });
        said.collect::<Vec<_>>().join(", ")
    }
}

/// A path or a name in which `*` stands for anything, as project aliases use them.
#[derive(Clone, Debug)]
pub struct AliasPattern(Vec<char>);

impl AliasPattern {
    pub fn new(pattern: &str) -> Self {
        Self(normalized_path(pattern).chars().map(upper).collect())
    }

    /// Whether the whole text is one that the pattern stands for, without regard to case. Nothing stands for no text.
    pub fn matches(&self, text: &str) -> bool {
        let text: Vec<char> = text.chars().map(upper).collect();
        // Which starts of the text the pattern so far stands for, by their length.
        let mut reached = vec![false; text.len() + 1];
        reached[0] = true;
        for wanted in &self.0 {
            if *wanted == '*' {
                for (index, character) in text.iter().enumerate() {
                    let is_line_end = matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}');
                    reached[index + 1] |= reached[index] && !is_line_end;
                }
            } else {
                for (index, character) in text.iter().enumerate().rev() {
                    reached[index + 1] = reached[index] && character == wanted;
                }
                reached[0] = false;
            }
        }
        !text.is_empty() && reached.last() == Some(&true)
    }
}

/// The character that JavaScript compares in a pattern without regard to case. It looks at one UTF-16 unit at a time, so
/// only letters of one unit with one capital count, and no foreign letter equals an ASCII one.
fn upper(character: char) -> char {
    let mut capitals = character.to_uppercase();
    match (capitals.next(), capitals.next()) {
        (Some(capital), None) if character.len_utf16() == 1 && (character.is_ascii() || !capital.is_ascii()) => capital,
        _ => character,
    }
}

/// `path.normalize` of Node: without `.`, `..` and doubled separators, but with the last one.
fn normalized_path(path: &str) -> String {
    let is_absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/').filter(|part| !matches!(*part, "" | ".")) {
        if part != ".." {
            parts.push(part);
        } else if parts.last().is_some_and(|last| *last != "..") {
            parts.pop();
        } else if !is_absolute {
            parts.push(part);
        }
    }
    let mut normalized = parts.join("/");
    if normalized.is_empty() && !is_absolute {
        normalized.push('.');
    }
    if path.ends_with('/') && !(is_absolute && normalized.is_empty()) {
        normalized.push('/');
    }
    if is_absolute {
        normalized.insert(0, '/');
    }
    normalized
}
