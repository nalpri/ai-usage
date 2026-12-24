//! The requests that Claude Code keeps of every Session, in `history.jsonl`. It deletes a transcript after some weeks and
//! keeps these, so they are what is left of an old Session: when the person wrote, where, and no usage.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{single_spaced, trimmed};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::fields::{instant_of_ms, object_in, some_text, text};
use crate::input::{HistoryError, HistoryFault, database_path};
use crate::jsonl::{ReadLimits, read_records};
use crate::session_label;

/// They start no work.
const HOUSEKEEPING: [&str; 6] = [
    "/clear",
    "/model",
    "/effort",
    "/usage",
    "/rate-limit-options",
    "/resume",
];

pub(super) struct OldSession {
    pub(super) start: Instant,
    pub(super) end: Instant,
    pub(super) folder: Option<String>,
    pub(super) requests: u64,
}

/// The Sessions with a request and their ids, in the order in which the file names them. `is_known` says which ones have a transcript.
///
/// It fails when the file is there and cannot be read to its end.
pub(super) fn old_sessions(
    path: &Path,
    limits: ReadLimits,
    cancellation: &CancellationToken,
    is_known: impl Fn(&str) -> bool,
) -> Result<Vec<(String, OldSession)>, HistoryError> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    // The directory of Claude Code may be a link, for some keep it with their other settings.
    let real = database_path(path).map_err(|error| HistoryFault::from(error).at(path))?;
    let mut sessions: Vec<(String, OldSession)> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut known = HashSet::new();
    read_records(&real, limits, cancellation, |line| {
        let Some(request) = object_in(line) else {
            return;
        };
        let Some(id) = some_text(&request, "sessionId") else {
            return;
        };
        if known.contains(id) {
            return;
        }
        if !places.contains_key(id) && is_known(id) {
            known.insert(id.to_owned());
            return;
        }
        let Some(at) = request.get("timestamp").and_then(number).and_then(instant_of_ms) else {
            return;
        };
        let folder = text(&request, "project").map(str::to_owned);
        let place = *places.entry(id.to_owned()).or_insert(sessions.len());
        if place == sessions.len() {
            let session = OldSession {
                start: at,
                end: at,
                folder: folder.clone(),
                requests: 0,
            };
            sessions.push((id.to_owned(), session));
        }
        let Some((_, session)) = sessions.get_mut(place) else {
            return;
        };
        session.start = session.start.min(at);
        session.end = session.end.max(at);
        if session.folder.as_ref().is_none_or(String::is_empty) && folder.is_some() {
            session.folder = folder;
        }
        session.requests += u64::from(text(&request, "display").is_some_and(starts_work));
    })?;
    sessions.retain(|(_, session)| session.requests > 0);
    Ok(sessions)
}

fn starts_work(request: &str) -> bool {
    session_label::is_usable(request) && !HOUSEKEEPING.contains(&single_spaced(request).as_str())
}

/// As `Number` reads what may be a date.
fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Null => Some(0.0),
        Value::Bool(value) => Some(f64::from(u8::from(*value))),
        Value::Number(number) => number.as_f64(),
        Value::String(text) => match trimmed(text) {
            "" => Some(0.0),
            text => {
                let is_decimal = text
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || b".eE+-".contains(&byte));
                is_decimal.then(|| text.parse().ok()).flatten()
            }
        },
        Value::Array(_) | Value::Object(_) => None,
    }
}
