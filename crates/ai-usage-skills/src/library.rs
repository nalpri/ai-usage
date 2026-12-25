//! The Skills of a person, for whoever shows or changes them.

use std::io;

use ai_usage_domain::text_order::{TextOrder, TextOrderError};
use ai_usage_platform::clock::Clock;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::diagnostic::Diagnostic;
use crate::digest::Digest;
use crate::directory::Directory;
use crate::files::Contents;
use crate::lock::{self, LockError};
use crate::markdown;
use crate::name::SkillName;
use crate::path;
use crate::plan::{self, ProjectionAction};
use crate::project::{self, Placement, ProjectInventory, RuntimeDirectory};
use crate::projection::{self, ProjectedSkill, ProjectionState, Projections, UnmanagedEntry};
use crate::recovery::{self, LOCK, MARKDOWN, Recovery};
use crate::settings::{Settings, Target};
use crate::source::{self, SKILLS, Scanner, SourceSkill};
use crate::state::{self, SourceState};

const MOST_PROJECT_MARKDOWN_BYTES: usize = 65_536;

#[derive(Debug, thiserror::Error)]
pub enum SkillsError {
    #[error("skills.sourceRepoPath is required")]
    NoLibrary,
    #[error("skill markdown not found")]
    NoMarkdown,
    #[error("skill markdown is too large")]
    MarkdownTooLarge,
    #[error("skill markdown has an unresolved recovery conflict")]
    RecoveryConflict,
    #[error("project path is not allowed")]
    UnknownProject,
    #[error("project skill markdown is not readable")]
    NoProjectMarkdown,
    #[error("project skill markdown resolves outside the allowed project")]
    OutsideProject,
    #[error(transparent)]
    Lock(#[from] LockError),
    #[error("the Skills cannot be read: {0}")]
    Io(#[from] io::Error),
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub active_skill_count: usize,
    pub diagnostic_count: usize,
    pub healthy_projection_count: usize,
    pub skill_count: usize,
    pub target_count: usize,
    pub unhealthy_projection_count: usize,
    pub unmanaged_entry_count: usize,
}

/// All that is known of the Skills at one moment.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub config: Map<String, Value>,
    /// Whether the settings name a library.
    pub configured: bool,
    pub diagnostics: Vec<Diagnostic>,
    /// The TypeScript application says it too, and never has one.
    pub native_rule_findings: Vec<Diagnostic>,
    pub projections: Vec<ProjectedSkill>,
    pub skills: Vec<SourceSkill>,
    pub source_state: SourceState,
    pub summary: Summary,
    pub targets: Vec<Target>,
    pub unmanaged_entries: Vec<UnmanagedEntry>,
}

/// The steps of a reconciliation, and how the Skills are with them.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Reconciliation {
    pub actions: Vec<ProjectionAction>,
    pub snapshot: Snapshot,
}

/// The `SKILL.md` of a Skill of the library.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownDocument {
    pub content: String,
    pub path: String,
    /// Whoever writes the file says with it which text they had read.
    pub sha256: Digest,
    pub skill_name: SkillName,
}

/// The `SKILL.md` of a Skill of a project, or its beginning.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMarkdownDocument {
    pub content: String,
    pub path: String,
    pub skill_name: SkillName,
    pub truncated: bool,
}

/// The library of a person and the places it is linked into, by the settings of one moment.
///
/// Every call blocks. For each Skill that another process works on it waits up to ten seconds, and for others in this
/// process as long as they take.
pub struct Library {
    settings: Settings,
    home: String,
    clock: Clock,
    order: TextOrder,
}

impl Library {
    /// `home` is only used for the usual targets.
    pub fn new(settings: Settings, home: &str, clock: Clock) -> Result<Self, TextOrderError> {
        Ok(Self {
            settings,
            home: home.to_owned(),
            clock,
            order: TextOrder::new()?,
        })
    }

    pub fn snapshot(&self) -> Result<Snapshot, SkillsError> {
        let config = self.settings.document().clone();
        let Some(library) = self.settings.library() else {
            return Ok(Snapshot::unconfigured(config));
        };
        let (source_state, mut diagnostics) = state::load(library);
        let (skills, mut said) = source::scan(library, &source_state, &self.scanner(), &self.clock);
        diagnostics.append(&mut said);
        let targets = projection::observe(self.settings.targets(&self.home));
        let Projections {
            diagnostics: mut said,
            skills: projections,
            unmanaged: unmanaged_entries,
        } = projection::scan(&skills, &targets, &self.order)?;
        diagnostics.append(&mut said);
        let is_healthy = |found: &&ProjectedSkill| found.projection.state() == ProjectionState::Linked;
        let healthy = projections.iter().filter(is_healthy).count();
        Ok(Snapshot {
            summary: Summary {
                active_skill_count: skills.iter().filter(|skill| skill.enabled).count(),
                diagnostic_count: diagnostics.len(),
                healthy_projection_count: healthy,
                skill_count: skills.len(),
                target_count: targets.len(),
                unhealthy_projection_count: projections.len() - healthy,
                unmanaged_entry_count: unmanaged_entries.len(),
            },
            config,
            configured: true,
            diagnostics,
            native_rule_findings: Vec::new(),
            projections,
            skills,
            source_state,
            targets,
            unmanaged_entries,
        })
    }

