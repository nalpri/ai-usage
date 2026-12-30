//! What the pages ask of the Skills.

use ai_usage_domain::json_input::is_out_of_range;
use ai_usage_skills::digest::Digest;
use ai_usage_skills::name::SkillName;
use ai_usage_skills::project::RuntimeDirectory;
use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::openapi::{Ref, RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::{
    DIGEST, LibraryText, MAX_DOCUMENT_BYTES, MAX_MARKDOWN_BYTES, MAX_PATH_UNITS, NAME, SkillRuntimeDirectory,
    SkillsConfig, digest, name,
};
use crate::answer::to_json;
use crate::reader::Reader;
use crate::request::{Issue, Request};
use crate::text::trimmed;

/// What is said of a request with a number that JavaScript reads as an infinity, wherever that is.
const NO_JSON: &str =
    "Expected a finite, acyclic JSON value without files, streams, dates, class instances, or accessors.";

/// One Skill of the library.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillRequest {
    #[schema(schema_with = name)]
    pub skill_name: SkillName,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillToggle {
    /// Whether the Skill is to be in use.
    pub enabled: bool,
    #[schema(schema_with = name)]
    pub skill_name: SkillName,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillTargetRequest {
    #[schema(schema_with = name)]
    pub target_id: String,
}

/// A new text for the `SKILL.md` of a Skill, in at most 320 KiB of JSON.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewSkillMarkdown {
    /// Of the file that the person started from. Another one is not replaced.
    #[schema(schema_with = digest)]
    pub base_sha256: Digest,
    #[schema(inline)]
    pub content: LibraryText,
    #[schema(schema_with = name)]
    pub skill_name: SkillName,
}

/// One Skill of a project.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectSkillRequest {
    /// The path of a project that `skills.projectInventories` has. The spaces around it do not count.
    #[schema(min_length = 1, max_length = 4096)]
    pub project_path: String,
    #[schema(value_type = SkillRuntimeDirectory)]
    pub runtime_dir_id: RuntimeDirectory,
    #[schema(schema_with = name)]
    pub skill_name: SkillName,
}

/// The settings that a page wants, which nobody has read yet. What is not described of them is dropped.
#[derive(Clone, Debug, PartialEq)]
pub struct NewSkillsConfig(pub Map<String, Value>);

impl NewSkillsConfig {
    /// All that is said of settings that cannot be used, whatever is wrong with them.
    pub fn refusal() -> Vec<Issue> {
        vec![Issue::of_whole(Self::NO_OBJECT)]
    }
}

impl PartialSchema for NewSkillsConfig {
    fn schema() -> RefOr<Schema> {
        // The generated clients only know closed objects, so words have to say that this one is open.
        Ref::builder()
            .ref_location_from_schema_name(SkillsConfig::name())
            .description(Some(
                "The settings to save. A member that is not described is left out, at any depth, and is no reason to refuse them.",
            ))
            .into()
    }
}

impl ToSchema for NewSkillsConfig {
    fn schemas(schemas: &mut Vec<(String, RefOr<Schema>)>) {
        schemas.push((SkillsConfig::name().into_owned(), SkillsConfig::schema()));
        SkillsConfig::schemas(schemas);
    }
}

impl Request for NewSkillsConfig {
    const NO_OBJECT: &'static str = "Expected an exact bounded Skills config.";

    /// The crate of the settings says what is right, and this one cannot ask it.
    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        finite(members).map(Self)
    }
}

impl Request for SkillRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        read(members, &["skillName"], |reader, members| {
            let skill_name = reader.member(members, "skillName", skill_name)?;
            Some(Self { skill_name })
        })
    }
}

impl Request for SkillToggle {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        read(members, &["enabled", "skillName"], |reader, members| {
            let enabled = reader.member(members, "enabled", |reader, value| {
                value.as_bool().or_else(|| reader.refuse("boolean"))
            });
            let skill_name = reader.member(members, "skillName", skill_name);
            Some(Self {
                enabled: enabled?,
                skill_name: skill_name?,
            })
        })
    }
}

impl Request for SkillTargetRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        read(members, &["targetId"], |reader, members| {
            // An id is written as the name of a Skill is.
            let target_id = reader.member(members, "targetId", skill_name)?;
            Some(Self {
                target_id: target_id.as_str().to_owned(),
            })
        })
    }
}

impl Request for NewSkillMarkdown {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let markdown = read(members, &["baseSha256", "content", "skillName"], |reader, members| {
            let base_sha256 = reader.member(members, "baseSha256", |reader, value| {
                let text = reader.text(value)?;
                Digest::parse(&text).or_else(|| reader.refuse(&matching(DIGEST)))
            });
            let content = reader.member(members, "content", |reader, value| {
                let text = reader.text(value)?;
                let expected = || format!("a string of at most {MAX_MARKDOWN_BYTES} UTF-8 bytes");
                LibraryText::new(text).or_else(|| reader.refuse(&expected()))
            });
            let skill_name = reader.member(members, "skillName", skill_name);
            Some(Self {
                base_sha256: base_sha256?,
                content: content?,
                skill_name: skill_name?,
            })
        })?;
        if to_json(&markdown, MAX_DOCUMENT_BYTES).is_err() {
            return Err(vec![Issue::of_whole(
                "Managed Skills markdown input exceeds its byte budget.",
            )]);
        }
        Ok(markdown)
    }
}

impl Request for ProjectSkillRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        read(
            members,
            &["projectPath", "runtimeDirId", "skillName"],
            |reader, members| {
                let project_path = reader.member(members, "projectPath", |reader, value| {
                    let text = reader.text(value)?;
                    reader.bounded_text(trimmed(&text).into(), 1, MAX_PATH_UNITS)
                });
                let runtime_dir_id = reader.member(members, "runtimeDirId", |reader, value| {
                    let directory = RuntimeDirectory::ALL
                        .into_iter()
                        .find(|directory| value == directory.id());
                    directory.or_else(|| reader.refuse(r#""claude-project" | "agents-project""#))
                });
                let skill_name = reader.member(members, "skillName", skill_name);
                Some(Self {
                    project_path: project_path?,
                    runtime_dir_id: runtime_dir_id?,
                    skill_name: skill_name?,
                })
            },
        )
    }
}

/// Reads the members with these `names`, of which `of` has to look at each one before it gives up.
fn read<T>(
    members: Map<String, Value>,
    names: &[&str],
    of: impl FnOnce(&mut Reader, &mut Map<String, Value>) -> Option<T>,
) -> Result<T, Vec<Issue>> {
    let mut members = finite(members)?;
    let mut reader = Reader::default();
    reader.known(&members, names);
    let read = of(&mut reader, &mut members);
    reader.finish(read)
}

fn finite(members: Map<String, Value>) -> Result<Map<String, Value>, Vec<Issue>> {
    if members.values().all(is_finite) {
        return Ok(members);
    }
    Err(vec![Issue::of_whole(NO_JSON)])
}

fn is_finite(value: &Value) -> bool {
    match value {
        Value::Array(entries) => entries.iter().all(is_finite),
        Value::Object(members) => !is_out_of_range(value) && members.values().all(is_finite),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => true,
    }
}

fn skill_name(reader: &mut Reader, value: Value) -> Option<SkillName> {
    let text = reader.text(value)?;
    SkillName::parse(&text).ok().or_else(|| reader.refuse(&matching(NAME)))
}

fn matching(pattern: &str) -> String {
    format!("a string matching the RegExp {pattern}")
}
