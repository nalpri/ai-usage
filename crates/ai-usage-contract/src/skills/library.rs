//! The library, what it is linked into, and what a reconciliation does to the links.

use std::collections::BTreeMap;

use ai_usage_skills::diagnostic::Severity;
use ai_usage_skills::library::Refusal;
use ai_usage_skills::markdown::{FieldKind, Validation};
use ai_usage_skills::name::SkillName;
use ai_usage_skills::projection::{ProjectionState, UnmanagedKind};
use ai_usage_skills::settings::{TargetKind, TargetScope};
use ai_usage_skills::state::SourceState;
use serde::{Serialize, Serializer};
use utoipa::openapi::schema::{ArrayBuilder, ObjectBuilder, OneOfBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::{SkillMarkdown, SkillsConfig, name, words};
use crate::choice::{Is, choice};
use crate::number::{Count, described_whole};

/// The library at one moment. Nothing but the settings is there without one.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillsSnapshot {
    pub config: SkillsConfig,
    /// Whether the settings name a library.
    pub configured: bool,
    /// What is wrong with the library as a whole, with a directory in it that is no Skill, and with the targets.
    #[schema(max_items = 4096)]
    pub diagnostics: Vec<SkillDiagnostic>,
    /// None so far.
    #[schema(max_items = 4096)]
    pub native_rule_findings: Vec<SkillDiagnostic>,
    /// Each Skill in each target.
    #[schema(max_items = 4096)]
    pub projections: Vec<SkillProjection>,
    /// By name.
    #[schema(max_items = 4096)]
    pub skills: Vec<LibrarySkill>,
    #[schema(value_type = SkillsState)]
    pub source_state: SourceState,
    pub summary: SkillsSummary,
    #[schema(max_items = 4096)]
    pub targets: Vec<SkillTarget>,
    /// What the targets have besides the Skills of the library.
    #[schema(max_items = 4096)]
    pub unmanaged_entries: Vec<UnmanagedSkillEntry>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillDiagnostic {
    /// Which rule it is about, in one word.
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_length = 4096)]
    pub path: Option<String>,
    pub severity: SkillSeverity,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = name)]
    pub skill_name: Option<SkillName>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = name)]
    pub target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub token_measurement: Option<SkillTokenMeasurement>,
}

words! {
    SkillSeverity of Severity {
        Info,
        Warning,
        Error,
    }
    /// The worst that is wrong with a Skill.
    SkillValidation of Validation {
        Valid,
        Warning,
        Invalid,
    }
    /// Who defines the field.
    SkillFieldKind of FieldKind {
        /// The specification of Skills.
        Standard,
        /// One of the programs that read them.
        KnownExtension,
        UnknownExtension,
    }
    /// How a Skill is in a target.
    SkillProjectionState of ProjectionState {
        Linked,
        Missing,
        /// A link to where nothing is.
        BrokenLink,
        /// A link to something else.
        WrongTarget,
        /// A file or a directory of somebody else.
        UnmanagedCopy,
        /// The Skill is not in use, and a program still finds it.
        DisabledExposed,
        /// The target is no directory.
        MissingTarget,
    }
    UnmanagedSkillState of UnmanagedKind {
        UnmanagedCopy,
        UnmanagedSymlink,
    }
    SkillTargetKind of TargetKind {
        /// A directory that several programs read.
        StandardInterop,
        Native,
        Custom,
    }
    SkillTargetScope of TargetScope {
        System,
        Project,
    }
    /// Why a `SKILL.md` stays as it is.
    SkillSaveRefusal of Refusal {
        /// It is not the one that was read.
        Conflict,
        /// The library has no such Skill.
        NotFound,
        TooLarge,
    }
}

/// About how many tokens there are, and from how many on that is said.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SkillTokenMeasurement {
    pub observed: Count,
    pub threshold: Count,
    #[schema(inline)]
    pub unit: TokenUnit,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum TokenUnit {
    Tokens,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LibrarySkill {
    /// Empty when the file says none.
    pub description: String,
    #[schema(max_items = 4096)]
    pub diagnostics: Vec<SkillDiagnostic>,
    /// Whether it is in use.
    pub enabled: bool,
    pub manifest: SkillManifest,
    /// The one of its directory.
    #[schema(schema_with = name)]
    pub name: SkillName,
    /// Its directory.
    #[schema(max_length = 4096)]
    pub path: String,
    #[schema(max_length = 4096)]
    pub skill_md_path: String,
    pub token_count: SkillTokenCount,
    pub validation_status: SkillValidation,
}

/// What the fields before the text of a `SKILL.md` say.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SkillManifest {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub description: Option<String>,
    #[schema(max_items = 4096)]
    pub fields: Vec<SkillField>,
    #[schema(inline)]
    pub markdown: LeftOut,
    /// It should be the name of the Skill.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
}

