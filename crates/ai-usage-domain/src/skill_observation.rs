//! Skill observations: that a named Skill was invoked, or offered, in one Session. The Rust counterpart of
//! `packages/report-core/src/skill-observation.ts`.
//!
//! They hold no text of a person. Of the arguments of a Skill, only whether there were any is known.

use serde::{Deserialize, Serialize};

use crate::instant::Instant;
use crate::text::{is_longer, trimmed};

/// Of one Session, in one transcript of it.
pub const MAX_OBSERVATIONS: usize = 4096;
/// In UTF-16 units: the name of a Skill, and the id of a Session.
const MAX_NAME_UNITS: usize = 512;
/// In UTF-16 units: a path, and a key, which may have one in it.
const MAX_PATH_UNITS: usize = 4096;

/// How strong the evidence is. A report never adds up observations of two tiers.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tier {
    /// The harness recorded the invocation as one.
    Declared,
    /// Something else that the Session did can only have been one.
    Inferred,
    /// The Skill was offered to the model. Nothing says that it was used.
    Exposed,
}

impl Tier {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Declared => "declared",
            Self::Inferred => "inferred",
            Self::Exposed => "exposed",
        }
    }

    pub const fn is_invocation(self) -> bool {
        match self {
            Self::Declared | Self::Inferred => true,
            Self::Exposed => false,
        }
    }
}

/// Only [`Sighting::observation`] makes one, so its texts have an end and are not blank.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[non_exhaustive]
pub struct SkillObservation {
    pub session_id: String,
    pub tier: Tier,
    /// The same whenever the history is read, and another one for each observation of this tier in the Session.
    pub key: String,
    /// As the harness wrote it.
    pub skill: String,
    pub at: Instant,
    pub project_path: Option<String>,
    /// The directory that the Skill was found in, when the harness says so.
    pub resolved_path: Option<String>,
    pub has_arguments: Option<bool>,
    pub has_succeeded: Option<bool>,
}

/// What a history says, before anybody looked at whether it makes sense.
#[derive(Clone, Copy, Debug)]
pub struct Sighting<'a> {
    pub session_id: &'a str,
    pub tier: Tier,
    pub key: &'a str,
    pub skill: &'a str,
    pub at: Instant,
    pub project_path: Option<&'a str>,
    pub resolved_path: Option<&'a str>,
    pub has_arguments: Option<bool>,
    pub has_succeeded: Option<bool>,
}

impl Sighting<'_> {
    /// `None` when one of its texts is blank or too long, also one that it could do without.
    pub fn observation(&self) -> Option<SkillObservation> {
        Some(SkillObservation {
            session_id: bounded(self.session_id, MAX_NAME_UNITS)?,
            tier: self.tier,
            key: bounded(self.key, MAX_PATH_UNITS)?,
            skill: bounded(self.skill, MAX_NAME_UNITS)?,
            at: self.at,
            project_path: optional_path(self.project_path)?,
            resolved_path: optional_path(self.resolved_path)?,
            has_arguments: self.has_arguments,
            has_succeeded: self.has_succeeded,
        })
    }
}

/// The text without the blanks around it.
fn bounded(text: &str, units: usize) -> Option<String> {
    let text = trimmed(text);
    (!text.is_empty() && !is_longer(text, units)).then(|| text.to_owned())
}

/// `None` for a path that is none, and `Some(None)` where there is no path.
#[expect(
    clippy::option_option,
    reason = "it is asked with `?` for the one, and stored as the other"
)]
fn optional_path(path: Option<&str>) -> Option<Option<String>> {
    path.map_or(Some(None), |path| bounded(path, MAX_PATH_UNITS).map(Some))
}

/// What a pass over the histories of a harness found, and what it may have missed.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SkillEvidence {
    pub observations: Vec<SkillObservation>,
    pub invocations: Missed,
    pub exposures: Missed,
}

/// While something was missed, that an observation is not there says nothing.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Missed {
    /// What looked like an observation and is none, and what could not be read and may be one.
    pub rejected: u64,
    /// There were more than are read.
    pub is_cut: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIGHTING: Sighting<'_> = Sighting {
        session_id: "session",
        tier: Tier::Declared,
        key: "toolu-1",
        skill: "deploy",
        at: match Instant::from_ms(0) {
            Some(at) => at,
            None => panic!("1970 is a year"),
        },
        project_path: None,
        resolved_path: None,
        has_arguments: None,
        has_succeeded: None,
    };

    #[test]
    fn a_text_is_kept_without_the_blanks_around_it() {
        let seen = Sighting {
            session_id: " session\n",
            key: "\u{feff}toolu 1 ",
            skill: "\tdeploy",
            project_path: Some(" /work/a b "),
            resolved_path: Some("/skills/deploy\u{a0}"),
            ..SIGHTING
        };
        let observation = seen.observation().unwrap();
        assert_eq!(observation.session_id, "session");
        assert_eq!(observation.key, "toolu 1");
        assert_eq!(observation.skill, "deploy");
        assert_eq!(observation.project_path.as_deref(), Some("/work/a b"));
        assert_eq!(observation.resolved_path.as_deref(), Some("/skills/deploy"));
    }

    #[test]
    fn a_text_that_is_blank_or_too_long_makes_no_observation() {
        // A character of two units, so half as many of them are too long.
        let long = |units: usize| format!(" {} ", "🖥".repeat(units / 2));
        let (name, path) = (long(MAX_NAME_UNITS), long(MAX_PATH_UNITS));
        let (long_name, long_path) = (format!("{name}a").replace(' ', ""), format!("{path}a").replace(' ', ""));
        type With = fn(&str) -> Sighting<'_>;
        let names: [With; 2] = [
            |text| Sighting {
                session_id: text,
                ..SIGHTING
            },
            |text| Sighting {
                skill: text,
                ..SIGHTING
            },
        ];
        let paths: [With; 3] = [
            |text| Sighting { key: text, ..SIGHTING },
            |text| Sighting {
                project_path: Some(text),
                ..SIGHTING
            },
            |text| Sighting {
                resolved_path: Some(text),
                ..SIGHTING
            },
        ];
        for (with, longest, too_long) in names
            .map(|with| (with, &name, &long_name))
            .into_iter()
            .chain(paths.map(|with| (with, &path, &long_path)))
        {
            assert!(with(longest).observation().is_some());
            for text in ["", " \u{feff}", too_long] {
                assert_eq!(with(text).observation(), None, "{} units", text.encode_utf16().count());
            }
        }
    }
}
