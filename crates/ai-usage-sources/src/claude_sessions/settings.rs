//! What the settings of Claude Code say of its histories. They are the person's own, so they are read at every collection
//! and may be behind a link.

use std::path::Path;

use serde_json::Value;

use super::fields::{is_truthy, object_in};
use super::small_files::settings_text;
use crate::warning::CollectionWarning;

const MAX_BYTES: u64 = 1024 * 1024;
/// How long Claude Code keeps a transcript when nobody says otherwise.
const DEFAULT_DAYS: f64 = 30.0;

/// Whether the person pays for each token, and has no subscription.
pub(super) fn has_api_key(configuration: &Path) -> bool {
    let configuration = settings_text(configuration, MAX_BYTES).ok();
    let configuration = configuration.and_then(|text| object_in(&text));
    configuration.is_some_and(|configuration| is_truthy(configuration.get("hasApiKey")))
}

/// Claude Code deletes old transcripts, and with them all that was not collected.
pub(super) fn retention_warning(settings: &Path) -> Option<CollectionWarning> {
    let warning = |detail: String| {
        Some(CollectionWarning {
            operation: "claude.settings",
            detail,
            ..CollectionWarning::default()
        })
    };
    let days = if settings.exists() {
        let text = match settings_text(settings, MAX_BYTES) {
            Ok(text) => text,
            Err(fault) => return warning(format!("{}: {fault}", settings.display())),
        };
        let Some(settings) = object_in(&text) else {
            return warning(format!("{} holds no JSON object", settings.display()));
        };
        settings.get("cleanupPeriodDays").and_then(Value::as_f64)
    } else {
        None
    };
    match days {
        Some(days) if days > DEFAULT_DAYS => None,
        Some(days) => warning(format!("transcripts are deleted after {days} days")),
        None => warning(format!(
            "transcripts are deleted after {DEFAULT_DAYS} days, unless the settings say more"
        )),
    }
}
