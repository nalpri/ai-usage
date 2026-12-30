//! The Skills of a person: the library they keep them in, the directories that it is linked into, and the Skills that
//! projects have of their own.
//!
//! These answers name directories of this machine, because the pages say where a Skill is and what a link leads to.
//! Lengths are counted in UTF-16 units, unless bytes are named.

mod library;
mod observations;
mod project;
mod request;
mod settings;

use ai_usage_skills::digest::Digest;
use ai_usage_skills::name::SkillName;
use serde::Serialize;
use utoipa::openapi::schema::{ArrayBuilder, ObjectBuilder, Type};
use utoipa::openapi::{Ref, RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

pub use self::library::*;
pub use self::observations::*;
pub use self::project::*;
pub use self::request::*;
pub use self::settings::*;
use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::EmptyRequest;

/// No answer lists more of anything than this.
const MAX_ITEMS: usize = 4096;
const MAX_PATH_UNITS: usize = 4096;
/// A `SKILL.md` that is longer is not read whole anywhere.
const MAX_MARKDOWN_BYTES: usize = 256 * 1024;
const MAX_PROJECT_MARKDOWN_BYTES: usize = 64 * 1024;
/// The JSON of what one answer holds of the library.
pub const MAX_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;
/// The JSON of one `SKILL.md`, whether it is read or written.
pub const MAX_DOCUMENT_BYTES: usize = 320 * 1024;
const MAX_RESULT_BYTES: usize = 10 * 1024 * 1024;

/// The operations of the pages for the Skills fail alike, and do not tell why.
const FAMILIES: &[(Family, u16)] = &[
    (Family::ForbiddenDemo, 403),
    (Family::InvalidInput, 400),
    (Family::SkillsConflict, 409),
    (Family::Unavailable, 503),
];

/// What this machine has seen of each Skill and what its installation tells us about that evidence.
#[derive(Clone, Copy, Debug)]
pub struct Observations;

impl Operation for Observations {
    const ID: &'static str = "skills.observations";
    const SUMMARY: &'static str = "The evidence of use of each Skill on this machine, and the verdict it supports.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = 2 * 1024 * 1024;

    type Request = EmptyRequest;
    type Answer = SkillObservations;
}

/// The library and its links.
#[derive(Clone, Copy, Debug)]
pub struct Snapshot;

impl Operation for Snapshot {
    const ID: &'static str = "skills.snapshot";
    const SUMMARY: &'static str =
        "The library of Skills, the directories that it is linked into, and what is wrong with them.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_SNAPSHOT_BYTES;

    type Request = EmptyRequest;
    type Answer = SkillsSnapshot;
}

/// The same, for a person who asks to look again.
#[derive(Clone, Copy, Debug)]
pub struct RefreshSnapshot;

impl Operation for RefreshSnapshot {
    const ID: &'static str = "skills.refreshSnapshot";
    const SUMMARY: &'static str = "The library of Skills and its links, looked at again.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_SNAPSHOT_BYTES;

    type Request = EmptyRequest;
    type Answer = SkillsSnapshot;
}

/// What [`ReconcileAll`] would do.
#[derive(Clone, Copy, Debug)]
pub struct PreviewReconcileAll;

impl Operation for PreviewReconcileAll {
    const ID: &'static str = "skills.previewReconcileAll";
    const SUMMARY: &'static str = "What a reconciliation of all Skills would do now. Nothing is done.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_RESULT_BYTES;

    type Request = EmptyRequest;
    type Answer = SkillsReconciliation;
}

/// Brings the links into the targets, for each Skill in use.
#[derive(Clone, Copy, Debug)]
pub struct ReconcileAll;

impl Operation for ReconcileAll {
    const ID: &'static str = "skills.reconcileAll";
    const SUMMARY: &'static str = "Links the Skills that are in use into the targets that are in use, and says what it did. What somebody else \
         put there stays.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_RESULT_BYTES;

    type Request = EmptyRequest;
    type Answer = SkillsReconciliation;
}

/// The same for one Skill, whose links go when it is not in use.
#[derive(Clone, Copy, Debug)]
pub struct ReconcileOne;

impl Operation for ReconcileOne {
    const ID: &'static str = "skills.reconcileOne";
    const SUMMARY: &'static str =
        "Links one Skill into the targets that are in use, or takes its links away when it is not in use itself.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_RESULT_BYTES;

    type Request = SkillRequest;
    type Answer = SkillsReconciliation;
}

/// Takes a Skill into use or out of it, in all targets at once.
#[derive(Clone, Copy, Debug)]
pub struct ToggleProjection;

impl Operation for ToggleProjection {
    const ID: &'static str = "skills.toggleProjection";
    const SUMMARY: &'static str =
        "Takes a Skill out of use with its links, or into use again. The links only come back with a reconciliation.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_RESULT_BYTES;

    type Request = SkillToggle;
    type Answer = SkillsReconciliation;
}

/// Makes the directory of a target.
#[derive(Clone, Copy, Debug)]
pub struct CreateTargetDirectory;

impl Operation for CreateTargetDirectory {
    const ID: &'static str = "skills.createTargetDirectory";
    const SUMMARY: &'static str =
        "Makes the directory of a target of the settings. No link is followed on the way to it.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_SNAPSHOT_BYTES;

    type Request = SkillTargetRequest;
    type Answer = SkillsSnapshot;
}

/// Replaces the settings of the Skills.
#[derive(Clone, Copy, Debug)]
pub struct SaveConfig;

impl Operation for SaveConfig {
    const ID: &'static str = "skills.saveConfig";
    const SUMMARY: &'static str =
        "Replaces the settings of the Skills in the configuration of the home, and says how the Skills are with them.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_SNAPSHOT_BYTES;

    type Request = NewSkillsConfig;
    type Answer = SkillsSnapshot;
}

/// The `SKILL.md` of a Skill of the library.
#[derive(Clone, Copy, Debug)]
pub struct ManagedMarkdown;

impl Operation for ManagedMarkdown {
    const ID: &'static str = "skills.managedMarkdown";
    const SUMMARY: &'static str =
        "The SKILL.md of a Skill of the library, with the digest that a later change of it has to name.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_DOCUMENT_BYTES;

    type Request = SkillRequest;
    type Answer = SkillMarkdown;
}

/// Writes the `SKILL.md` of a Skill of the library.
#[derive(Clone, Copy, Debug)]
pub struct SaveManagedMarkdown;

impl Operation for SaveManagedMarkdown {
    const ID: &'static str = "skills.saveManagedMarkdown";
    const SUMMARY: &'static str = "Writes the SKILL.md of a Skill of the library, or says why it stays as it is: somebody may have changed it \
         since it was read.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_RESULT_BYTES;

    type Request = NewSkillMarkdown;
    type Answer = SkillMarkdownSave;
}

/// The Skills of the projects.
#[derive(Clone, Copy, Debug)]
pub struct ProjectInventories;

impl Operation for ProjectInventories {
    const ID: &'static str = "skills.projectInventories";
    const SUMMARY: &'static str =
        "The Skills that projects have of their own, for each project that the settings name or that has Sessions.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_SNAPSHOT_BYTES;

    type Request = EmptyRequest;
    type Answer = ProjectSkillInventories;
}

/// The `SKILL.md` of a Skill of a project.
#[derive(Clone, Copy, Debug)]
pub struct ProjectMarkdown;

impl Operation for ProjectMarkdown {
    const ID: &'static str = "skills.projectMarkdown";
    const SUMMARY: &'static str = "The SKILL.md of a Skill of one of those projects, or how it begins when it is long.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = 96 * 1024;

    type Request = ProjectSkillRequest;
    type Answer = ProjectSkillMarkdown;
}

/// The projects that may have Skills of their own.
#[derive(Clone, Copy, Debug)]
pub struct KnownProjectPaths;

impl Operation for KnownProjectPaths {
    const ID: &'static str = "skills.knownProjectPaths";
    const SUMMARY: &'static str =
        "The projects of this machine that have Sessions and are still there, the one with the most Sessions first.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = FAMILIES;
    const MAXIMUM_ANSWER_BYTES: usize = MAX_SNAPSHOT_BYTES;

    type Request = EmptyRequest;
    type Answer = KnownSkillProjects;
}

/// Declares words of the Skills, which the wire has in lower case with dashes. One that is new to the Skills does not
/// compile here.
macro_rules! words {
    ($($(#[$documentation:meta])* $name:ident of $source:ident {
        $($(#[$variant_documentation:meta])* $variant:ident),+ $(,)?
    })+) => {$(
        $(#[$documentation])*
        #[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
        #[serde(rename_all = "kebab-case")]
        pub enum $name {
            $($(#[$variant_documentation])* $variant),+
        }

        impl From<$source> for $name {
            fn from(word: $source) -> Self {
                match word {
                    $($source::$variant => Self::$variant),+
                }
            }
        }
    )+};
}
use words;

/// Lower-case words of letters and digits with one dash between them: the name of a Skill, and the id of a target.
const NAME: &str = "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$";
const DIGEST: &str = "^[a-f0-9]{64}$";

fn name() -> ObjectBuilder {
    ObjectBuilder::new().schema_type(Type::String).pattern(Some(NAME))
}

/// The SHA-256 of a file.
fn digest() -> ObjectBuilder {
    ObjectBuilder::new().schema_type(Type::String).pattern(Some(DIGEST))
}

/// A list as an answer, which has a name in the description as any answer.
fn list_of<T: ToSchema>() -> RefOr<Schema> {
    ArrayBuilder::new()
        .items(Ref::from_schema_name(T::name()))
        .max_items(Some(MAX_ITEMS))
        .into()
}

/// A text that is counted in bytes of UTF-8, of which it has no more than `BYTES`.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct BytesOf<const BYTES: usize>(String);

impl<const BYTES: usize> BytesOf<BYTES> {
    pub fn new(text: String) -> Option<Self> {
        (text.len() <= BYTES).then_some(Self(text))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<const BYTES: usize> PartialSchema for BytesOf<BYTES> {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .max_length(Some(BYTES))
            .description(Some(format!("At most {BYTES} bytes of UTF-8.")))
            .into()
    }
}

impl<const BYTES: usize> ToSchema for BytesOf<BYTES> {}

// The derived descriptions take the number for a type when it stands in a field.
pub type LibraryText = BytesOf<MAX_MARKDOWN_BYTES>;
pub type ProjectText = BytesOf<MAX_PROJECT_MARKDOWN_BYTES>;

/// The `SKILL.md` of a Skill of the library.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillMarkdown {
    #[schema(inline)]
    pub content: LibraryText,
    #[schema(max_length = 4096)]
    pub path: String,
    /// Of the bytes of the file, which are not all in the content when they are no text.
    #[schema(schema_with = digest)]
    pub sha256: Digest,
    #[schema(schema_with = name)]
    pub skill_name: SkillName,
}
