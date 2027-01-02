//! What was seen of the clients that review: whether each one is installed, whether somebody is signed in to it, and when
//! that was last another account than before.
//!
//! A row is checked again as it is read. One that holds what no version of this program writes is not among the others. A
//! time that was stored without an offset is one of `zone`, the zone of this machine.

use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome, is_fingerprint};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row, params};

use crate::schema::{columns_of, has_table};
use crate::{StoreError, StoreFailure, StoreSnapshot};

/// The most clients that one read gives. A machine has a few of them.
const MAX_CLIENTS: usize = 64;
/// The writer keeps ten observations of each client.
const MAX_OBSERVATIONS: usize = 10 * MAX_CLIENTS;

/// The last observation of each client of each machine, in the order of the machines.
#[derive(Debug, Default)]
pub struct LatestObservations {
    pub observations: Vec<ExecutorObservation>,
    /// How many of them cannot be read. What was seen before says no more how such a client is.
    pub skipped: usize,
    /// Whether the store knows more clients than one read gives.
    pub truncated: bool,
}

/// When a client was last seen signed in to another account than before. The store remembers it for longer than the
/// observations that it comes from.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountChange {
    /// `None` when it was only ever seen with one account.
    pub changed_at: Option<Instant>,
    pub harness: ExecutorHarness,
    pub machine_id: String,
}

/// `machine` leaves out the clients of the others.
pub fn latest_observations(
    snapshot: &StoreSnapshot,
    machine: Option<&str>,
    zone: &TimeZone,
) -> Result<LatestObservations, StoreError> {
    snapshot.read("queryLatestExecutorObservations", |db| latest(db, machine, zone))
}

/// Every observation of the clients of a machine that the store still has, the last ones first.
pub fn observation_history(
    snapshot: &StoreSnapshot,
    machine: &str,
    zone: &TimeZone,
) -> Result<Vec<ExecutorObservation>, StoreError> {
    snapshot.read("queryExecutorObservationHistory", |db| history(db, machine, zone))
}

/// None at all from a store that no engine has opened since it has a table for them.
pub fn account_changes(
    snapshot: &StoreSnapshot,
    machine: &str,
    zone: &TimeZone,
) -> Result<Vec<AccountChange>, StoreError> {
    snapshot.read("queryExecutorAccountChanges", |db| changes(db, machine, zone))
}

fn latest(db: &Connection, machine: Option<&str>, zone: &TimeZone) -> Result<LatestObservations, StoreFailure> {
    let columns = observed_columns(db)?;
    let mut select = db.prepare(&format!(
        "SELECT {columns}
         FROM (
           SELECT *, ROW_NUMBER() OVER (
             PARTITION BY machine_id, harness ORDER BY observed_at DESC, id DESC
           ) AS place
           FROM executor_observations WHERE ?1 IS NULL OR machine_id = ?1
         )
         WHERE place = 1 ORDER BY machine_id, harness LIMIT ?2"
    ))?;
    let mut rows = select.query(params![machine, MAX_CLIENTS + 1])?;
    let mut latest = LatestObservations::default();
    for _ in 0..MAX_CLIENTS {
        let Some(row) = rows.next()? else {
            return Ok(latest);
        };
        match observation_of(row, zone) {
            Some(observation) => latest.observations.push(observation),
            None => latest.skipped += 1,
        }
    }
    latest.truncated = rows.next()?.is_some();
    Ok(latest)
}

fn history(db: &Connection, machine: &str, zone: &TimeZone) -> Result<Vec<ExecutorObservation>, StoreFailure> {
    let columns = observed_columns(db)?;
    let mut select = db.prepare(&format!(
        "SELECT {columns} FROM executor_observations WHERE machine_id = ? ORDER BY observed_at DESC, id DESC LIMIT ?"
    ))?;
    let observations = select.query_map(params![machine, MAX_OBSERVATIONS], |row| Ok(observation_of(row, zone)))?;
    let observations = observations.collect::<Result<Vec<_>, _>>()?;
    Ok(observations.into_iter().flatten().collect())
}

