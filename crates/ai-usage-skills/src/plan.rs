//! What a reconciliation would do to the links of a Skill, and to nothing else.

use serde::Serialize;

use crate::markdown::Validation;
use crate::name::SkillName;
use crate::projection::{Entry, ProjectedSkill, Projection, TargetIdentity};
use crate::settings::Target;
use crate::source::SourceSkill;

/// A step for one Skill in one target.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectionAction {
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