/// Stands for the text of a `SKILL.md`, which is no part of this answer.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LeftOut;

impl Serialize for LeftOut {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str("")
    }
}

impl PartialSchema for LeftOut {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .max_length(Some(0))
            .description(Some("Always empty. The text of a file is asked for by itself."))
            .into()
    }
}

impl ToSchema for LeftOut {}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SkillField {
    pub key: String,
    pub kind: SkillFieldKind,
    #[schema(inline)]
    pub value: SkillFieldValue,
}

/// What a field says.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum SkillFieldValue {
    Flag(bool),
    Text(String),
    Texts(Vec<String>),
}

impl PartialSchema for SkillFieldValue {
    fn schema() -> RefOr<Schema> {
        let text = || ObjectBuilder::new().schema_type(Type::String);
        OneOfBuilder::new()
            .item(ObjectBuilder::new().schema_type(Type::Boolean))
            .item(text())
            .item(ArrayBuilder::new().items(text()))
            .into()
    }
}

impl ToSchema for SkillFieldValue {}

/// About how many tokens a model reads.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillTokenCount {
    #[schema(inline)]
    pub approximate: Is<true>,
    /// Of the other files.
    pub references: Count,
    pub skill_md: Count,
    pub total: Count,
}

/// One Skill in one target.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillProjection {
    /// Where the link leads, or what is there instead of one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_length = 4096)]
    pub actual_path: Option<String>,
    #[schema(max_items = 4096)]
    pub diagnostics: Vec<SkillDiagnostic>,
    /// Where the link belongs.
    #[schema(max_length = 4096)]
    pub expected_path: String,
    #[schema(schema_with = name)]
    pub skill_name: SkillName,
    pub state: SkillProjectionState,
    #[schema(schema_with = name)]
    pub target_id: String,
    /// Missing when the target is no directory.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub target_identity: Option<SkillTargetIdentity>,
}

/// Which directory the target is behind its name.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillTargetIdentity {
    #[schema(max_length = 4096)]
    pub canonical_path: String,
    pub dev: String,
    pub ino: String,
}

/// What the library says of its Skills, by name. It writes itself, and is only described here.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillsState {
    /// One that is not named is in use.
    skill_enabled_by_name: BTreeMap<String, bool>,
    /// Where a Skill was taken from.
    #[schema(nullable = false)]
    skill_origin_by_name: Option<BTreeMap<String, String>>,
    #[schema(schema_with = described_whole::<1, 1>)]
    version: Count,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillsSummary {
    /// The ones in use.
    pub active_skill_count: Count,
    pub diagnostic_count: Count,
    pub healthy_projection_count: Count,
    pub skill_count: Count,
    pub target_count: Count,
    pub unhealthy_projection_count: Count,
    pub unmanaged_entry_count: Count,
}

/// A directory that a program reads Skills from.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SkillTarget {
    /// Whether it is in use.
    pub enabled: bool,
    #[schema(schema_with = name)]
    pub id: String,
    pub kind: SkillTargetKind,
    pub label: String,
    /// Nothing is there, or no directory.
    pub missing: bool,
    /// Somebody could look at it.
    pub observed: bool,
    #[schema(max_length = 4096)]
    pub path: String,
    pub scope: SkillTargetScope,
}

/// Something in a target that no Skill of the library stands for.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnmanagedSkillEntry {
    #[schema(max_length = 4096)]
    pub actual_path: String,
    #[schema(max_items = 4096)]
    pub diagnostics: Vec<SkillDiagnostic>,
    pub entry_name: SkillEntryName,
    #[schema(max_length = 4096)]
    pub expected_path: String,
    pub state: UnmanagedSkillState,
    #[schema(schema_with = name)]
    pub target_id: String,
}

