//! The projects people put together from several places. No Session may belong to two of them.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value;

use crate::field::{Field, InvalidField, Parsed, read};

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ProjectGroup {
    pub id: String,
    pub name: String,
    pub sources: Vec<ProjectSelector>,
}

/// Which value of a list of groups cannot be used. The list comes from no file, so there is none to repair.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("Invalid project groups at {0}")]
pub struct InvalidProjectGroups(String);

impl ProjectGroup {
    /// Reads a list from elsewhere, such as a published report, by the rules of the configuration files.
    pub fn read_all(groups: &Value) -> Result<Vec<Self>, InvalidProjectGroups> {
        parse(&Field::new("projectGroups", groups)).map_err(|InvalidField(place)| InvalidProjectGroups(place))
    }
}

/// Where Sessions of a group come from. Each member that is there has to match, and at least one is there.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSelector {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_remote: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    /// Compared without regard to case.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
}

impl ProjectSelector {
    /// Whether one Session can match both.
    pub fn overlaps(&self, other: &Self) -> bool {
        let lower_case = |project: &Option<String>| project.as_deref().map(str::to_lowercase);
        !(differ(&self.git_remote, &other.git_remote)
            || differ(&self.machine_id, &other.machine_id)
            || differ(&lower_case(&self.project), &lower_case(&other.project))
            || differ(&self.source_path, &other.source_path))
    }
}

fn differ(left: &Option<String>, right: &Option<String>) -> bool {
    matches!((left, right), (Some(left), Some(right)) if left != right)
}

pub(crate) fn parse(field: &Field<'_>) -> Parsed<Vec<ProjectGroup>> {
    let entries = field.items()?;
    let groups = entries.iter().map(group).collect::<Parsed<Vec<_>>>()?;
    let mut ids = HashSet::new();
    for (index, (entry, group)) in entries.iter().zip(&groups).enumerate() {
        let shares_a_source = groups.iter().take(index).any(|earlier| share_a_source(earlier, group));
        if !ids.insert(&group.id) || shares_a_source {
            return entry.refused();
        }
    }
    Ok(groups)
}

fn share_a_source(left: &ProjectGroup, right: &ProjectGroup) -> bool {
    left.sources
        .iter()
        .any(|left| right.sources.iter().any(|right| left.overlaps(right)))
}

fn group(field: &Field<'_>) -> Parsed<ProjectGroup> {
    let members = field.members()?;
    let sources = members.required("sources")?;
    let selectors = sources.items()?.iter().map(selector).collect::<Parsed<Vec<_>>>()?;
    if selectors.is_empty() {
        return sources.refused();
    }
    Ok(ProjectGroup {
        id: non_empty(&members.required("id")?)?,
        name: non_empty(&members.required("name")?)?,
        sources: selectors,
    })
}

fn selector(field: &Field<'_>) -> Parsed<ProjectSelector> {
    let members = field.members()?;
    let selector = ProjectSelector {
        git_remote: read(members.optional("gitRemote"), non_empty)?,
        machine_id: read(members.optional("machineId"), non_empty)?,
        project: read(members.optional("project"), non_empty)?,
        source_path: read(members.optional("sourcePath"), non_empty)?,
    };
    if selector == ProjectSelector::default() {
        return field.refused();
    }
    Ok(selector)
}

fn non_empty(field: &Field<'_>) -> Parsed<String> {
    field.text_that(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_list_from_elsewhere_has_the_rules_of_a_file() {
        let group = |id: &str, source: Value| json!({ "id": id, "name": "Beans", "later": 1, "sources": [source] });
        let at = |path: &str| json!({ "sourcePath": path, "later": 1 });
        let read = ProjectGroup::read_all(&json!([group("a", at("/a")), group("b", at("/b"))])).unwrap();
        let expected = ProjectGroup {
            id: "b".to_owned(),
            name: "Beans".to_owned(),
            sources: vec![ProjectSelector {
                source_path: Some("/b".to_owned()),
                ..ProjectSelector::default()
            }],
        };
        assert_eq!((read.len(), &read[1]), (2, &expected));
        for (groups, place) in [
            (json!({}), "projectGroups"),
            (
                json!([group("a", json!({ "later": 1 }))]),
                "projectGroups[0].sources[0]",
            ),
            (json!([group("a", at("/a")), group("a", at("/b"))]), "projectGroups[1]"),
            (json!([group("a", at("/a")), group("b", at("/a"))]), "projectGroups[1]"),
        ] {
            let refused = ProjectGroup::read_all(&groups).unwrap_err();
            assert_eq!(refused.to_string(), format!("Invalid project groups at {place}"));
        }
    }
}
