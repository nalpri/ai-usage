//! How the usage exports of Cursor are found and matched to its local Composer sessions.

use crate::field::{Field, Parsed, read};

/// Paths are as the file has them: a relative one starts at the installation, whichever file it is in.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CursorSettings {
    /// Longer than this between two events of one user starts another Session.
    pub cluster_gap_ms: Option<u64>,
    /// What one local Composer session may span at most.
    pub max_session_span_ms: Option<u64>,
    /// How far from the start of a local Composer session an exported one may start.
    pub reconcile_window_ms: Option<u64>,
    pub usage_export_dir: Option<String>,
    pub usage_export_paths: Option<Vec<String>>,
    /// Whose usage counts in the export of a team.
    pub user: Option<String>,
}

pub(crate) fn parse(field: &Field<'_>) -> Parsed<CursorSettings> {
    let members = field.members()?;
    Ok(CursorSettings {
        cluster_gap_ms: read(members.optional("clusterGapMs"), positive_integer)?,
        max_session_span_ms: read(members.optional("maxSessionSpanMs"), positive_integer)?,
        reconcile_window_ms: read(members.optional("reconcileWindowMs"), positive_integer)?,
        usage_export_dir: read(members.optional("usageExportDir"), text)?,
        usage_export_paths: read(members.optional("usageExportPaths"), Field::texts)?,
        user: read(members.optional("user"), text)?,
    })
}

fn text(field: &Field<'_>) -> Parsed<String> {
    field.text().map(str::to_owned)
}

/// A double that is a positive integer, however large. One past the last `u64` reads as that one.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value is a positive integer, and the cast saturates"
)]
fn positive_integer(field: &Field<'_>) -> Parsed<u64> {
    let value = field.number()?;
    if value > 0.0 && value.fract() == 0.0 {
        Ok(value as u64)
    } else {
        field.refused()
    }
}
