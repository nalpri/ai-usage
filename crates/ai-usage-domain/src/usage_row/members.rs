//! The members of a row in the order in which `JSON.stringify` writes them. The texts are compared and hashed, so the order
//! is a part of what they say.

use serde::Serialize;
use serde::ser::SerializeMap;

use super::{RowSource, UsageRow};

/// The members of the row that a harness gives. A report may give `project` another value.
pub(crate) fn write_facts<M: SerializeMap>(to: &mut M, row: &UsageRow, project: &str) -> Result<(), M::Error> {
    to.serialize_entry("date", &row.date)?;
    to.serialize_entry("endDate", &row.end_date)?;
    to.serialize_entry("harness", &row.harness)?;
    to.serialize_entry("provider", &row.provider)?;
    to.serialize_entry("name", &row.name)?;
    write_if_there(to, "origin", row.origin.as_ref())?;
    write_if_there(to, "originProvenance", row.origin_provenance.as_ref())?;
    to.serialize_entry("model", &row.model)?;
    write_if_there(to, "modelSegments", row.model_segments.as_ref())?;
    write_if_there(to, "models", row.models.as_ref())?;
    to.serialize_entry("project", project)?;
    to.serialize_entry("tokIn", &row.tok_in)?;
    to.serialize_entry("tokOut", &row.tok_out)?;
    to.serialize_entry("tokCr", &row.tok_cr)?;
    to.serialize_entry("tokCw", &row.tok_cw)?;
    to.serialize_entry("costActual", &row.cost_actual)?;
    write_if_there(to, "costQuota", row.cost_quota.as_ref())?;
    to.serialize_entry("costApprox", &row.cost_approx)?;
    to.serialize_entry("costKnown", &row.cost_known)?;
    to.serialize_entry("calls", &row.calls)?;
    to.serialize_entry("durationMs", &row.duration_ms)?;
    to.serialize_entry("turns", &row.turns)?;
    to.serialize_entry("tools", &row.tools)?;
    to.serialize_entry("linesAdded", &row.lines_added)?;
    to.serialize_entry("linesDeleted", &row.lines_deleted)?;
    write_if_there(to, "subagent", row.subagent.as_ref())?;
    write_if_there(to, "partial", row.partial.as_ref())?;
    write_if_there(to, "usageUnavailable", row.usage_unavailable.as_ref())?;
    write_if_there(to, "ambiguous", row.ambiguous.as_ref())?;
    write_if_there(to, "titleSource", row.title_source.as_ref())
}

/// The members that follow from the others.
pub(crate) fn write_derived<M: SerializeMap>(to: &mut M, row: &UsageRow) -> Result<(), M::Error> {
    to.serialize_entry("activeDate", &row.active_at())?;
    to.serialize_entry("sessionLabel", &row.name)?;
    to.serialize_entry("tokenTotal", &row.token_total())?;
    to.serialize_entry("freshTokens", &row.fresh_tokens())?;
    to.serialize_entry("lineDelta", &row.line_delta())
}

/// The source of a row. A report gives each row a root: it takes the place of the one that the row declares, and comes last
/// when the row declares none.
pub(crate) struct SourceMembers<'a> {
    pub(crate) source: &'a RowSource,
    pub(crate) resolved_root: Option<Option<&'a str>>,
}

impl Serialize for SourceMembers<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let source = self.source;
        let mut to = serializer.serialize_map(None)?;
        to.serialize_entry("harnessKey", &source.harness_key)?;
        write_if_there(&mut to, "launchMode", source.launch_mode.as_ref())?;
        to.serialize_entry("sourceSessionId", &source.source_session_id)?;
        write_if_there(&mut to, "delegatedSessions", source.delegated_sessions.as_ref())?;
        write_if_there(
            &mut to,
            "parentSourceSessionId",
            source.parent_source_session_id.as_ref(),
        )?;
        let declared = source.root_source_session_id.as_ref().map(Option::as_deref);
        write_if_there(
            &mut to,
            "rootSourceSessionId",
            declared.map(|root| self.resolved_root.unwrap_or(root)).as_ref(),
        )?;
        write_if_there(&mut to, "sourcePath", source.source_path.as_ref())?;
        write_if_there(&mut to, "artifactPath", source.artifact_path.as_ref())?;
        write_if_there(&mut to, "vcs", source.vcs.as_ref())?;
        write_if_there(&mut to, "machineId", source.machine_id.as_ref())?;
        write_if_there(&mut to, "machineLabel", source.machine_label.as_ref())?;
        if declared.is_none() {
            write_if_there(&mut to, "rootSourceSessionId", self.resolved_root.as_ref())?;
        }
        to.end()
    }
}

fn write_if_there<M: SerializeMap, T: Serialize>(
    to: &mut M,
    name: &'static str,
    value: Option<&T>,
) -> Result<(), M::Error> {
    value.map_or(Ok(()), |value| to.serialize_entry(name, value))
}
