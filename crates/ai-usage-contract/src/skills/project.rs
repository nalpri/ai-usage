//! The projects of this machine, and the Skills that they have of their own.

use ai_usage_skills::name::SkillName;
use ai_usage_skills::project::{Invocation, Placement, RuntimeDirectory};
use serde::Serialize;
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::{ProjectText, SkillDiagnostic, SkillTokenCount, SkillValidation, list_of, name, words};
use crate::number::Count;

/// Declares an answer that is a list.
macro_rules! lists {
    ($($(#[$documentation:meta])* $name:ident of $item:ty;)+) => {$(
        $(#[$documentation])*
        #[derive(Clone, Debug, PartialEq, Serialize)]
        #[serde(transparent)]
        pub struct $name(pub Vec<$item>);

        impl PartialSchema for $name {
            fn schema() -> RefOr<Schema> {
                list_of::<$item>()
            }
        }

        impl ToSchema for $name {
            fn schemas(schemas: &mut Vec<(String, RefOr<Schema>)>) {
                schemas.push((<$item>::name().into_owned(), <$item>::schema()));
                <$item>::schemas(schemas);
            }
        }
    )+};
}

lists! {
    /// The project with the most Sessions first, then by label. Each is there once.
    KnownSkillProjects of KnownSkillProject;
    /// The projects of the settings first, in their order.
    ProjectSkillInventories of ProjectSkillInventory;
}

/// A project that has Sessions on this machine.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KnownSkillProject {
    /// Without the name of the machine.
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub machine_label: Option<String>,
    #[schema(max_length = 4096)]
    pub path: String,
    pub project: String,
    pub sessions: Count,
}

/// The Skills of one project. One that is not there has none.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectSkillInventory {
    #[schema(max_items = 4096)]
    pub diagnostics: Vec<SkillDiagnostic>,
    #[schema(max_items = 4096)]
    pub observations: Vec<ProjectSkill>,
    #[schema(max_length = 4096)]
    pub project_path: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectSkill {
    pub description: String,
    #[schema(max_items = 4096)]
    pub diagnostics: Vec<SkillDiagnostic>,
    pub invocation: SkillInvocation,
    /// Whether `skills.projectMarkdown` shows it.
    pub markdown_readable: bool,
    #[schema(schema_with = name)]
    pub name: SkillName,
    #[schema(max_length = 4096)]
    pub path: String,
    pub placement: SkillPlacement,
    pub runtime_dir_id: SkillRuntimeDirectory,
    #[schema(max_length = 4096)]
    pub skill_md_path: String,
    /// Missing for one that is not read.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub token_count: Option<SkillTokenCount>,
    pub validation_status: SkillValidation,
}

words! {
    /// Who may start a Skill.
    SkillInvocation of Invocation {
        /// A model too.
        Auto,
        /// Only a person.
        Manual,
    }
    /// Where a Skill of a project is.
    SkillPlacement of Placement {
        OwnedDirectory,
        /// A link into the library.
        SymlinkToSource,
        /// A link within the project.
        ProjectSymlink,
        /// A link to somewhere else. What is there is not read.
        ExternalSymlink,
    }
    /// A directory that a project has its Skills in.
    SkillRuntimeDirectory of RuntimeDirectory {
        /// `.claude/skills`
        ClaudeProject,
        /// `.agents/skills`
        AgentsProject,
    }
}

/// The `SKILL.md` of a Skill of a project.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectSkillMarkdown {
    #[schema(inline)]
    pub content: ProjectText,
    #[schema(max_length = 4096)]
    pub path: String,
    #[schema(schema_with = name)]
    pub skill_name: SkillName,
    /// Whether the file goes on.
    pub truncated: bool,
}
