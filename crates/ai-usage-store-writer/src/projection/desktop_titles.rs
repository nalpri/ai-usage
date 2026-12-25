//! The titles that Claude Desktop gives the Sessions of Claude Code.

use std::collections::HashMap;

use ai_usage_domain::text::trimmed;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use rusqlite::Connection;

use crate::desktop_sessions::stored::StoredSession;

/// The title of each Session, by its machine and its id.
#[derive(Default)]
pub(crate) struct DesktopTitles {
    titles: HashMap<(String, String), String>,
    /// Desktop Sessions that cannot be read, and so name nothing.
    pub(crate) skipped: u64,
}

impl DesktopTitles {
    pub(crate) fn read(store: &Connection) -> Result<Self, StoreFailure> {
        let zone = time_zone::of_host();
        let mut found = Self::default();
        // The last active one names a Session that several of them went on with.
        let mut statement =
            store.prepare("SELECT * FROM claude_desktop_sessions ORDER BY last_activity_at DESC, id DESC")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let Some(named) = StoredSession::read(row, &zone)? else {
                found.skipped += 1;
                continue;
            };
            if trimmed(&named.title).is_empty() {
                continue;
            }
            for session_id in named.session_ids {
                let key = (named.machine_id.clone(), session_id);
                found.titles.entry(key).or_insert_with(|| named.title.clone());
            }
        }
        Ok(found)
    }

    /// Whether each Session has the same title in both, whatever blanks are around it.
    pub(crate) fn name_the_same(&self, others: &Self) -> bool {
        let has_same = |((machine_id, session_id), title): (&(String, String), &String)| {
            others.of(machine_id, session_id) == Some(trimmed(title))
        };
        self.titles.len() == others.titles.len() && self.titles.iter().all(has_same)
    }

    /// The title of a Session, without the blanks around it.
    pub(crate) fn of(&self, machine_id: &str, session_id: &str) -> Option<&str> {
        let title = self.titles.get(&(machine_id.to_owned(), session_id.to_owned()))?;
        Some(trimmed(title))
    }

    /// Names a Session that has no better name than its id.
    pub(super) fn name(&self, row: &mut UsageRow) {
        let machine_id = row.source.machine_id.clone().unwrap_or_default();
        let session_id = row.source.source_session_id.clone().unwrap_or_default();
        if let Some(title) = self.titles.get(&(machine_id, session_id)) {
            row.set_desktop_title(title);
        }
    }
}
