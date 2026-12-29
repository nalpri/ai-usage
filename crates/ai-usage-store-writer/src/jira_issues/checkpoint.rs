//! What a run remembers for the next one. The counterpart of the `JiraSyncState` of `work-fact-store.ts`.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::IssueKey;
use ai_usage_domain::jira_sync::{Checkpoint, MAX_FOLLOWED};
use ai_usage_domain::json_input;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_platform::time_zone;
use ai_usage_store::{StoreError, StoreFailure};
use rusqlite::{OptionalExtension as _, params};
use serde::Serialize;
use serde_json::Value;

use crate::StoreWriter;
use crate::desktop_sessions::json;
use crate::desktop_sessions::rule::value_of;

const READ: &str = "queryJiraSyncState";
const RECORD: &str = "recordJiraSyncState";

/// What the last run left.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Left {
    /// There was none.
    Nothing,
    Checkpoint(Checkpoint),
    /// The next run does everything again and replaces it, so that it never stops the runs for good.
    Unreadable,
}

/// As every version writes it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stored<'a> {
    known_keys: Vec<&'a str>,
    checked_through: Instant,
    full_scan_at: Instant,
    pending_keys: Vec<&'a str>,
}

pub fn checkpoint(writer: &mut StoreWriter, machine_id: &str) -> Result<Left, StoreError> {
    writer.transaction(READ, |store| {
        let stored = store
            .prepare_cached("SELECT state_json FROM jira_sync_state WHERE machine_id = ?")?
            .query_row([machine_id], |row| Ok(value_of(row.get_ref(0)?)))
            .optional()?;
        Ok(match stored {
            None => Left::Nothing,
            Some(stored) => stored
                .as_str()
                .and_then(read)
                .map_or(Left::Unreadable, Left::Checkpoint),
        })
    })
}

/// `None` when a member of it is not what a run writes.
fn read(stored: &str) -> Option<Checkpoint> {
    let stored: Value = json_input::from_str(stored).ok()?;
    let zone = time_zone::of_host();
    let instant = |name: &str| Instant::from_ms(instant_ms_in(stored.get(name)?.as_str()?, &zone)?);
    let keys = |name: &str| {
        let keys = stored.get(name)?.as_array()?.iter();
        let keys: Vec<IssueKey> = keys.map(|key| IssueKey::new(key.as_str()?)).collect::<Option<_>>()?;
        let is_whole = keys.len() <= MAX_FOLLOWED && keys.iter().collect::<HashSet<_>>().len() == keys.len();
        is_whole.then_some(keys)
    };
    Some(Checkpoint {
        known: keys("knownKeys")?,
        checked_through: instant("checkedThrough")?,
        full_check_at: instant("fullScanAt")?,
        pending: keys("pendingKeys")?,
    })
}

pub fn record_checkpoint(
    writer: &mut StoreWriter,
    machine_id: &str,
    checkpoint: &Checkpoint,
) -> Result<(), StoreError> {
    let texts = |keys: &'_ [IssueKey]| -> Vec<String> { keys.iter().map(|key| key.as_str().to_owned()).collect() };
    let (known, pending) = (texts(&checkpoint.known), texts(&checkpoint.pending));
    writer.transaction(RECORD, |store| {
        let state = json(&Stored {
            known_keys: known.iter().map(String::as_str).collect(),
            checked_through: checkpoint.checked_through,
            full_scan_at: checkpoint.full_check_at,
            pending_keys: pending.iter().map(String::as_str).collect(),
        })?;
        store.execute(
            "INSERT INTO jira_sync_state (machine_id, state_json) VALUES (?, ?)
             ON CONFLICT (machine_id) DO UPDATE SET state_json = excluded.state_json",
            params![machine_id, state],
        )?;
        Ok::<_, StoreFailure>(())
    })
}
