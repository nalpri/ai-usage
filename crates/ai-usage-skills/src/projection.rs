//! The links to Skills in the directories of the programs that read them, as they are now.

use std::collections::HashSet;
use std::io;

use ai_usage_domain::text_order::TextOrder;
use rustix::fs::{AtFlags, FileType};
use rustix::io::Errno;
use serde::Serialize;

use crate::diagnostic::Diagnostic;
use crate::files::{self, Identity, kind_of};
use crate::name::SkillName;
use crate::path;
use crate::settings::Target;
use crate::source::SourceSkill;

/// Which directory a target was when it was looked at.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetIdentity {
    pub canonical_path: String,
    pub dev: String,
    pub ino: String,
}

/// What stands for a Skill in a target.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Projection {
    /// The target is no directory, or does not tell what it has.
    NoTarget,
    In {
        target: TargetIdentity,
        entry: Entry,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Entry {
    Missing,
    /// A link to the Skill of the library.
    Linked(String),
    /// A link to where nothing is.
    Broken(String),
    /// A link to something else.
    Elsewhere(String),
    /// A link to a Skill that is not in use, which a program still finds.
    StillLinked(String),
    /// A file or a directory of somebody else.
    Copy,
    /// One in the place of a Skill that is not in use.
    StillCopied,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectionState {
    Linked,
    Missing,
    BrokenLink,
    WrongTarget,
    UnmanagedCopy,
    DisabledExposed,
    MissingTarget,
}

impl Projection {
    pub const fn state(&self) -> ProjectionState {
        let Self::In { entry, .. } = self else {
            return ProjectionState::MissingTarget;
        };
        match entry {
            Entry::Missing => ProjectionState::Missing,
            Entry::Linked(_) => ProjectionState::Linked,
            Entry::Broken(_) => ProjectionState::BrokenLink,
            Entry::Elsewhere(_) => ProjectionState::WrongTarget,
            Entry::StillLinked(_) | Entry::StillCopied => ProjectionState::DisabledExposed,
            Entry::Copy => ProjectionState::UnmanagedCopy,
        }
    }
}

/// One Skill in one target.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(into = "ShownProjection")]
pub struct ProjectedSkill {
    /// A link to the same place can still be somebody else's replacement.
    pub(crate) observed_link: Option<(Identity, Vec<u8>)>,
    pub diagnostics: Vec<Diagnostic>,
    /// Where the link belongs.
    pub expected_path: String,
    pub projection: Projection,
    pub skill_name: SkillName,
    pub target_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShownProjection {
    #[serde(skip_serializing_if = "Option::is_none")]
    actual_path: Option<String>,
    diagnostics: Vec<Diagnostic>,
    expected_path: String,
    skill_name: SkillName,
    state: ProjectionState,
    target_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_identity: Option<TargetIdentity>,
}

impl From<ProjectedSkill> for ShownProjection {
    fn from(shown: ProjectedSkill) -> Self {
        let state = shown.projection.state();
        let (target_identity, entry) = match shown.projection {
            Projection::NoTarget => (None, None),
            Projection::In { target, entry } => (Some(target), Some(entry)),
        };
        let actual_path = entry.and_then(|entry| match entry {
            Entry::Missing => None,
            Entry::Linked(path) | Entry::Broken(path) | Entry::Elsewhere(path) | Entry::StillLinked(path) => Some(path),
            Entry::Copy | Entry::StillCopied => Some(shown.expected_path.clone()),
        });
        Self {
            actual_path,
            diagnostics: shown.diagnostics,
            expected_path: shown.expected_path,
            skill_name: shown.skill_name,
            state,
            target_id: shown.target_id,
            target_identity,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum UnmanagedKind {
    UnmanagedCopy,
    UnmanagedSymlink,
}

/// Something in a target that no Skill of the library stands for.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnmanagedEntry {
    pub actual_path: String,
    pub diagnostics: Vec<Diagnostic>,
    pub entry_name: String,
    pub expected_path: String,
    pub state: UnmanagedKind,
    pub target_id: String,
}

#[derive(Debug, Default)]
pub(crate) struct Projections {
    pub(crate) diagnostics: Vec<Diagnostic>,
    pub(crate) skills: Vec<ProjectedSkill>,
    pub(crate) unmanaged: Vec<UnmanagedEntry>,
}

/// Says of each target whether it is there.
pub(crate) fn observe(targets: Vec<Target>) -> Vec<Target> {
    let observed = |target: Target| {
        let (missing, observed) = match rustix::fs::lstat(&*target.path) {
            Ok(stat) => {
                let is_directory = kind_of(&stat) == FileType::Directory;
                (!is_directory, is_directory)
            }
            Err(error) => (error == Errno::NOENT || target.missing, false),
        };
        Target {
            missing,
            observed,
            ..target
        }
    };
    targets.into_iter().map(observed).collect()
}

/// Looks at every Skill in every target. Fails when a link goes while it is looked at.
pub(crate) fn scan(skills: &[SourceSkill], targets: &[Target], order: &TextOrder) -> io::Result<Projections> {
    let mut found = Projections::default();
    let names: HashSet<&str> = skills.iter().map(|skill| skill.name.as_str()).collect();
    for target in targets {
        let identity = match identity_of(&target.path) {
            Ok(identity) => identity,
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(_) => {
                let message = "Target directory could not be inspected";
                let diagnostic = Diagnostic::warning("UnreadableTarget", message).at(&target.path);
                found.diagnostics.push(diagnostic.of_target(&target.id));
                None
            }
        };
        for skill in skills {
            found.skills.push(projected(skill, target, identity.as_ref())?);
        }
        if identity.is_some() {
            found.unmanaged.extend(unmanaged(target, &names, order));
        }
    }
    let said = found.skills.iter().flat_map(|skill| skill.diagnostics.iter().cloned());
    found.diagnostics.extend(said.collect::<Vec<_>>());
    Ok(found)
}

/// Of a directory, and not of a link to one.
fn identity_of(path: &str) -> io::Result<Option<TargetIdentity>> {
    let stat = rustix::fs::lstat(path)?;
    if kind_of(&stat) != FileType::Directory {
        return Ok(None);
    }
    Ok(Some(TargetIdentity {
        canonical_path: path::canonical(path)?,
        dev: stat.st_dev.to_string(),
        ino: stat.st_ino.to_string(),
    }))
}

fn projected(skill: &SourceSkill, target: &Target, identity: Option<&TargetIdentity>) -> io::Result<ProjectedSkill> {
    let expected_path = path::join(&target.path, &[skill.name.as_str()]);
    let warning = |code, message, path: &str| {
        let diagnostic = Diagnostic::warning(code, message).at(path);
        vec![diagnostic.of_skill(&skill.name).of_target(&target.id)]
    };
    let mut diagnostics = Vec::new();
    let mut observed_link = None;
    let projection = match identity {
        None => {
            diagnostics = warning("MissingTarget", "Target directory is missing", &target.path);
            Projection::NoTarget
        }
        Some(identity) => match rustix::fs::lstat(&*expected_path) {
            Err(error) if error != Errno::NOENT => {
                let message = "Target entry could not be inspected";
                diagnostics = warning("UnreadableTargetEntry", message, &expected_path);
                Projection::NoTarget
            }
            found => Projection::In {
                target: identity.clone(),
                entry: match found.as_ref().map(kind_of) {
                    Err(_) => Entry::Missing,
                    Ok(FileType::Symlink) => {
                        let said = rustix::fs::readlink(&*expected_path, Vec::new())?;
                        let actual = path::led_to(&target.path, &said.to_string_lossy())?;
                        observed_link = found.as_ref().ok().map(|stat| (Identity::of(stat), said.into_bytes()));
                        link(skill, actual)?
                    }
                    Ok(_) if skill.enabled => Entry::Copy,
                    Ok(_) => Entry::StillCopied,
                },
            },
        },
    };
    Ok(ProjectedSkill {
        observed_link,
        diagnostics,
        expected_path,
        projection,
        skill_name: skill.name.clone(),
        target_id: target.id.clone(),
    })
}

fn link(skill: &SourceSkill, actual: String) -> io::Result<Entry> {
    if rustix::fs::statat(rustix::fs::CWD, &*actual, AtFlags::empty()).is_err() {
        Ok(Entry::Broken(actual))
    } else if path::absolute(&skill.path)? != actual {
        Ok(Entry::Elsewhere(actual))
    } else if skill.enabled {
        Ok(Entry::Linked(actual))
    } else {
        Ok(Entry::StillLinked(actual))
    }
}

/// Where a link in a directory leads, which may be another link.
pub(crate) fn led_to(directory: &str, link: &str) -> io::Result<String> {
    let said = rustix::fs::readlink(link, Vec::new())?;
    path::led_to(directory, &said.to_string_lossy())
}

/// What a target has beside the Skills of the library. One that cannot be listed says nothing.
fn unmanaged(target: &Target, names: &HashSet<&str>, order: &TextOrder) -> Vec<UnmanagedEntry> {
    let entries = files::entries(&target.path).and_then(Iterator::collect::<io::Result<Vec<_>>>);
    let mut entries = entries.unwrap_or_default();
    entries.retain(|entry| !names.contains(entry.name.as_str()));
    entries.sort_by(|left, right| order.compare(&left.name, &right.name));
    let found = entries.into_iter().filter_map(|entry| {
        let state = if entry.kind.is_symlink() {
            UnmanagedKind::UnmanagedSymlink
        } else if entry.kind.is_dir() || entry.kind.is_file() {
            UnmanagedKind::UnmanagedCopy
        } else {
            return None;
        };
        let path = path::join(&target.path, &[&entry.name]);
        Some(UnmanagedEntry {
            actual_path: path.clone(),
            diagnostics: Vec::new(),
            entry_name: entry.name,
            expected_path: path,
            state,
            target_id: target.id.clone(),
        })
    });
    found.collect()
}
