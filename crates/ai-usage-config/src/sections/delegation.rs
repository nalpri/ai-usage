//! The delegation policy. Only its shape is judged with the file: a wrong entry is told apart from its neighbours later,
//! by what applies the policy, and does not make the whole configuration unreadable.

use serde_json::Value;

use crate::field::{Field, Parsed, read};

const LISTS: [&str; 3] = ["models", "routes", "rules"];
const OBJECTS: [&str; 2] = ["defaults", "preferences"];

pub(crate) fn parse(field: &Field<'_>, value: &Value) -> Parsed<Value> {
    let members = field.members()?;
    members.only(&["defaults", "models", "preferences", "routes", "rules"])?;
    for name in LISTS {
        read(members.optional(name), Field::list)?;
    }
    for name in OBJECTS {
        read(members.optional(name), Field::members)?;
    }
    Ok(value.clone())
}
