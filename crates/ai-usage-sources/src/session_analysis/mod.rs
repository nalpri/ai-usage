//! Local chronology, read only on request. Neither prompts nor turns belong in a collection cache.
mod activity;
pub(super) mod codex;

use crate::input::HistoryError;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_domain::usage_row::{ModelSegment, TokenCounts};
use ai_usage_platform::clock::Clock;
use serde_json::{Value, json};
use std::path::Path;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug)]
pub enum Harness {
    Codex,
    Claude,
    OpenCode,
}

/// Errors crossing this boundary carry no input, path or SQLite diagnostic.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum Error {
    #[error("the local history could not be read")]
    Unreadable,
    #[error("the local history read was cancelled")]
    Cancelled,
    #[error("the detail exceeds the response budget")]
    TooLarge,
}

impl From<HistoryError> for Error {
    fn from(error: HistoryError) -> Self {
        if error.is_cancelled() {
            Self::Cancelled
        } else {
            Self::Unreadable
        }
    }
}

pub(crate) type Analysis = Result<Option<Value>, Error>;

/// Read the source identified by a local report row. Missing or unsupported identifiers give no detail.
pub fn read(
    home: &Path,
    harness: Harness,
    id: &str,
    clock: &Clock,
    cancel: &CancellationToken,
) -> Result<Option<Value>, Error> {
    check(cancel)?;
    let result = match harness {
        Harness::Codex => codex::read(home, id, cancel),
        Harness::Claude => crate::claude_sessions::read_analysis(home, id, cancel),
        Harness::OpenCode => crate::opencode_sessions::analysis::read(home, id, cancel),
    };
    check(cancel)?;
    let Some(mut analysis) = result? else { return Ok(None) };
    let detail = &mut analysis["detail"];
    detail["observedAt"] = json!(Instant::from(clock.now()));
    if ai_usage_domain::json_output::to_vec(detail)
        .map_err(|_| Error::Unreadable)?
        .len()
        > 2 * 1024 * 1024
    {
        return Err(Error::TooLarge);
    }
    check(cancel)?;
    Ok(Some(analysis))
}

pub(crate) fn check(cancel: &CancellationToken) -> Result<(), Error> {
    if cancel.is_cancelled() {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}

pub(crate) fn tokens(t: TokenCounts) -> Value {
    json!({
        "cacheRead": t.cache_read,
        "cacheWrite": t.cache_write,
        "input": t.input,
        "output": t.output,
        "total": t.total(),
    })
}

pub(crate) fn segments(mut items: Vec<ModelSegment>) -> Result<Vec<Value>, Error> {
    let order = TextOrder::new().map_err(|_| Error::Unreadable)?;
    items.sort_by(|a, b| order.compare(&a.model, &b.model));
    Ok(items
        .iter()
        .map(|s| json!({"model":s.model,"tokens":tokens(s.tokens())}))
        .collect())
}

pub(crate) fn fact(status: &str, count: Option<u64>, reasons: &[&str]) -> Value {
    json!({"status":status,"omittedCount":count,"reasons":reasons})
}
pub(crate) fn complete() -> Value {
    fact("complete", Some(0), &[])
}
pub(crate) fn unavailable(reason: &str) -> Value {
    fact("unavailable", None, &[reason])
}
pub(crate) fn grouping(omitted: u64, malformed: u64, oversized: u64) -> Value {
    let mut reasons = Vec::new();
    for (count, reason) in [
        (omitted, "turn-budget"),
        (malformed, "record-malformed"),
        (oversized, "record-oversized"),
    ] {
        if count > 0 {
            reasons.push(reason);
        }
    }
    if reasons.is_empty() {
        complete()
    } else {
        fact("partial", Some(omitted + malformed + oversized), &reasons)
    }
}

pub(crate) fn prefix(text: &str, limit: usize) -> &str {
    text.get(..text.floor_char_boundary(limit)).unwrap_or_default()
}

/// Both JSONL readers decode a byte slice and drop its last replacement character.
/// This also drops a literal replacement character exactly at a cut.
pub(crate) fn prompt_prefix(text: &str, limit: usize, truncated: bool) -> &str {
    let kept = prefix(text, limit);
    if truncated && kept.len() == limit {
        kept.strip_suffix('\u{fffd}').unwrap_or(kept)
    } else {
        kept
    }
}
