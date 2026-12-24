//! Who may run a review, and where. Only the shape is judged with the file: a wrong entry is told apart from its
//! neighbours later, by what applies the declarations, and does not make the whole configuration unreadable.

use serde_json::Value;

use crate::field::{Field, Parsed, read};

/// The entries as the file has them.
#[derive(Clone, Debug, PartialEq)]
pub struct RoutingSettings {
    pub executors: Vec<Value>,
    pub review_targets: Option<Vec<Value>>,
}

pub(crate) fn parse(field: &Field<'_>) -> Parsed<RoutingSettings> {
    let members = field.members()?;
    members.only(&["executors", "reviewTargets"])?;
    Ok(RoutingSettings {
        executors: members.required("executors")?.list()?.to_vec(),
        review_targets: read(members.optional("reviewTargets"), |targets| {
            targets.list().map(<[Value]>::to_vec)
        })?,
    })
}
