//! The settings of the Skills, as the configuration of the home has them.

use std::collections::BTreeMap;

use serde_json::{Map, Value};
use utoipa::openapi::schema::{Array, ArrayBuilder, ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::{MAX_ITEMS, MAX_PATH_UNITS, SkillTargetKind, SkillTargetScope};
use crate::answer::to_json;

const MAX_BYTES: usize = 512 * 1024;

/// The settings of the Skills. They stay the JSON that they are written in.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(transparent)]
pub struct SkillsConfig(Map<String, Value>);

impl SkillsConfig {
    /// `settings` are what their owner made of them, so each member is of the described type. `None` when they are more than
    /// a page may send, or be sent.
    pub fn new(settings: Map<String, Value>) -> Option<Self> {
        is_bounded(&settings).then_some(Self(settings))
    }

    pub fn into_settings(self) -> Map<String, Value> {
        self.0
    }
}

fn is_bounded(settings: &Map<String, Value>) -> bool {
    let entries_of = |name: &str| settings.get(name).and_then(Value::as_object);
    let is_small = |name: &str| entries_of(name).is_none_or(|entries| entries.len() <= MAX_ITEMS);
    let each = |name: &str| entries_of(name).into_iter().flat_map(Map::values);
    let project_paths = settings.get("projectPaths");
    let lists = each("connectors").map(|connector| connector.get("consumesTargets"));
    let mut lists = lists.chain([project_paths, settings.get("ignoredTargetFindings")]);
    let paths = each("targets").map(|target| target.get("path"));
    let paths = paths.chain([settings.get("projectsRootPath"), settings.get("sourceRepoPath")]);
    is_small("targets")
        && is_small("connectors")
        && lists.all(|list| items_of(list).len() <= MAX_ITEMS)
        && paths.flatten().chain(items_of(project_paths)).all(is_short)
        && to_json(settings, MAX_BYTES).is_ok()
}

fn items_of(list: Option<&Value>) -> &[Value] {
    list.and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn is_short(path: &Value) -> bool {
    let units = path.as_str().map(|path| path.encode_utf16().count());
    units.is_none_or(|units| units <= MAX_PATH_UNITS)
}

impl PartialSchema for SkillsConfig {
    fn schema() -> RefOr<Schema> {
        Members::schema()
    }
}

impl ToSchema for SkillsConfig {
    fn schemas(schemas: &mut Vec<(String, RefOr<Schema>)>) {
        Members::schemas(schemas);
    }
}

/// The settings of the Skills, in at most 512 KiB of JSON. A page sends all of them: one that it leaves out is gone then.
#[derive(serde::Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Members {
    /// Programs that use Skills, by id.
    #[schema(nullable = false)]
    connectors: Option<BTreeMap<String, SkillConnector>>,
    #[schema(nullable = false, max_items = 4096)]
    ignored_target_findings: Option<Vec<String>>,
    /// The projects whose Skills are shown, besides those that have Sessions.
    #[schema(schema_with = paths)]
    project_paths: Option<Vec<String>>,
    #[schema(nullable = false, min_length = 1, max_length = 4096)]
    projects_root_path: Option<String>,
    /// The repository of the library, which is its directory `skills`.
    #[schema(nullable = false, min_length = 1, max_length = 4096)]
    source_repo_path: Option<String>,
    /// By id. Without any, the directories of the programs that are known to read Skills.
    #[schema(nullable = false)]
    targets: Option<BTreeMap<String, SkillTargetSettings>>,
    #[schema(nullable = false)]
    token_thresholds: Option<SkillTokenThresholds>,
}

fn paths() -> Array {
    let path = ObjectBuilder::new()
        .schema_type(Type::String)
        .min_length(Some(1))
        .max_length(Some(MAX_PATH_UNITS));
    ArrayBuilder::new().items(path).max_items(Some(MAX_ITEMS)).build()
}

#[derive(serde::Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillConnector {
    /// The ids of the targets that it uses them from.
    #[schema(max_items = 4096)]
    consumes_targets: Vec<String>,
    enabled: bool,
}

/// A directory that the library is linked into.
#[derive(serde::Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SkillTargetSettings {
    enabled: bool,
    kind: SkillTargetKind,
    #[schema(min_length = 1, max_length = 4096)]
    path: String,
    scope: SkillTargetScope,
}

/// How many tokens there may be before that is said.
#[derive(serde::Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillTokenThresholds {
    /// In each file besides the `SKILL.md`.
    reference_file: SkillTokenThreshold,
    skill_md: SkillTokenThreshold,
    /// In all files of a Skill together.
    total_skill: SkillTokenThreshold,
}

#[derive(serde::Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SkillTokenThreshold {
    #[schema(schema_with = more_than_none)]
    high: f64,
    #[schema(schema_with = more_than_none)]
    warn: f64,
}

fn more_than_none() -> ObjectBuilder {
    ObjectBuilder::new()
        .schema_type(Type::Number)
        .exclusive_minimum(Some(0))
}