/// The name of an entry of a directory. Any program may have put it there, so it need not be one that a Skill can have.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct SkillEntryName(String);

const MAX_ENTRY_NAME_UNITS: usize = 255;

impl SkillEntryName {
    pub fn new(text: String) -> Option<Self> {
        let is_shown = !text.contains(|character: char| character.is_control() || matches!(character, '/' | '\\'));
        let is_entry = !matches!(text.as_str(), "" | "." | "..");
        (is_shown && is_entry && text.encode_utf16().count() <= MAX_ENTRY_NAME_UNITS).then_some(Self(text))
    }
}

impl PartialSchema for SkillEntryName {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .min_length(Some(1))
            .max_length(Some(MAX_ENTRY_NAME_UNITS))
            .pattern(Some(r"^[^/\\]+$"))
            .description(Some(
                "The name of an entry of a directory, without a control character. It is never `.` or `..`.",
            ))
            .into()
    }
}

impl ToSchema for SkillEntryName {}

/// What a reconciliation does, and how the library is with it.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SkillsReconciliation {
    #[schema(max_items = 4096)]
    pub actions: Vec<SkillStep>,
    pub snapshot: SkillsSnapshot,
}

/// Declares the steps: a type for each, which has its name and members of its own.
macro_rules! steps {
    ($(
        $(#[$documentation:meta])*
        $value:literal => $variant:ident($name:ident of $kind:ident) { $($(#[$attribute:meta])* $member:ident: $type:ty),* $(,)? }
    )+) => {
        choice!(
            /// What a reconciliation does about one Skill in one target.
            SkillStep by "type" { $($value => $variant($name)),+ }
        );

        $(
            $(#[$documentation])*
            #[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            pub struct $name {
                /// The link, or where it belongs.
                #[schema(max_length = 4096)]
                pub path: String,
                #[schema(schema_with = name)]
                pub skill_name: SkillName,
                #[schema(schema_with = name)]
                pub target_id: String,
                #[serde(rename = "type")]
                #[schema(inline)]
                pub kind: $kind,
                $($(#[$attribute])* pub $member: $type,)*
            }

            #[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "kebab-case")]
            pub enum $kind {
                $variant,
            }
        )+
    };
}

steps! {
    /// Makes a link that is not there.
    "create-symlink" => CreateSymlink(CreateSkillLink of CreateSkillLinkType) {
        /// The Skill of the library.
        #[schema(max_length = 4096)]
        source_path: String,
        target_identity: SkillTargetIdentity,
    }
    /// Turns a link that leads elsewhere to the Skill.
    "repair-symlink" => RepairSymlink(RepairSkillLink of RepairSkillLinkType) {
        /// Where the link leads before.
        #[schema(max_length = 4096)]
        observed_source_path: String,
        #[schema(max_length = 4096)]
        source_path: String,
        target_identity: SkillTargetIdentity,
    }
    /// Takes away the link to a Skill that is not in use.
    "unlink-managed-symlink" => UnlinkManagedSymlink(UnlinkSkill of UnlinkSkillType) {
        #[schema(max_length = 4096)]
        observed_source_path: String,
        #[schema(max_length = 4096)]
        source_path: String,
        target_identity: SkillTargetIdentity,
    }
    /// Nothing, as only somebody else may change what is there.
    "refuse-unmanaged-mutation" => RefuseUnmanagedMutation(RefusedSkillStep of RefusedSkillStepType) {
        reason: String,
    }
    /// Nothing, as nothing is needed any more.
    "noop" => Noop(NeedlessSkillStep of NeedlessSkillStepType) {
        reason: String,
    }
}

/// How writing a `SKILL.md` ended: either `reason` is there, or both others are.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SkillMarkdownSave {
    /// The file as it is now.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    document: Option<SkillMarkdown>,
    /// Why the file stays as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    reason: Option<SkillSaveRefusal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    snapshot: Option<Box<SkillsSnapshot>>,
}

impl SkillMarkdownSave {
    pub fn saved(document: SkillMarkdown, snapshot: SkillsSnapshot) -> Self {
        Self {
            document: Some(document),
            reason: None,
            snapshot: Some(Box::new(snapshot)),
        }
    }

    pub const fn refused(reason: SkillSaveRefusal) -> Self {
        Self {
            document: None,
            reason: Some(reason),
            snapshot: None,
        }
    }
}
