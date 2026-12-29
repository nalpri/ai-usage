//! The projects that the user made out of several places.

use std::collections::HashSet;
use std::hash::Hash;

use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use crate::answer::to_json;
use crate::choice::Is;
use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::text::Revision;

const COMMAND: &str = "replace-project-groups-by-reference";
const MAX_GROUPS: usize = 256;
const MAX_TEXT_UNITS: usize = 240;
/// The engine takes no longer command.
const MAX_REQUEST_BYTES: usize = 68 * 1024;

/// Replaces all project groups. The engine does it, in the configuration of the home.
#[derive(Clone, Copy, Debug)]
pub struct Save;

impl Operation for Save {
    const ID: &'static str = "projectGroup.save";
    const SUMMARY: &'static str =
        "Replaces all project groups, unless they changed since the report that they were read from.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::Conflict, 500),
        (Family::EngineUnavailable, 500),
        (Family::Forbidden, 500),
        (Family::ForbiddenDemo, 500),
        (Family::InvalidInput, 500),
    ];

    type Request = ProjectGroupsRequest;
    type Answer = SavedProjectGroups;
}

/// All groups there are to be, in at most 68 KiB of JSON.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectGroupsRequest {
    #[schema(inline)]
    pub command: ProjectGroupsCommand,
    /// No two of them have the same id.
    #[schema(max_items = 256)]
    pub project_groups: Vec<NewProjectGroup>,
    /// The report that the groups and the places were read from.
    pub revision: Revision,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectGroupsCommand {
    ReplaceProjectGroupsByReference,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewProjectGroup {
    /// The engine takes no more than 240 bytes of UTF-8.
    #[schema(min_length = 1, max_length = 240)]
    pub id: String,
    /// The engine takes no more than 240 bytes of UTF-8.
    #[schema(min_length = 1, max_length = 240)]
    pub name: String,
    /// Each is there once.
    #[schema(min_items = 1)]
    pub sources: Vec<ProjectSourceReference>,
}

/// What a page calls a selector.
#[derive(Clone, Debug, Eq, Hash, PartialEq, Serialize)]
#[serde(transparent)]
pub struct ProjectSourceReference(String);

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SavedProjectGroups {
    #[schema(inline)]
    pub accepted: Is<true>,
}

impl Request for ProjectGroupsRequest {
    const NO_OBJECT: &'static str = "Invalid project group command.";

    /// Whatever is wrong, there is one thing to say of it.
    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        Self::read(members)
            .filter(|request| to_json(request, MAX_REQUEST_BYTES).is_ok())
            .ok_or_else(|| vec![Issue::of_whole(Self::NO_OBJECT)])
    }
}

impl ProjectGroupsRequest {
    fn read(members: Map<String, Value>) -> Option<Self> {
        let [command, project_groups, revision] = exactly(members, ["command", "projectGroups", "revision"])?;
        let project_groups = entries(project_groups, NewProjectGroup::read)?;
        let is_right = command == COMMAND
            && project_groups.len() <= MAX_GROUPS
            && is_each_there_once(project_groups.iter().map(|group| &group.id));
        is_right.then_some(Self {
            command: ProjectGroupsCommand::ReplaceProjectGroupsByReference,
            project_groups,
            revision: Revision::parse(revision.as_str()?)?,
        })
    }
}

impl NewProjectGroup {
    fn read(value: Value) -> Option<Self> {
        let Value::Object(members) = value else {
            return None;
        };
        let [id, name, sources] = exactly(members, ["id", "name", "sources"])?;
        let sources = entries(sources, ProjectSourceReference::read)?;
        let is_right = !sources.is_empty() && is_each_there_once(&sources);
        is_right.then_some(Self {
            id: short_text(id)?,
            name: short_text(name)?,
            sources,
        })
    }
}