fn changes(db: &Connection, machine: &str, zone: &TimeZone) -> Result<Vec<AccountChange>, StoreFailure> {
    if !has_table(db, "executor_account_changes")? {
        return Ok(Vec::new());
    }
    let mut select = db.prepare(
        "SELECT machine_id, harness, account_fingerprint, observed_at, changed_at
         FROM executor_account_changes WHERE machine_id = ? ORDER BY harness LIMIT ?",
    )?;
    let changes = select.query_map(params![machine, MAX_CLIENTS], |row| Ok(change_of(row, zone)))?;
    let changes = changes.collect::<Result<Vec<_>, _>>()?;
    Ok(changes.into_iter().flatten().collect())
}

/// A store that no engine opened since accounts are told apart has no column for them.
fn observed_columns(db: &Connection) -> Result<String, StoreFailure> {
    let has_account = columns_of(db, "executor_observations")?
        .iter()
        .any(|column| column == "account_fingerprint");
    let account = if has_account { "account_fingerprint" } else { "NULL" };
    Ok(format!(
        "machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, auth_method,
           {account} AS account_fingerprint, outcome"
    ))
}

/// `None` when a value is of another kind, or a word that nobody knows.
fn observation_of(row: &Row<'_>, zone: &TimeZone) -> Option<ExecutorObservation> {
    let observation = ExecutorObservation {
        account_fingerprint: text_or_null(row, "account_fingerprint")?,
        auth_evidence: text(row, "auth_evidence")?,
        auth_method: text_or_null(row, "auth_method")?,
        auth_state: AuthState::parse(&text(row, "auth_state")?)?,
        binary_path: text_or_null(row, "binary_path")?,
        harness: ExecutorHarness::parse(&text(row, "harness")?)?,
        machine_id: text(row, "machine_id")?,
        observed_at: instant(&text(row, "observed_at")?, zone)?,
        outcome: ObservationOutcome::parse(&text(row, "outcome")?)?,
        version: text_or_null(row, "version")?,
    };
    Some(observation).filter(ExecutorObservation::is_sound)
}

fn change_of(row: &Row<'_>, zone: &TimeZone) -> Option<AccountChange> {
    if !is_fingerprint(&text(row, "account_fingerprint")?) {
        return None;
    }
    instant(&text(row, "observed_at")?, zone)?;
    let changed_at = match text_or_null(row, "changed_at")? {
        Some(changed_at) => Some(instant(&changed_at, zone)?),
        None => None,
    };
    Some(AccountChange {
        changed_at,
        harness: ExecutorHarness::parse(&text(row, "harness")?)?,
        machine_id: text(row, "machine_id").filter(|machine| !machine.is_empty())?,
    })
}

fn text(row: &Row<'_>, column: &str) -> Option<String> {
    text_or_null(row, column).flatten()
}

fn text_or_null(row: &Row<'_>, column: &str) -> Option<Option<String>> {
    match row.get_ref(column).ok()? {
        ValueRef::Null => Some(None),
        ValueRef::Text(text) => Some(Some(String::from_utf8_lossy(text).into_owned())),
        ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => None,
    }
}

