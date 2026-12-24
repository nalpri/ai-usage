//! The names people gave to projects, by what matches the project of a Session.

use serde::Serialize;

use crate::field::{Field, Parsed};

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ProjectAlias {
    #[serde(rename = "match")]
    pub matches: Vec<String>,
    pub name: String,
}

pub(crate) fn parse(field: &Field<'_>) -> Parsed<Vec<ProjectAlias>> {
    let alias = |entry: &Field<'_>| {
        let members = entry.members()?;
        Ok(ProjectAlias {
            matches: members.required("match")?.texts()?,
            name: members.required("name")?.text()?.to_owned(),
        })
    };
    field.items()?.iter().map(alias).collect()
}
