//! What the questions about one revision of the report have in common.

use serde::Serialize;
use serde_json::Value;
use utoipa::ToSchema;

use crate::reader::Reader;
use crate::session::request::{filters, range, revision};
use crate::session::{SessionFilters, SessionRange};
use crate::text::Revision;

/// The Sessions of a revision that a filter keeps.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReportScope {
    pub filters: SessionFilters,
    pub range: SessionRange,
    pub revision: Revision,
}

pub(crate) fn scope(reader: &mut Reader, value: Value) -> Option<ReportScope> {
    let mut members = reader.object(value, &["filters", "range", "revision"])?;
    let filters = reader.member(&mut members, "filters", filters);
    let range = reader.member(&mut members, "range", range);
    let revision = reader.member(&mut members, "revision", |reader, value| revision(reader, &value));
    Some(ReportScope {
        filters: filters?,
        range: range?,
        revision: revision?,
    })
}

/// What Sessions are grouped by.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ReportDimension {
    Campaign,
    Harness,
    Machine,
    Model,
    Origin,
    Provider,
    Project,
}

pub(crate) fn dimension(reader: &mut Reader, value: &Value) -> Option<ReportDimension> {
    Some(match value.as_str() {
        Some("campaign") => ReportDimension::Campaign,
        Some("harness") => ReportDimension::Harness,
        Some("machine") => ReportDimension::Machine,
        Some("model") => ReportDimension::Model,
        Some("origin") => ReportDimension::Origin,
        Some("provider") => ReportDimension::Provider,
        Some("project") => ReportDimension::Project,
        _ => {
            return reader
                .refuse(r#""campaign" | "harness" | "machine" | "model" | "origin" | "provider" | "project""#);
        }
    })
}
