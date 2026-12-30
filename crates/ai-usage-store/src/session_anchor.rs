//! What a revision says of the Session behind one of its rows, for whoever looks for that Session on this machine. The Rust
//! counterpart of `runSessionDetailAnchor` in `packages/usage-store/src/session-query-sqlite.ts`, with what
//! `parseSessionDetailAnchorResult` in `packages/report-core/src/session-detail.ts` refuses of its answer.

use std::borrow::Cow;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::text::is_longer;
use rusqlite::types::Value as Binding;
use serde_json::{Map, Value};

use crate::local_machine::local_machine;
use crate::served::{ServedRevision, text};
use crate::source_row::is_source_row;
use crate::text_order::TextOrder;
use crate::usage_row::{has_cut_address, is_source_member};
use crate::{StoreError, StoreFailure, StoreSnapshot};

const MAX_KEY_UNITS: usize = 256;
const MAX_IDENTITY_UNITS: usize = 512;

/// A row of the report and where its Session was read. An identity is `None` when the row does not tell it, or tells an
/// empty one. Every text is as SQLite holds it, with U+FFFD for half of a character.
pub struct SessionAnchor {
    pub harness_key: Option<String>,
    pub machine_id: Option<String>,
    pub source_session_id: Option<String>,
    /// The repository, branches and pull requests, as `VcsContext` of the web API has them.
    pub vcs: Option<Value>,
    /// The row without its source. It keeps every rule of a report.
    pub row: Value,
    was_read_here: bool,
    /// Half of a character is left in the identity of the machine. No machine has that one, whatever SQLite holds for it.
    has_cut_machine: bool,
}

/// Whether the history of a Session is one of this machine.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Locality {
    Local,
    NotLocal,
    /// The row does not tell the machine.
    Untold,
    /// The store does not tell which machine this is.
    UnknownHere,
}

impl SessionAnchor {
    /// Reads the row with this identity. `None` when the revision has none. Two of them fail the read, and so does a row that
    /// breaks a rule: whoever acted on it could act on another Session than the one that the page shows.
    pub fn read(revision: &ServedRevision<'_>, row_id: &str) -> Result<Option<Self>, StoreFailure> {
        let rows = revision.query(
            "SELECT source_authority, source_row_json FROM session_rows WHERE row_id = ?2 ORDER BY ordinal LIMIT 2",
            vec![Binding::Text(row_id.to_owned())],
            |row| Ok((text(row, 0)?.into_owned(), text(row, 1)?.into_owned())),
        )?;
        Self::of_rows(&rows)
    }

    fn of_rows(rows: &[(String, String)]) -> Result<Option<Self>, StoreFailure> {
        match rows {
            [] => Ok(None),
            [(authority, json)] => Self::of_row(authority, json, &TextOrder::new()?)
                .map(Some)
                .ok_or_else(|| StoreFailure::corrupt("Report revision session detail source row is invalid")),
            _ => Err(StoreFailure::corrupt(
                "Report revision session row identity is not unique",
            )),
        }
    }

    fn of_row(authority: &str, json: &str, order: &TextOrder) -> Option<Self> {
        let was_read_here = match authority {
            "local-observed" => true,
            "portable-opaque" => false,
            _ => return None,
        };
        let mut json = ExactJson::read(json).ok()?;
        let source = json.value_mut().as_object_mut()?.shift_remove("source");
        let row = json.value().as_object()?;
        if !(is_source_row(row, order) && can_tell_models(row, &json, order)) {
            return None;
        }
        // Of a source that is no object nothing is told, and that is no fault.
        let member = |name: &str| source.as_ref().and_then(|source| source.as_object()?.get(name));
        let vcs = member("vcs");
        if vcs.is_some_and(|context| !is_source_member("vcs", context, order) || has_cut_address(context, &json)) {
            return None;
        }
        let identity = |name: &str| member(name).and_then(Value::as_str).filter(|text| !text.is_empty());
        let stored = |name: &str, most: usize| match identity(name).map(|text| json.stored(text)) {
            Some(text) if is_longer(&text, most) => None,
            text => Some(text.map(Cow::into_owned)),
        };
        Some(Self {
            harness_key: stored("harnessKey", MAX_KEY_UNITS)?,
            machine_id: stored("machineId", MAX_IDENTITY_UNITS)?,
            source_session_id: stored("sourceSessionId", MAX_IDENTITY_UNITS)?,
            vcs: vcs.map(|context| json.with_value(context.clone()).stored_value().into_owned()),
            row: json.stored_value().into_owned(),
            was_read_here,
            has_cut_machine: identity("machineId").is_some_and(|text| json.is_cut(text)),
        })
    }

