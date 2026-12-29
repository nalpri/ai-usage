//! The name of a Skill.

use std::fmt;

use serde::Serialize;

/// Lower-case words of letters and digits joined by single dashes, the first of which starts with a letter. It is also the
/// name of a directory, and such a name leads nowhere else.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(transparent)]
pub struct SkillName(String);

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
#[error("skill name must be lowercase kebab-case")]
pub struct InvalidSkillName;

impl SkillName {
    pub fn parse(text: &str) -> Result<Self, InvalidSkillName> {
        let starts_with_letter = text.starts_with(|first: char| first.is_ascii_lowercase());
        let is_word = |word: &str| {
            !word.is_empty()
                && word
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        };
        if starts_with_letter && text.split('-').all(is_word) {
            Ok(Self(text.to_owned()))
        } else {
            Err(InvalidSkillName)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SkillName {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::SkillName;

    #[test]
    fn a_name_is_words_of_lower_case_letters_and_digits() {
        for name in ["a", "example-skill", "a1-2b", "constructor"] {
            assert_eq!(SkillName::parse(name).unwrap().as_str(), name);
        }
        for name in [
            "",
            "Example Skill",
            "1a",
            "-a",
            "a-",
            "a--b",
            "a_b",
            "..",
            "a/b",
            "a\n",
            "é",
            "A",
        ] {
            assert!(SkillName::parse(name).is_err(), "{name:?}");
        }
    }
}
