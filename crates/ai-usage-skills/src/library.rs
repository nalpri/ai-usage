//! The Skills of a person, for whoever shows or changes them.

use std::io;

use ai_usage_domain::text_order::{TextOrder, TextOrderError};
use ai_usage_platform::clock::Clock;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::diagnostic::Diagnostic;
use crate::digest::Digest;
use crate::directory::{Directory, DirectoryChanged};
use crate::files::Contents;
use crate::lock::{self, LockError};
use crate::markdown;
use crate::name::SkillName;
use crate::path;
use crate::plan::{self, ProjectionAction, Step};
use crate::project::{self, Placement, ProjectInventory, RuntimeDirectory};
use crate::projection::{self, ProjectedSkill, ProjectionState, Projections, UnmanagedEntry};
use crate::recovery::{self, LOCK, MARKDOWN, Recovery};
use crate::settings::{Settings, Target};
use crate::source::{self, SKILLS, Scanner, SourceSkill};
use crate::state::{self, SourceState};
use crate::target;

const MOST_PROJECT_MARKDOWN_BYTES: usize = 65_536;

#[derive(Debug, thiserror::Error)]
pub enum SkillsError {
    #[error("skills.sourceRepoPath is required")]
    NoLibrary,
    #[error("Unknown skill target: {0}")]
    UnknownTarget(String),
    #[error("Skill target ancestor must be a non-symlink directory: {0}")]
    UnsafeAncestor(String),
    #[error("Skill target component must be a non-symlink directory: {0}")]
    UnsafeComponent(String),
    #[error("Skills projection lock directory is unsafe: {0}")]
    UnsafeLocks(String),
    #[error("Skill target ancestor identity changed before directory creation")]
    AncestorChanged,
    #[error("Refusing to mutate a projection whose target identity changed after planning")]
    TargetChanged,
    #[error("Refusing to mutate a projection that changed after observation")]
    ProjectionChanged,
    #[error("Refusing to overwrite an interloper; claimed projection retained at {0}")]
    Retained(String),
    #[error("source skill state directory must not be a symlink")]
    TrackerLink,
    #[error("source skill state directory must be a directory")]
    NoTracker,
    #[error("source skill state file must not be a symlink")]
    StateLink,
    #[error("source skill state must be a regular file")]
    NoStateFile,
    #[error("source skill state path changed while waiting for its mutation lock")]
    TrackerChanged,
    #[error("source skill state must be readable JSON before it can be updated")]
    CannotUpdate,
    #[error("source skill state is too large")]
    StateTooLarge,
    #[error("source skill state changed before it could be updated")]
    StateChanged,
    #[error("skill directory changed while waiting for its mutation lock")]
    SkillChanged,
    #[error("{failure}. Could not restore the claimed projection at {path}: {restore}")]
    RestoreProjection {
        path: String,
        failure: Box<Self>,
        restore: io::Error,
    },
    #[error("source skill state must be readable JSON before projections can be reconciled")]
    CannotReconcile,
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
    #[error(transparent)]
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

/// A refusal is an answer to a save. Other failures are reported as errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Refusal {
    Conflict,
    NotFound,
    TooLarge,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum MarkdownWrite {
    Saved {
        document: MarkdownDocument,
        snapshot: Box<Snapshot>,
    },
    Refused {
        reason: Refusal,
    },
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
    /// Where they were read.
    again: Option<Again>,
    home: String,
    clock: Clock,
    order: TextOrder,
}

type Again = Box<dyn Fn() -> io::Result<Settings> + Send + Sync>;

impl Library {
    /// `home` is used for the usual targets and the locks of all targets.
    pub fn new(settings: Settings, home: &str, clock: Clock) -> Result<Self, TextOrderError> {
        Ok(Self {
            settings,
            again: None,
            home: home.to_owned(),
            clock,
            order: TextOrder::new()?,
        })
    }