fn instant(text: &str, zone: &TimeZone) -> Option<Instant> {
    Instant::from_ms(instant_ms_in(text, zone)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FINGERPRINT: &str = "0123456789abcdef";

    fn store() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        for schema in [
            include_str!("../../ai-usage-store-writer/src/schema/base.sql"),
            include_str!("../../ai-usage-store-writer/src/schema/executor_account_changes.sql"),
        ] {
            db.execute_batch(schema).unwrap();
        }
        db
    }

    /// Stores an observation, which its version names.
    fn observe(db: &Connection, machine: &str, harness: &str, observed_at: &str, evidence: &str, version: &str) {
        db.execute(
            "INSERT INTO executor_observations
               (machine_id, harness, observed_at, auth_state, auth_evidence, account_fingerprint, outcome, version)
             VALUES (?, ?, ?, 'logged-in', ?, ?, 'observed', ?)",
            (machine, harness, observed_at, evidence, FINGERPRINT, version),
        )
        .unwrap();
    }

    fn versions(observations: &[ExecutorObservation]) -> Vec<&str> {
        observations.iter().filter_map(|seen| seen.version.as_deref()).collect()
    }

    #[test]
    fn the_last_row_of_a_client_tells_what_it_is_or_nothing_does() {
        let db = store();
        for (machine, harness, observed_at, evidence, version) in [
            ("desk", "claude-code", "2026-07-01T09:00:00.000Z", "exit 0", "first"),
            (
                "desk",
                "claude-code",
                "2026-07-01T10:00:00.000Z",
                "exit 0",
                "of one moment",
            ),
            (
                "desk",
                "claude-code",
                "2026-07-01T10:00:00.000Z",
                "exit 0",
                "of the same moment",
            ),
            ("desk", "codex", "2026-07-01T09:00:00.000Z", "exit 0", "sound"),
            ("desk", "codex", "2026-07-01T10:00:00.000Z", " ", "unsound"),
            (
                "laptop",
                "claude-code",
                "2026-07-01T11:00:00.000Z",
                "exit 0",
                "elsewhere",
            ),
        ] {
            observe(&db, machine, harness, observed_at, evidence, version);
        }
        let last = latest(&db, Some("desk"), &TimeZone::UTC).unwrap();
        assert_eq!(versions(&last.observations), ["of the same moment"]);
        assert_eq!(last.observations[0].account_fingerprint.as_deref(), Some(FINGERPRINT));
        assert_eq!((last.skipped, last.truncated), (1, false));
        let kept = history(&db, "desk", &TimeZone::UTC).unwrap();
        assert_eq!(
            versions(&kept),
            ["of the same moment", "of one moment", "sound", "first"]
        );
    }

    #[test]
    fn a_store_from_before_the_accounts_has_none() {
        let db = store();
        observe(&db, "desk", "codex", "2026-07-01 10:00:00", "exit 0", "before");
        db.execute_batch(
            "ALTER TABLE executor_observations DROP COLUMN account_fingerprint; DROP TABLE executor_account_changes;",
        )
        .unwrap();
        let kept = history(&db, "desk", &TimeZone::UTC).unwrap();
        let seen: Vec<_> = kept
            .iter()
            .map(|seen| (seen.observed_at.to_string(), &seen.account_fingerprint))
            .collect();
        assert_eq!(seen, [("2026-07-01T10:00:00.000Z".to_owned(), &None)]);
        assert_eq!(changes(&db, "desk", &TimeZone::UTC).unwrap(), []);
    }

    #[test]
    fn a_change_of_account_that_cannot_be_read_is_left_out() {
        let day = "2026-07-01T10:00:00.000Z";
        for (fingerprint, observed_at, changed_at, expected) in [
            (FINGERPRINT, day, Some(day), Some(Some(day))),
            (FINGERPRINT, day, None, Some(None)),
            (FINGERPRINT, day, Some("yesterday"), None),
            (FINGERPRINT, "yesterday", Some(day), None),
            ("0123456789ABCDEF", day, Some(day), None),
        ] {
            let db = store();
            db.execute(
                "INSERT INTO executor_account_changes VALUES ('desk', 'codex', ?, ?, ?)",
                (fingerprint, observed_at, changed_at),
            )
            .unwrap();
            let changed = changes(&db, "desk", &TimeZone::UTC).unwrap();
            let changed: Vec<_> = changed
                .iter()
                .map(|change| change.changed_at.map(|at| at.to_string()))
                .collect();
            let expected: Vec<_> = expected.into_iter().map(|at| at.map(str::to_owned)).collect();
            assert_eq!(
                changed, expected,
                "{fingerprint} seen {observed_at}, changed {changed_at:?}"
            );
            assert_eq!(changes(&db, "laptop", &TimeZone::UTC).unwrap(), []);
        }
    }
}