    /// What a reconciliation of all Skills would do now.
    pub fn preview(&self) -> Result<Reconciliation, SkillsError> {
        let snapshot = self.snapshot()?;
        let actions = plan::plan(
            &snapshot.skills,
            &snapshot.targets,
            &snapshot.projections,
            plan::is_active,
        );
        Ok(Reconciliation { actions, snapshot })
    }

    /// The `SKILL.md` of a Skill of the library. An edit of it that was cut off is finished or taken back first.
    pub fn markdown(&self, name: &SkillName) -> Result<MarkdownDocument, SkillsError> {
        let library = self.settings.library().ok_or(SkillsError::NoLibrary)?;
        let directory = skill_directory(library, name).ok_or(SkillsError::NoMarkdown)?;
        lock::alone(&directory, LOCK, &self.clock, || {
            if recovery::recover(&directory, &Directory::sync)? == Recovery::Blocked {
                return Err(SkillsError::RecoveryConflict);
            }
            let bytes = match directory.read(MARKDOWN, markdown::MOST_BYTES) {
                Contents::Whole { bytes, .. } => bytes,
                Contents::Longer(_) => return Err(SkillsError::MarkdownTooLarge),
                Contents::Missing | Contents::NoFile | Contents::Unreadable => return Err(SkillsError::NoMarkdown),
            };
            Ok(MarkdownDocument {
                content: String::from_utf8_lossy(&bytes).into_owned(),
                path: path::join(library, &[SKILLS, name.as_str(), MARKDOWN]),
                sha256: Digest::of(&bytes),
                skill_name: name.clone(),
            })
        })
    }

    /// The Skills of the projects that the settings name and of those that are `known` otherwise.
    pub fn project_inventories(&self, known: &[String]) -> Result<Vec<ProjectInventory>, SkillsError> {
        let projects = self.projects(known)?;
        projects.iter().map(|project| self.inventory(project)).collect()
    }

    /// The `SKILL.md` of a Skill of one of those projects.
    pub fn project_markdown(
        &self,
        known: &[String],
        project: &str,
        directory: RuntimeDirectory,
        name: &SkillName,
    ) -> Result<ProjectMarkdownDocument, SkillsError> {
        let project = path::absolute(project)?;
        if !self.projects(known)?.contains(&project) {
            return Err(SkillsError::UnknownProject);
        }
        let skills = self.inventory(&project)?.observations;
        let skill = skills
            .into_iter()
            .find(|skill| skill.name == *name && skill.runtime_dir_id == directory && skill.markdown_readable)
            .ok_or(SkillsError::NoProjectMarkdown)?;
        // It is asked again of the directory that is read, as links may have changed since.
        let canonical = path::canonical(&skill.path)?;
        let file = path::join(&canonical, &[MARKDOWN]);
        let mut is_allowed = path::is_below(&path::canonical(&project)?, &file);
        if skill.placement == Placement::SymlinkToSource
            && let Some(library) = self.settings.library()
        {
            let skills = path::join(&path::canonical(library)?, &[SKILLS]);
            is_allowed |= path::is_below(&skills, &file);
        }
        if !is_allowed {
            return Err(SkillsError::OutsideProject);
        }
        let (bytes, truncated) = match Directory::at(&canonical)?.read(MARKDOWN, MOST_PROJECT_MARKDOWN_BYTES) {
            Contents::Whole { bytes, .. } => (bytes, false),
            Contents::Longer(bytes) => (bytes, true),
            Contents::Missing | Contents::NoFile | Contents::Unreadable => return Err(SkillsError::NoProjectMarkdown),
        };
        Ok(ProjectMarkdownDocument {
            content: String::from_utf8_lossy(&bytes).into_owned(),
            path: skill.skill_md_path,
            skill_name: skill.name,
            truncated,
        })
    }

    const fn scanner(&self) -> Scanner<'_> {
        Scanner {
            order: &self.order,
            thresholds: self.settings.thresholds(),
        }
    }

    fn inventory(&self, project: &str) -> Result<ProjectInventory, SkillsError> {
        Ok(project::inventory(project, self.settings.library(), &self.scanner())?)
    }

    /// Each project once, by its path from the root.
    fn projects(&self, known: &[String]) -> io::Result<Vec<String>> {
        let mut projects = Vec::new();
        for project in self.settings.project_paths().iter().chain(known) {
            let project = path::absolute(project)?;
            if !projects.contains(&project) {
                projects.push(project);
            }
        }
        Ok(projects)
    }
}

impl Snapshot {
    fn unconfigured(config: Map<String, Value>) -> Self {
        Self {
            config,
            configured: false,
            diagnostics: Vec::new(),
            native_rule_findings: Vec::new(),
            projections: Vec::new(),
            skills: Vec::new(),
            source_state: SourceState::default(),
            summary: Summary::default(),
            targets: Vec::new(),
            unmanaged_entries: Vec::new(),
        }
    }
}

/// The directory of a Skill, as long as no link leads out of the library.
fn skill_directory(library: &str, name: &SkillName) -> Option<Directory> {
    let library = path::canonical(library).ok()?;
    let skills = path::canonical(&path::join(&library, &[SKILLS])).ok()?;
    let skill = path::canonical(&path::join(&skills, &[name.as_str()])).ok()?;
    if !path::is_same_or_below(&library, &skills) || !path::is_same_or_below(&skills, &skill) {
        return None;
    }
    // A link that is there by now is not followed.
    let below = skill.strip_prefix(&library)?;
    Directory::at(&library).and_then(|library| library.through(below)).ok()
}
