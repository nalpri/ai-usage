//! Skill observations: that a named Skill was invoked, or offered, in one Session. The Rust counterpart of
//! `packages/report-core/src/skill-observation.ts`.
//!
//! They hold no text of a person. Of the arguments of a Skill, only whether there were any is known.

pub mod evidence;
pub mod summary;

use std::cmp::Reverse;

use jiff::SignedDuration;
use serde::{Deserialize, Serialize};

use crate::instant::Instant;
use crate::text::{is_longer, trimmed};

/// Of one Session, in one transcript of it.
pub const MAX_OBSERVATIONS: usize = 4096;
/// In UTF-16 units: the name of a Skill, and the id of a Session.
const MAX_NAME_UNITS: usize = 512;
/// In UTF-16 units: a path, and a key, which may have one in it.
pub const MAX_PATH_UNITS: usize = 4096;
/// Of all Sessions of a harness, in one pass over its histories.
const MAX_OBSERVATIONS_OF_A_PASS: usize = 100_000;
/// Every Session says of many Skills that they were offered, which soon says nothing any more.
pub const EXPOSURE_RETENTION: SignedDuration = SignedDuration::from_hours(400 * 24);

/// How strong the evidence is. A report never adds up observations of two tiers.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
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
#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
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
            session_id: bounded_name(self.session_id)?,
            tier: self.tier,
            key: bounded(self.key, MAX_PATH_UNITS)?,
            skill: bounded_name(self.skill)?,
            at: self.at,
            project_path: optional_path(self.project_path)?,
            resolved_path: optional_path(self.resolved_path)?,
            has_arguments: self.has_arguments,
            has_succeeded: self.has_succeeded,
        })
    }
}

/// A Skill name, Session id or harness key as the store accepts it.
pub fn bounded_name(text: &str) -> Option<String> {
    bounded(text, MAX_NAME_UNITS)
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

/// What a pass over the histories of a harness found, and what it may have missed. A [`SkillGathering`] makes it.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
#[non_exhaustive]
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

/// Takes the observations of a pass, and holds at most twice as many as may be stored of it.
#[derive(Debug)]
pub struct SkillGathering {
    most: usize,
    oldest_exposure: String,
    evidence: SkillEvidence,
}

impl SkillGathering {
    pub fn at(now: Instant) -> Self {
        Self::of_at_most(MAX_OBSERVATIONS_OF_A_PASS, now)
    }

    pub fn of_at_most(most: usize, now: Instant) -> Self {
        let oldest = i64::try_from(EXPOSURE_RETENTION.as_millis()).ok();
        let oldest = oldest.and_then(|retention| Instant::from_ms(now.ms() - retention));
        Self {
            most,
            // Every date comes after no date.
            oldest_exposure: oldest.map(|oldest| oldest.to_string()).unwrap_or_default(),
            evidence: SkillEvidence::default(),
        }
    }

    /// An exposure that is too old is left out.
    pub fn add(&mut self, observation: SkillObservation) {
        if observation.tier.is_invocation() || *date_of(&observation) >= *self.oldest_exposure {
            self.evidence.observations.push(observation);
            if self.evidence.observations.len() > 2 * self.most {
                self.evidence.keep_latest(self.most);
            }
        }
    }

    /// What the pass has missed otherwise is known to whoever reads the histories.
    pub fn finish(self, invocations: Missed, exposures: Missed) -> SkillEvidence {
        let mut evidence = self.evidence;
        if evidence.observations.len() > self.most {
            evidence.keep_latest(self.most);
        }
        evidence.invocations.add(invocations);
        evidence.exposures.add(exposures);
        evidence
    }
}

impl SkillEvidence {
    /// No exposure takes the place of an invocation.
    fn keep_latest(&mut self, most: usize) {
        let (mut invoked, mut offered): (Vec<_>, Vec<_>) = std::mem::take(&mut self.observations)
            .into_iter()
            .partition(|observation| observation.tier.is_invocation());
        let keep_latest = |observations: &mut Vec<SkillObservation>, most: usize, missed: &mut Missed| {
            observations.sort_by_cached_key(|observation| Reverse(date_of(observation)));
            missed.is_cut |= observations.len() > most;
            observations.truncate(most);
        };
        keep_latest(&mut invoked, most, &mut self.invocations);
        keep_latest(&mut offered, most - invoked.len(), &mut self.exposures);
        invoked.append(&mut offered);
        self.observations = invoked;
    }
}

impl Missed {
    pub fn add(&mut self, other: Self) {
        self.rejected += other.rejected;
        self.is_cut |= other.is_cut;
    }
}

/// The store compares the texts of the dates, and that is not their order after the year 9999.
fn date_of(observation: &SkillObservation) -> String {
    observation.at.to_string()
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

    /// What the store gets in the end is compared with the TypeScript application in `ai-usage-store-writer`.
    #[test]
    fn a_long_pass_holds_little_and_still_knows_at_the_end_what_it_dropped() {
        let mut gathering = SkillGathering::of_at_most(2, SIGHTING.at);
        for key in ["1", "2", "3", "4", "5"] {
            gathering.add(Sighting { key, ..SIGHTING }.observation().unwrap());
        }
        assert_eq!(gathering.evidence.observations.len(), 2);
        let offered = Sighting {
            tier: Tier::Exposed,
            ..SIGHTING
        };
        gathering.add(offered.observation().unwrap());
        let evidence = gathering.finish(Missed::default(), Missed::default());
        let tiers: Vec<Tier> = evidence.observations.iter().map(|found| found.tier).collect();
        assert_eq!(tiers, [Tier::Declared, Tier::Declared]);
        assert_eq!((evidence.invocations.is_cut, evidence.exposures.is_cut), (true, true));
    }
}