    /// Somebody may save other settings while a change waits for its turn. With this, `toggle_skill`, `create_target` and
    /// `write_markdown` go on by the settings that are there once the change is made.
    #[must_use]
    pub fn reading_again(mut self, settings: impl Fn() -> io::Result<Settings> + Send + Sync + 'static) -> Self {
        self.again = Some(Box::new(settings));
        self
    }

    fn by_now(&self) -> Result<Self, SkillsError> {
        let settings = self
            .again
            .as_ref()
            .map_or_else(|| Ok(self.settings.clone()), |read| read())?;
        Ok(Self::new(settings, &self.home, self.clock).map_err(io::Error::other)?)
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

    /// Enabling leaves the links for an explicit reconciliation. Disabling takes them away now.
    pub fn toggle_skill(&self, name: &SkillName, enabled: bool) -> Result<Reconciliation, SkillsError> {
        let library = self.settings.library().ok_or(SkillsError::NoLibrary)?;
        state::set_enabled(library, &self.clock, name, enabled)?;
        let now = self.by_now()?;
        if enabled {
            Ok(Reconciliation {
                actions: Vec::new(),
                snapshot: now.snapshot()?,
            })
        } else {
            now.reconcile_skill(name)
        }
    }

    pub fn reconcile_skill(&self, name: &SkillName) -> Result<Reconciliation, SkillsError> {
        let snapshot = self.snapshot()?;
        let actions = plan::plan(&snapshot.skills, &snapshot.targets, &snapshot.projections, |skill| {
            skill.name == *name
        });
        self.apply(actions)
    }

    pub fn reconcile_all(&self) -> Result<Reconciliation, SkillsError> {
        self.apply(self.preview()?.actions)
    }

    fn apply(&self, mut actions: Vec<ProjectionAction>) -> Result<Reconciliation, SkillsError> {
        if actions.iter().any(|action| action.step.expected_enabled().is_some()) {
            let library = self.settings.library().ok_or(SkillsError::NoLibrary)?;
            state::while_locked(library, &self.clock, |current| {
                for action in &mut actions {
                    let Some(enabled) = action.step.expected_enabled() else {
                        continue;
                    };
                    if current.is_enabled(&action.skill_name) == enabled {
                        target::apply(&self.home, action, &self.clock)?;
                    } else {
                        action.step = Step::Noop {
                            reason: "source skill enabled state changed after planning".to_owned(),
                        };
                    }
                }
                Ok(())
            })?;
        }
        Ok(Reconciliation {
            actions,
            snapshot: self.snapshot()?,
        })
    }

    /// The caller can only name a target of these settings.
    pub fn create_target(&self, id: &str) -> Result<Snapshot, SkillsError> {
        let snapshot = self.snapshot()?;
        let target = snapshot
            .targets
            .iter()
            .find(|target| target.id == id)
            .ok_or_else(|| SkillsError::UnknownTarget(id.to_owned()))?;
        target::create(&self.home, &target.path, &self.clock)?;
        self.by_now()?.snapshot()
    }

    pub fn write_markdown(&self, name: &SkillName, base: &Digest, content: &str) -> Result<MarkdownWrite, SkillsError> {
        let library = self.settings.library().ok_or(SkillsError::NoLibrary)?;
        if content.len() > markdown::MOST_BYTES {
            return Ok(MarkdownWrite::Refused {
                reason: Refusal::TooLarge,
            });
        }
        let Ok(location) = resolve_skill(library, name) else {
            return Ok(MarkdownWrite::Refused {
                reason: Refusal::NotFound,
            });
        };
        let directory = open_skill(location)?;
        let refusal = lock::alone_to_look(&directory, LOCK, &self.clock, |held| {
            held.sync()?;
            check_skill_directory(library, name, &directory)?;
            Ok::<_, SkillsError>(recovery::edit(&directory, held.owner, base, content.as_bytes())?)
        })?;
        if let Some(reason) = refusal {
            return Ok(MarkdownWrite::Refused { reason });
        }
        Ok(MarkdownWrite::Saved {
            document: self.markdown(name)?,
            snapshot: Box::new(self.by_now()?.snapshot()?),
        })
    }

    /// The `SKILL.md` of a Skill of the library. An edit of it that was cut off is finished or taken back first.
    pub fn markdown(&self, name: &SkillName) -> Result<MarkdownDocument, SkillsError> {
        let library = self.settings.library().ok_or(SkillsError::NoLibrary)?;
        let Ok(location) = resolve_skill(library, name) else {
            return Err(SkillsError::NoMarkdown);
        };
        let directory = open_skill(location)?;
        lock::alone(&directory, LOCK, &self.clock, || {
            check_skill_directory(library, name, &directory)?;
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

/// Only an unresolved location means no document. Opening a resolved directory can fail in its own right.
fn resolve_skill(library: &str, name: &SkillName) -> io::Result<(String, String)> {
    let library = path::canonical(library)?;
    let skills = path::canonical(&path::join(&library, &[SKILLS]))?;
    let skill = path::canonical(&path::join(&skills, &[name.as_str()]))?;
    if !path::is_same_or_below(&library, &skills) || !path::is_same_or_below(&skills, &skill) {
        return Err(io::Error::other(DirectoryChanged));
    }
    Ok((library, skill))
}

fn open_skill((library, skill): (String, String)) -> io::Result<Directory> {
    // A link that is there by now is not followed.
    let below = skill.strip_prefix(&library).ok_or(io::ErrorKind::InvalidInput)?;
    Directory::at(&library)?.through(below)
}

/// The directory may have moved while we waited for its lock.
fn check_skill_directory(library: &str, name: &SkillName, directory: &Directory) -> Result<(), SkillsError> {
    let current = match resolve_skill(library, name).and_then(open_skill) {
        Err(error) if DirectoryChanged::explains(&error) => return Err(SkillsError::SkillChanged),
        result => result?,
    };
    if current.identity()? != directory.identity()? || current.path != directory.path {
        return Err(SkillsError::SkillChanged);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::*;

    #[test]
    fn a_switch_after_planning_supersedes_a_creation_or_a_removal() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap();
        let skill = root.join("library/skills/one");
        let target = root.join("target");
        fs::create_dir_all(&skill).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(skill.join(MARKDOWN), "text").unwrap();
        let settings = json!({
            "sourceRepoPath": root.join("library"),
            "targets": {"tool": {"enabled": true, "kind": "custom", "path": target, "scope": "system"}},
        });
        let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
        let library = Library::new(settings, root.to_str().unwrap(), Clock::from_environment().unwrap()).unwrap();
        let name = SkillName::parse("one").unwrap();
        for enabled in [false, true] {
            if enabled {
                std::os::unix::fs::symlink(&skill, target.join("one")).unwrap();
            }
            let before = library.snapshot().unwrap();
            let actions = plan::plan(&before.skills, &before.targets, &before.projections, |_| true);
            assert_eq!(actions[0].step.expected_enabled(), Some(!enabled));
            state::set_enabled(library.settings.library().unwrap(), &library.clock, &name, enabled).unwrap();
            let after = library.apply(actions).unwrap();
            assert_eq!(
                after.actions[0].step,
                Step::Noop {
                    reason: "source skill enabled state changed after planning".to_owned()
                }
            );
            assert_eq!(after.snapshot.skills[0].enabled, enabled);
            assert_eq!(target.join("one").is_symlink(), enabled);
            assert!(!root.join(".config").exists());
        }
    }

    #[test]
    fn a_skill_that_moves_while_taking_the_lock_is_neither_read_nor_written() {
        for writing in [false, true] {
            let home = tempfile::tempdir().unwrap();
            let root = home.path().canonicalize().unwrap();
            let skill = root.join("skills/one");
            let moved = root.join("moved");
            fs::create_dir_all(&skill).unwrap();
            fs::write(skill.join(MARKDOWN), "before").unwrap();
            let settings = json!({"sourceRepoPath": root, "targets": {}});
            let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
            let library = Library::new(settings, root.to_str().unwrap(), Clock::from_environment().unwrap()).unwrap();
            let (source, old) = (skill.clone(), moved.clone());
            let swap = move |_| {
                if source.join(LOCK).exists() {
                    fs::rename(&source, &old)?;
                    fs::create_dir(&source)?;
                    fs::write(source.join(MARKDOWN), "replacement")?;
                }
                Ok(())
            };
            let result = crate::directory::moment::before_each(swap, || {
                let name = SkillName::parse("one").unwrap();
                if writing {
                    library
                        .write_markdown(&name, &Digest::of(b"before"), "after")
                        .map(|_| ())
                } else {
                    library.markdown(&name).map(|_| ())
                }
            });
            assert!(matches!(result, Err(SkillsError::SkillChanged)));
            assert_eq!(fs::read_to_string(skill.join(MARKDOWN)).unwrap(), "replacement");
            assert_eq!(fs::read_to_string(moved.join(MARKDOWN)).unwrap(), "before");
        }
    }

    #[test]
    fn an_unsearchable_skills_directory_has_no_document() {
        use std::os::unix::fs::PermissionsExt as _;
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap();
        let skills = root.join("skills");
        fs::create_dir_all(skills.join("one")).unwrap();
        let file = skills.join("one/SKILL.md");
        fs::write(&file, "before").unwrap();
        let settings = json!({"sourceRepoPath": root, "targets": {}});
        let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
        let library = Library::new(settings, root.to_str().unwrap(), Clock::from_environment().unwrap()).unwrap();
        let name = SkillName::parse("one").unwrap();
        fs::set_permissions(&skills, fs::Permissions::from_mode(0o600)).unwrap();
        let read = library.markdown(&name);
        let write = library.write_markdown(&name, &Digest::of(b"before"), "after");
        fs::set_permissions(&skills, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(matches!(read, Err(SkillsError::NoMarkdown)));
        assert!(matches!(
            write,
            Ok(MarkdownWrite::Refused {
                reason: Refusal::NotFound
            })
        ));
        assert_eq!(fs::read_to_string(file).unwrap(), "before");
    }

    #[test]
    fn opening_before_or_after_waiting_keeps_the_system_error() {
        use rustix::io::Errno;
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap();
        let skill = root.join("skills/one");
        fs::create_dir_all(&skill).unwrap();
        fs::write(skill.join(MARKDOWN), "before").unwrap();
        let settings = json!({"sourceRepoPath": root, "targets": {}});
        let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
        let library = Library::new(settings, root.to_str().unwrap(), Clock::from_environment().unwrap()).unwrap();
        let failures = [
            (false, Errno::MFILE),
            (true, Errno::MFILE),
            (true, Errno::ACCESS),
            (true, Errno::IO),
        ];
        for (writing, locked, error) in [false, true]
            .into_iter()
            .flat_map(|writing| failures.map(|(locked, error)| (writing, locked, error)))
        {
            let lock = skill.join(LOCK);
            let fail = move |call: &str, _: &str| {
                if call == "open" && lock.exists() == locked {
                    Err(error)
                } else {
                    Ok(())
                }
            };
            let result = crate::directory::moment::intercept(fail, || {
                let name = SkillName::parse("one").unwrap();
                if writing {
                    library
                        .write_markdown(&name, &Digest::of(b"before"), "after")
                        .map(|_| ())
                } else {
                    library.markdown(&name).map(|_| ())
                }
            });
            assert!(
                matches!(result, Err(SkillsError::Io(cause)) if cause.raw_os_error() == Some(error.raw_os_error()))
            );
            assert_eq!(fs::read_to_string(skill.join(MARKDOWN)).unwrap(), "before");
        }
    }
}
