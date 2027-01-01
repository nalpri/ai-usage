//! What a reconciliation would do to the links of a Skill, and to nothing else.

use serde::Serialize;

use crate::files::Identity;
use crate::markdown::Validation;
use crate::name::SkillName;
use crate::projection::{Entry, ProjectedSkill, Projection, TargetIdentity};
use crate::settings::Target;
use crate::source::SourceSkill;

/// A step for one Skill in one target.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectionAction {
    #[serde(skip)]
    pub(crate) observed_link: Option<(Identity, Vec<u8>)>,
    /// The link, or where it belongs.
    pub path: String,
    pub skill_name: SkillName,
    pub target_id: String,
    #[serde(flatten)]
    pub step: Step,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Step {
    CreateSymlink {
        /// The Skill of the library.
        source_path: String,
        target_identity: TargetIdentity,
    },
    RepairSymlink {
        /// Where the link leads now.
        observed_source_path: String,
        source_path: String,
        target_identity: TargetIdentity,
    },
    UnlinkManagedSymlink {
        observed_source_path: String,
        source_path: String,
        target_identity: TargetIdentity,
    },
    /// Something is there that only its owner may change.
    RefuseUnmanagedMutation {
        reason: String,
    },
    Noop {
        reason: String,
    },
}

impl Step {
    pub(crate) const fn expected_enabled(&self) -> Option<bool> {
        match self {
            Self::CreateSymlink { .. } | Self::RepairSymlink { .. } => Some(true),
            Self::UnlinkManagedSymlink { .. } => Some(false),
            Self::RefuseUnmanagedMutation { .. } | Self::Noop { .. } => None,
        }
    }
}

/// All steps for the Skills that `is_wanted` takes, in the targets that are used. What needs nothing is left out.
pub(crate) fn plan(
    skills: &[SourceSkill],
    targets: &[Target],
    projections: &[ProjectedSkill],
    is_wanted: impl Fn(&SourceSkill) -> bool,
) -> Vec<ProjectionAction> {
    let mut actions = Vec::new();
    for skill in skills.iter().filter(|skill| is_wanted(skill)) {
        for target in targets.iter().filter(|target| target.enabled) {
            let found = projections
                .iter()
                .find(|found| found.skill_name == skill.name && found.target_id == target.id);
            let step = found.map(|found| step(skill, &found.projection));
            if let (Some(found), Some(step)) = (found, step)
                && !matches!(step, Step::Noop { .. })
            {
                actions.push(ProjectionAction {
                    observed_link: found.observed_link.clone(),
                    path: found.expected_path.clone(),
                    skill_name: skill.name.clone(),
                    target_id: target.id.clone(),
                    step,
                });
            }
        }
    }
    actions
}

/// Whether a reconciliation of all Skills takes care of this one.
pub(crate) fn is_active(skill: &SourceSkill) -> bool {
    skill.enabled && skill.validation_status != Validation::Invalid
}

