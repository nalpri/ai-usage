//! What the Sessions of Claude Desktop said of their turns. A file only has the last one, and the question of an earlier one
//! may still be open.

use ai_usage_domain::desktop_session::{
    Declaration, DesktopSession, MAX_DETAIL, MAX_ID, Superseded, TurnStatus, declarations_after,
};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use jiff::tz::TimeZone;
use rusqlite::{Connection, Row, params};

use super::not_json;
use super::rule::{MAYBE_DETAIL, MAYBE_ID, MAYBE_INSTANT, Rule, keeps};
use crate::rows::text_of;

const COLUMNS: &[(&str, Rule)] = &[
    ("declaration_key", Rule::Named(MAX_ID)),
    ("declared_at", Rule::Instant),
    ("desktop_session_id", Rule::Named(MAX_ID)),
    ("first_observed_at", Rule::Instant),
    ("machine_id", Rule::Named(MAX_ID)),
    ("needs_action", MAYBE_DETAIL),
    ("replied_at", MAYBE_INSTANT),
    ("status_category", Rule::Word(&TurnStatus::ALL)),
    ("status_detail", Rule::Text(MAX_DETAIL)),
    ("superseded_at", MAYBE_INSTANT),
    ("superseded_by_key", MAYBE_ID),
];

pub(super) struct Declarations<'a> {
    store: &'a Connection,
    zone: TimeZone,
}

impl<'a> Declarations<'a> {
    pub(super) fn of(store: &'a Connection) -> Self {
        Self {
            store,
            zone: time_zone::of_host(),
        }
    }

    /// Whether the history already ends with what the Session says now. A store of before there was a history has none, and
    /// a Session that says nothing needs none.
    pub(super) fn has_current(&self, session: &DesktopSession) -> Result<bool, StoreFailure> {
        let Some(turn) = &session.last_turn else {
            return Ok(true);
        };
        let key = turn.key().map_err(|error| not_json(&error))?;
        let has_it = self
            .store
            .prepare_cached(
                "SELECT 1 FROM claude_desktop_turn_declarations
                 WHERE machine_id = ? AND desktop_session_id = ? AND declaration_key = ? AND superseded_at IS NULL",
            )?
            .exists([&session.machine_id, &session.desktop_session_id, &key])?;
        Ok(has_it)
    }

    /// Goes on with the history of a Session, and writes only what is new in it. A row that breaks a rule is no part of it,
    /// and stays unless it has the key of what the Session says now.
    pub(super) fn go_on(&self, session: &DesktopSession) -> Result<(), StoreFailure> {
        let known = self.known(session)?;
        let Some(after) = declarations_after(known.clone(), session).map_err(|error| not_json(&error))? else {
            return Ok(());
        };
        for gone in known
            .iter()
            .filter(|known| after.iter().all(|kept| kept.key != known.key))
        {
            self.store
                .prepare_cached(
                    "DELETE FROM claude_desktop_turn_declarations
                     WHERE machine_id = ? AND desktop_session_id = ? AND declaration_key = ?",
                )?
                .execute([&session.machine_id, &session.desktop_session_id, &gone.key])?;
        }
        for declaration in after.iter().filter(|declaration| !known.contains(declaration)) {
            self.write(session, declaration)?;
        }
        Ok(())
    }

    /// In the order of their keys, which is the one of the table.
    fn known(&self, session: &DesktopSession) -> Result<Vec<Declaration>, StoreFailure> {
        let mut statement = self.store.prepare_cached(
            "SELECT * FROM claude_desktop_turn_declarations
             WHERE machine_id = ? AND desktop_session_id = ? ORDER BY declaration_key",
        )?;
        let mut rows = statement.query([&session.machine_id, &session.desktop_session_id])?;
        let mut known = Vec::new();
        while let Some(row) = rows.next()? {
            known.extend(self.read(row)?);
        }
        Ok(known)
    }

    /// `None` for a row that breaks a rule.
    fn read(&self, row: &Row<'_>) -> Result<Option<Declaration>, rusqlite::Error> {
        if !keeps(row, COLUMNS, &self.zone)? {
            return Ok(None);
        }
        let text = |column: &str| text_of(row, row.as_ref().column_index(column)?);
        let instant = |column: &str| {
            let text = text(column)?;
            let ms = text.and_then(|text| instant_ms_in(&text, &self.zone));
            Ok::<_, rusqlite::Error>(ms.and_then(Instant::from_ms))
        };
        let superseded = match (instant("superseded_at")?, text("superseded_by_key")?) {
            (None, None) => None,
            (Some(at), Some(by)) => Some(Superseded { at, by }),
            _ => return Ok(None),
        };
        let status = text("status_category")?.and_then(|word| TurnStatus::of(&word));
        let (Some(key), Some(status), Some(detail), Some(declared_at), Some(first_observed_at)) = (
            text("declaration_key")?,
            status,
            text("status_detail")?,
            instant("declared_at")?,
            instant("first_observed_at")?,
        ) else {
            return Ok(None);
        };
        Ok(Some(Declaration {
            key,
            status,
            detail,
            needs_action: text("needs_action")?,
            declared_at,
            first_observed_at,
            replied_at: instant("replied_at")?,
            superseded,
        }))
    }

    fn write(&self, session: &DesktopSession, declaration: &Declaration) -> Result<(), rusqlite::Error> {
        let superseded = declaration.superseded.as_ref();
        self.store
            .prepare_cached(
                "INSERT INTO claude_desktop_turn_declarations (
                   machine_id, desktop_session_id, declaration_key, status_category, status_detail, needs_action,
                   declared_at, first_observed_at, replied_at, superseded_at, superseded_by_key
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(machine_id, desktop_session_id, declaration_key) DO UPDATE SET
                   status_category = excluded.status_category,
                   status_detail = excluded.status_detail,
                   needs_action = excluded.needs_action,
                   declared_at = excluded.declared_at,
                   first_observed_at = excluded.first_observed_at,
                   replied_at = excluded.replied_at,
                   superseded_at = excluded.superseded_at,
                   superseded_by_key = excluded.superseded_by_key",
            )?
            .execute(params![
                session.machine_id,
                session.desktop_session_id,
                declaration.key,
                declaration.status.as_str(),
                declaration.detail,
                declaration.needs_action,
                declaration.declared_at.to_string(),
                declaration.first_observed_at.to_string(),
                declaration.replied_at.map(|at| at.to_string()),
                superseded.map(|superseded| superseded.at.to_string()),
                superseded.map(|superseded| &superseded.by),
            ])
            .map(drop)
    }
}
