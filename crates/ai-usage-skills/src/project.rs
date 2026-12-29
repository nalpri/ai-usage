//! The Skills that projects have of their own, or that are linked into them. They are read, and never written.

use std::io;

use serde::{Deserialize, Serialize};

use crate::diagnostic::Diagnostic;
use crate::files;
use crate::markdown::Validation;
use crate::name::SkillName;
use crate::path;
use crate::projection::led_to;
use crate::recovery::MARKDOWN;
use crate::source::{SKILLS, Scanner, TokenCount, named};

/// Whatever is in a directory counts, a Skill or not.
const MOST_ENTRIES: usize = 500;

/// The program that reads the Skills of a project from a directory of its own.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RuntimeDirectory {
    ClaudeProject,
    AgentsProject,
}

impl RuntimeDirectory {
    /// In the order in which they are shown.
    pub const ALL: [Self; 2] = [Self::ClaudeProject, Self::AgentsProject];

    pub const fn id(self) -> &'static str {
        match self {
            Self::ClaudeProject => "claude-project",
            Self::AgentsProject => "agents-project",
        }
    }

    /// Where it is in a project.
    pub const fn relative_path(self) -> &'static str {
        match self {
            Self::ClaudeProject => ".claude/skills",
            Self::AgentsProject => ".agents/skills",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Placement {
    OwnedDirectory,
    /// A link into the library.
    SymlinkToSource,
    /// A link within the project.
    ProjectSymlink,
    /// A link to somewhere else. What is there is not read.
    ExternalSymlink,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Invocation {
    Auto,
    Manual,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSkill {
    pub description: String,
    pub diagnostics: Vec<Diagnostic>,
    pub invocation: Invocation,
    pub markdown_readable: bool,
    pub name: SkillName,
    pub path: String,
    pub placement: Placement,
    pub runtime_dir_id: RuntimeDirectory,
    pub skill_md_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_count: Option<TokenCount>,
    pub validation_status: Validation,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInventory {
    pub diagnostics: Vec<Diagnostic>,
    pub observations: Vec<ProjectSkill>,
    pub project_path: String,
}

/// A project that is looked at.
struct Project<'a> {
    path: &'a str,
    canonical: String,
    library: Option<&'a str>,
}

/// Reads the Skills of a project. One that is not there has none.
pub(crate) fn inventory(project: &str, library: Option<&str>, scanner: &Scanner<'_>) -> io::Result<ProjectInventory> {
    let mut diagnostics = Vec::new();
    let mut observations = Vec::new();
    if let Ok(canonical) = path::canonical(project) {
        let project = Project {
            path: project,
            canonical,
            library,
        };
        for directory in RuntimeDirectory::ALL {
            let mut found = Vec::new();
            project.visit(directory, scanner, &mut found, &mut diagnostics)?;
            found.sort_by(|left: &ProjectSkill, right| scanner.order.compare(left.name.as_str(), right.name.as_str()));
            observations.append(&mut found);
        }
    }
    Ok(ProjectInventory {
        diagnostics,
        observations,
        project_path: project.to_owned(),
    })
}

impl Project<'_> {
    /// Fails when the directory cannot be read to its end.
    fn visit(
        &self,
        directory: RuntimeDirectory,
        scanner: &Scanner<'_>,
        found: &mut Vec<ProjectSkill>,
        diagnostics: &mut Vec<Diagnostic>,
    ) -> io::Result<()> {
        let path = path::join(self.path, &[directory.relative_path()]);
        let warning = |code, message, path: &str| Diagnostic::warning(code, message).at(path).of_target(directory.id());
        let unreadable = |message| warning("UnreadableProjectSkillDirectory", message, &path);
        match path::canonical(&path) {
            Ok(canonical) if path::is_below(&self.canonical, &canonical) => {}
            Ok(_) => {
                let message = "External project skill directory symlink was classified without reading its content";
                diagnostics.push(warning("ExternalProjectSkillDirectoryNotScanned", message, &path));
                return Ok(());
            }
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    diagnostics.push(unreadable("Project skill directory could not be inspected"));
                }
                return Ok(());
            }
        }
        let entries = match files::entries(&path) {
            Ok(entries) => entries,
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    diagnostics.push(unreadable("Project skill directory could not be read"));
                }
                return Ok(());
            }
        };
        for (index, entry) in entries.enumerate() {
            let entry = entry?;
            if index == MOST_ENTRIES {
                let message = "Project skill runtime has more entries than the configured scan limit";
                diagnostics.push(warning("ProjectSkillEntryLimitExceeded", message, &path));
                break;
            }
            if !(entry.kind.is_dir() || entry.kind.is_symlink()) {
                continue;
            }
            let skill = path::join(&path, &[&entry.name]);
            let Ok(placement) = self.placement(&path, &skill) else {
                let message = "Project skill entry could not be inspected";
                diagnostics.push(warning("UnreadableProjectSkillEntry", message, &skill));
                continue;
            };
            match self::read(directory, &skill, placement, scanner) {
                Ok(skill) => {
                    diagnostics.extend(skill.diagnostics.iter().cloned());
                    found.push(skill);
                }
                Err(diagnostic) => diagnostics.push(*diagnostic),
            }
        }
        Ok(())
    }

    fn placement(&self, directory: &str, entry: &str) -> io::Result<Placement> {
        if !std::fs::symlink_metadata(entry)?.is_symlink() {
            return Ok(Placement::OwnedDirectory);
        }
        let Ok(leads_to) = path::canonical(&led_to(directory, entry)?) else {
            return Ok(Placement::ExternalSymlink);
        };
        if let Some(library) = self.library
            && path::is_below(&path::join(&path::canonical(library)?, &[SKILLS]), &leads_to)
        {
            return Ok(Placement::SymlinkToSource);
        }
        if path::is_below(&self.canonical, &leads_to) {
            Ok(Placement::ProjectSymlink)
        } else {
            Ok(Placement::ExternalSymlink)
        }
    }
}

fn read(
    directory: RuntimeDirectory,
    skill: &str,
    placement: Placement,
    scanner: &Scanner<'_>,
) -> Result<ProjectSkill, Box<Diagnostic>> {
    let name = named(skill)?;
    if placement == Placement::ExternalSymlink {
        let message = "External project skill symlink was classified without reading its content";
        let diagnostic = Diagnostic::warning("ExternalProjectSkillNotScanned", message).at(skill);
        return Ok(ProjectSkill {
            description: String::new(),
            diagnostics: vec![diagnostic.of_skill(&name).of_target(directory.id())],
            invocation: Invocation::Auto,
            markdown_readable: false,
            name,
            path: skill.to_owned(),
            placement,
            runtime_dir_id: directory,
            skill_md_path: path::join(skill, &[MARKDOWN]),
            token_count: None,
            validation_status: Validation::Warning,
        });
    }
    let read = scanner.read(skill, name, true)?;
    Ok(ProjectSkill {
        description: read.description,
        diagnostics: read.diagnostics,
        invocation: if read.manifest.is_manual() {
            Invocation::Manual
        } else {
            Invocation::Auto
        },
        markdown_readable: true,
        name: read.name,
        path: read.path,
        placement,
        runtime_dir_id: directory,
        skill_md_path: read.skill_md_path,
        token_count: Some(read.token_count),
        validation_status: read.validation_status,
    })
}