impl ProjectSourceReference {
    fn read(value: Value) -> Option<Self> {
        let Value::String(text) = value else {
            return None;
        };
        let digest = text.strip_prefix("project-source:")?;
        let is_digit = |byte: u8| matches!(byte, b'0'..=b'9' | b'a'..=b'f');
        (digest.len() == 64 && digest.bytes().all(is_digit)).then_some(Self(text))
    }
}

impl PartialSchema for ProjectSourceReference {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .pattern(Some("^project-source:[a-f0-9]{64}$"))
            .description(Some(
                "Stands for a selector, so that a page sends no path: the SHA-256 of the JSON list of its `machineId`, its \
                 `sourcePath`, its `project` in lower case and its `gitRemote`, with an empty text for each that it does \
                 not have. The selector is one of a configured group, or that of a source in the report, which has its \
                 `project` only without a `sourcePath`.",
            ))
            .into()
    }
}

impl ToSchema for ProjectSourceReference {}

/// The values of an object that has these members and no others.
fn exactly<const COUNT: usize>(mut members: Map<String, Value>, names: [&str; COUNT]) -> Option<[Value; COUNT]> {
    let is_exact = members.len() == COUNT && names.iter().all(|name| members.contains_key(*name));
    is_exact.then(|| names.map(|name| members.remove(name).unwrap_or_default()))
}

fn entries<T>(value: Value, read: impl FnMut(Value) -> Option<T>) -> Option<Vec<T>> {
    let Value::Array(values) = value else {
        return None;
    };
    values.into_iter().map(read).collect()
}

fn short_text(value: Value) -> Option<String> {
    let Value::String(text) = value else {
        return None;
    };
    (1..=MAX_TEXT_UNITS)
        .contains(&text.encode_utf16().count())
        .then_some(text)
}

fn is_each_there_once<T: Eq + Hash>(items: impl IntoIterator<Item = T>) -> bool {
    let mut seen = HashSet::new();
    items.into_iter().all(|item| seen.insert(item))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn reference(digit: &str) -> String {
        format!("project-source:{}", digit.repeat(64))
    }

    fn saving(groups: &Value) -> Value {
        json!({ "command": COMMAND, "projectGroups": groups, "revision": "revision-1" })
    }

    /// The JSON of a request is the command that the engine is sent.
    #[test]
    fn groups_are_read_as_they_were_sent() {
        let of = |id: &str, sources: &[String]| json!({ "id": id, "name": "The garden", "sources": sources });
        let long = "🚀".repeat(120);
        for groups in [
            json!([]),
            json!([
                of("one", &[reference("a"), reference("0")]),
                of("One", &[reference("a")])
            ]),
            json!([of(&long, &[reference("f")])]),
        ] {
            let request = ProjectGroupsRequest::decode(saving(&groups)).unwrap();
            assert_eq!(serde_json::to_value(request).unwrap(), saving(&groups));
        }
    }

    /// `tests/golden/settings-commands.js` of the web server asks the TypeScript application about many more.
    #[test]
    fn whatever_is_wrong_with_groups_is_told_in_one_way() {
        let group = json!({ "id": "one", "name": "One", "sources": [reference("a")] });
        let with = |member: &str, value: Value| {
            let mut group = group.clone();
            group[member] = value;
            saving(&json!([group]))
        };
        let mut without_revision = saving(&json!([]));
        without_revision["revision"].take();
        for request in [
            json!(null),
            json!([COMMAND, [], "revision-1"]),
            without_revision,
            saving(&json!([["one", "One", [reference("a")]]])),
            saving(&json!([group, group])),
            with("id", json!("")),
            with("name", json!(format!("{}.", "🚀".repeat(120)))),
            with("sources", json!([])),
            with("sources", json!([reference("a"), reference("a")])),
            with("sources", json!([reference("A")])),
            with("later", json!(1)),
        ] {
            let refused = ProjectGroupsRequest::decode(request.clone()).unwrap_err();
            assert_eq!(
                refused,
                [Issue::of_whole("Invalid project group command.")],
                "{request}"
            );
        }
    }
}