    /// As `authorizeLocalSessionAnchor` of the TypeScript application: a peer may have sent the row, and a Session that this
    /// machine read may be of another one whose files it had.
    pub fn locality(&self, snapshot: &StoreSnapshot) -> Locality {
        if !self.was_read_here {
            return Locality::NotLocal;
        }
        let Some(machine_id) = &self.machine_id else {
            return Locality::Untold;
        };
        match local_machine(snapshot) {
            Err(_) => Locality::UnknownHere,
            Ok(here) if here.id == *machine_id && !self.has_cut_machine => Locality::Local,
            Ok(_) => Locality::NotLocal,
        }
    }

    /// When the history of this machine last had the Session, as the engine found it there. The Rust counterpart of
    /// `queryLocalRowLastSeen` in `packages/usage-store/src/report-rows.ts`.
    pub fn last_seen(&self, snapshot: &StoreSnapshot) -> Result<Option<Instant>, StoreError> {
        snapshot.read("queryLocalRowLastSeen", |connection| {
            let mut statement = connection.prepare(
                "SELECT last_seen_at FROM usage_rows
                 WHERE origin_machine_id = ? AND harness_key = ? AND source_session_id = ?
                   AND source_authority = 'local-observed' AND status = 'active'",
            )?;
            let mut rows = statement.query((&self.machine_id, &self.harness_key, &self.source_session_id))?;
            let mut last: Option<(String, Instant)> = None;
            while let Some(row) = rows.next()? {
                let seen = text(row, 0)?.into_owned();
                let instant = Instant::parse(&seen)
                    .ok_or_else(|| StoreFailure::corrupt("usage_rows.last_seen_at is not a canonical instant"))?;
                // The TypeScript application takes the last one in the order of the texts.
                last = last.max(Some((seen, instant)));
            }
            Ok(last.map(|(_, instant)| instant))
        })
    }
}

/// Whether the models of a row can be compared with others: no name is too long, and no two of them sort as one. Nothing
/// is told of several models without a segment for each.
fn can_tell_models(row: &Map<String, Value>, json: &ExactJson, order: &TextOrder) -> bool {
    let list = |name: &str| row.get(name).and_then(Value::as_array);
    let mut models: Vec<&str> = match list("modelSegments") {
        Some(segments) => segments
            .iter()
            .filter_map(|segment| segment.get("model")?.as_str())
            .collect(),
        None if list("models").is_some_and(|models| models.len() > 1) => Vec::new(),
        None => row.get("model").and_then(Value::as_str).into_iter().collect(),
    };
    models.sort_by(|left, right| order.compare(left, right));
    models
        .iter()
        .all(|model| !is_longer(&json.stored(model), MAX_KEY_UNITS))
        && models
            .iter()
            .zip(models.iter().skip(1))
            .all(|(left, right)| order.compare(left, right).is_lt())
}

#[cfg(test)]
mod tests {
    use std::slice;

    use serde_json::json;

    use super::*;

    /// No store that can be read has them: its table refuses them, and a reader refuses another table.
    #[test]
    fn two_rows_of_one_identity_tell_no_session() {
        let row = json!({
            "activeDate": "2026-07-18T10:01:40.000Z",
            "calls": 2,
            "costActual": null,
            "costApprox": 0.5,
            "costKnown": true,
            "date": "2026-07-18T10:00:00.000Z",
            "durationMs": 1500,
            "endDate": "2026-07-18T10:01:40.000Z",
            "freshTokens": 7,
            "harness": "Codex",
            "lineDelta": null,
            "linesAdded": null,
            "linesDeleted": null,
            "model": "gpt-5.5",
            "name": "A Session",
            "project": "project",
            "provider": "ChatGPT",
            "sessionLabel": "A Session",
            "tokCr": 3,
            "tokCw": 4,
            "tokIn": 1,
            "tokOut": 2,
            "tokenTotal": 10,
            "tools": 3,
            "turns": 4,
        });
        let row = ("local-observed".to_owned(), row.to_string());
        assert!(matches!(SessionAnchor::of_rows(slice::from_ref(&row)), Ok(Some(_))));
        assert!(SessionAnchor::of_rows(&[row.clone(), row]).is_err());
    }
}
