//! Which Collection sources the operator paused or resumed. What says nothing keeps the default of the source.

use std::collections::BTreeMap;

use crate::catalogue::SourceId;
use crate::field::{Field, Parsed};

/// A source that is gone. Its policy may still be in a home file, and says nothing.
const RETIRED: &str = "cursor.commit-attribution";

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SourcePolicies(BTreeMap<SourceId, bool>);

impl SourcePolicies {
    pub fn is_enabled(&self, source: SourceId) -> bool {
        self.0
            .get(&source)
            .copied()
            .unwrap_or_else(|| source.definition().is_enabled_by_default)
    }
}

pub(crate) fn parse(field: &Field<'_>) -> Parsed<SourcePolicies> {
    let mut policies = BTreeMap::new();
    for (name, policy) in field.members()?.entries() {
        let source = SourceId::parse(name);
        if source.is_none() && name != RETIRED {
            return policy.refused();
        }
        let members = policy.members()?;
        members.only(&["enabled"])?;
        let is_enabled = members.required("enabled")?.flag()?;
        if let Some(source) = source {
            policies.insert(source, is_enabled);
        }
    }
    Ok(SourcePolicies(policies))
}