fn step(skill: &SourceSkill, projection: &Projection) -> Step {
    let source_path = || skill.path.clone();
    let refuse = |reason: &str| Step::RefuseUnmanagedMutation {
        reason: reason.to_owned(),
    };
    let noop = |reason: &str| Step::Noop {
        reason: reason.to_owned(),
    };
    if skill.enabled && skill.validation_status == Validation::Invalid {
        return refuse("invalid skills cannot be projected");
    }
    let Projection::In { target, entry } = projection else {
        return if skill.enabled {
            refuse("refusing to mutate missing-target")
        } else {
            noop("disabled skill has no managed symlink to remove")
        };
    };
    match entry {
        // A path that is not from the root is never the one that a link leads to.
        Entry::StillLinked(actual) if *actual == skill.path => Step::UnlinkManagedSymlink {
            observed_source_path: actual.clone(),
            source_path: source_path(),
            target_identity: target.clone(),
        },
        // So is a target that is the directory of the Skills itself. TypeScript takes the Skill for a link to itself
        // there, fails on it, and leaves the links in the targets that come after.
        Entry::StillLinked(_) | Entry::StillCopied => refuse("disabled skill remains exposed by unmanaged content"),
        _ if !skill.enabled => noop("disabled skill has no managed symlink to remove"),
        Entry::Missing => Step::CreateSymlink {
            source_path: source_path(),
            target_identity: target.clone(),
        },
        Entry::Broken(actual) | Entry::Elsewhere(actual) => Step::RepairSymlink {
            observed_source_path: actual.clone(),
            source_path: source_path(),
            target_identity: target.clone(),
        },
        Entry::Linked(_) => noop("already linked"),
        Entry::Copy => refuse("refusing to mutate unmanaged-copy"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::markdown::Manifest;
    use crate::source::TokenCount;

    const PATH: &str = "/library/skills/one";

    fn skill(enabled: bool, validation_status: Validation) -> SourceSkill {
        SourceSkill {
            description: String::new(),
            diagnostics: Vec::new(),
            enabled,
            manifest: Manifest::default(),
            name: SkillName::parse("one").unwrap(),
            path: PATH.to_owned(),
            skill_md_path: format!("{PATH}/SKILL.md"),
            token_count: TokenCount {
                approximate: true,
                references: 0,
                skill_md: 0,
                total: 0,
            },
            validation_status,
        }
    }

    /// The type of a step and what it says.
    fn told(skill: &SourceSkill, entry: Entry) -> (String, String) {
        let target = TargetIdentity {
            canonical_path: "/target".to_owned(),
            dev: "1".to_owned(),
            ino: "2".to_owned(),
        };
        told_of(step(skill, &Projection::In { target, entry }))
    }

    fn told_of(step: Step) -> (String, String) {
        let step = serde_json::to_value(step).unwrap();
        let text = |name: &str| {
            step.get(name)
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        (text("type"), text("reason") + &text("observedSourcePath"))
    }

    #[test]
    fn a_skill_that_is_in_use_gets_its_link_and_nothing_else_is_touched() {
        let elsewhere = || "/elsewhere".to_owned();
        for status in [Validation::Valid, Validation::Warning] {
            let skill = skill(true, status);
            for (entry, kind, says) in [
                (Entry::Missing, "create-symlink", ""),
                (Entry::Linked(PATH.to_owned()), "noop", "already linked"),
                (Entry::Broken(elsewhere()), "repair-symlink", "/elsewhere"),
                (Entry::Elsewhere(elsewhere()), "repair-symlink", "/elsewhere"),
                (
                    Entry::Copy,
                    "refuse-unmanaged-mutation",
                    "refusing to mutate unmanaged-copy",
                ),
            ] {
                assert_eq!(told(&skill, entry), (kind.to_owned(), says.to_owned()));
            }
            assert!(is_active(&skill));
            assert_eq!(
                told_of(step(&skill, &Projection::NoTarget)),
                (
                    "refuse-unmanaged-mutation".to_owned(),
                    "refusing to mutate missing-target".to_owned()
                )
            );
        }
    }

    #[test]
    fn a_skill_that_cannot_be_read_right_is_not_linked() {
        let invalid = skill(true, Validation::Invalid);
        let expected = (
            "refuse-unmanaged-mutation".to_owned(),
            "invalid skills cannot be projected".to_owned(),
        );
        assert_eq!(told(&invalid, Entry::Missing), expected);
        assert_eq!(told_of(step(&invalid, &Projection::NoTarget)), expected);
        assert!(!is_active(&invalid));
    }

    #[test]
    fn only_the_link_to_a_skill_that_is_not_in_use_goes() {
        for status in [Validation::Valid, Validation::Invalid] {
            let skill = skill(false, status);
            let exposed = "disabled skill remains exposed by unmanaged content";
            let nothing = "disabled skill has no managed symlink to remove";
            for (entry, kind, says) in [
                (Entry::StillLinked(PATH.to_owned()), "unlink-managed-symlink", PATH),
                (
                    Entry::StillLinked("/another/one".to_owned()),
                    "refuse-unmanaged-mutation",
                    exposed,
                ),
                (Entry::StillCopied, "refuse-unmanaged-mutation", exposed),
                (Entry::Missing, "noop", nothing),
                (Entry::Broken(PATH.to_owned()), "noop", nothing),
                (Entry::Elsewhere("/another/one".to_owned()), "noop", nothing),
            ] {
                assert_eq!(told(&skill, entry), (kind.to_owned(), says.to_owned()));
            }
            assert!(!is_active(&skill));
            assert_eq!(
                told_of(step(&skill, &Projection::NoTarget)),
                ("noop".to_owned(), nothing.to_owned())
            );
        }
    }
}
