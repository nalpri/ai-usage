//! The names and the groups that people gave their projects, as the current revision was published with them. The Rust
//! counterpart of `queryServedReportRevisionPortableConfig` of `packages/usage-store`.

use ai_usage_config::sections::project_aliases::ProjectAlias;
use ai_usage_config::sections::project_groups::{ProjectGroup, ProjectSelector};
use ai_usage_domain::json_output::stringify;
use ai_usage_store::StoreFailure;
use ai_usage_store::local_context::{LocalContext, local_context};
use ai_usage_store::served::ServedRevision;
use serde_json::Value;

use crate::support::stored::project_groups::refusal_of;
use crate::support::stored::{has_exactly, is_filled, is_list};

/// Two lists of JSON, each as it was written.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectSettings {
    pub(super) aliases: String,
    pub(super) groups: String,
}

impl Default for ProjectSettings {
    /// Of a machine that published nothing.
    fn default() -> Self {
        let [aliases, groups] = ["[]"; 2].map(str::to_owned);
        Self { aliases, groups }
    }
}

impl ProjectSettings {
    pub fn read(revision: &ServedRevision<'_>) -> Result<Self, StoreFailure> {
        Ok(Self::of(&context_of(revision)?))
    }

    pub(super) fn of(context: &LocalContext) -> Self {
        Self {
            aliases: member_of(context, "projectAliases"),
            groups: member_of(context, "projectGroupConfigs"),
        }
    }
}

/// The context of a revision when it keeps every rule.
pub(super) fn context_of(revision: &ServedRevision<'_>) -> Result<LocalContext, StoreFailure> {
    let context = local_context(revision)?;
    match refusal(&context) {
        Some(refusal) => Err(StoreFailure::corrupt(context.document.stored(&refusal))),
        None => Ok(context),
    }
}

/// A member of the context as it was written.
pub(super) fn member_of(context: &LocalContext, name: &str) -> String {
    let member = context.document.value().get(name).unwrap_or(&Value::Null);
    context.document.spelled(&stringify(member)).into_owned()
}

/// What is wrong with the context, if anything is.
fn refusal(context: &LocalContext) -> Option<String> {
    let said = |fault: &str| Some(format!("Served report local context {fault}"));
    let document = context.document.value();
    if !document.is_object() {
        return said("is invalid");
    }
    if !has_exactly(
        document,
        &["machine", "projectAliases", "projectGroupConfigs"],
        |_, _| true,
    ) {
        return said("contains unknown or missing fields");
    }
    let member = |name: &str| document.get(name).unwrap_or(&Value::Null);
    let machine = member("machine");
    if !has_exactly(machine, &["id", "label"], |name, value| match name {
        "id" => is_filled(value),
        _ => value.is_string(),
    }) {
        return said("contains an invalid machine");
    }
    let aliases = member("projectAliases");
    if !aliases.is_array() {
        return said("contains invalid project aliases");
    }
    if !is_list(aliases, is_alias) {
        return said("contains an invalid project alias");
    }
    if let Some(refusal) = refusal_of(member("projectGroupConfigs")) {
        return Some(refusal);
    }
    let is_named = |name: &str, text: &str| machine.get(name).and_then(Value::as_str) == Some(text);
    if is_named("id", &context.machine_id) && is_named("label", &context.machine_label) {
        return None;
    }
    said("machine identity is inconsistent")
}

fn is_alias(value: &Value) -> bool {
    has_exactly(value, &["match", "name"], |name, value| match name {
        "match" => is_list(value, is_filled),
        _ => is_filled(value),
    })
}

/// The aliases of a list that was judged.
pub(super) fn aliases_of(list: &Value) -> Vec<ProjectAlias> {
    let texts = |list: Option<&Value>| {
        let texts = list.and_then(Value::as_array).into_iter().flatten();
        texts.filter_map(Value::as_str).map(str::to_owned).collect()
    };
    let aliases = list.as_array().into_iter().flatten();
    aliases
        .map(|alias| ProjectAlias {
            matches: texts(alias.get("match")),
            name: text_of(alias, "name").unwrap_or_default(),
        })
        .collect()
}

/// The groups of a list that was judged, without the members that nobody knows.
pub(super) fn groups_of(list: &Value) -> Vec<ProjectGroup> {
    let selector = |source: &Value| ProjectSelector {
        git_remote: text_of(source, "gitRemote"),
        machine_id: text_of(source, "machineId"),
        project: text_of(source, "project"),
        source_path: text_of(source, "sourcePath"),
    };
    let groups = list.as_array().into_iter().flatten();
    groups
        .map(|group| {
            let sources = group.get("sources").and_then(Value::as_array).into_iter().flatten();
            ProjectGroup {
                id: text_of(group, "id").unwrap_or_default(),
                name: text_of(group, "name").unwrap_or_default(),
                sources: sources.map(selector).collect(),
            }
        })
        .collect()
}

fn text_of(holder: &Value, name: &str) -> Option<String> {
    holder.get(name)?.as_str().map(str::to_owned)
}
