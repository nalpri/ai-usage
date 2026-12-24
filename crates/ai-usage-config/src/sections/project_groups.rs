//! The projects people put together from several places. No Session may belong to two of them.

use std::collections::HashSet;

use serde::Serialize;

use crate::field::{Field, Parsed, read};

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ProjectGroup {
    pub id: String,
    pub name: String,
    pub sources: Vec<ProjectSelector>,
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
