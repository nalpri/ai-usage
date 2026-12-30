//! What was observed of the clients of a machine, for whoever judges whether one of them can take a review.
//!
//! A row is checked again as it is read, and one that no observation can be is left out.

use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome, is_fingerprint};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};

use crate::schema::{columns_of, has_table};
use crate::{StoreError, StoreFailure, StoreSnapshot};

/// More clients of one machine are not read.
const MAX_CLIENTS: usize = 64;
/// The writer keeps ten observations of each client.
const MAX_OBSERVATIONS: usize = 10 * MAX_CLIENTS;

/// When a client was last seen signed in to another account than before. The store remembers it for longer than the
/// observations that it comes from.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountChange {
    /// `None` when it was only ever seen with one account.
    pub changed_at: Option<Instant>,
    pub harness: ExecutorHarness,
    pub machine_id: String,
}

/// The last observation of each client of a machine. One that cannot be read leaves nothing known of its client: those
/// before it say no more how it is. `zone` is the one of this machine.
pub fn query_latest_executor_observations(
    snapshot: &StoreSnapshot,
    machine_id: &str,
    zone: &TimeZone,
) -> Result<Vec<ExecutorObservation>, StoreError> {
    snapshot.read("queryLatestExecutorObservations", |db| latest(db, machine_id, zone))
}

/// Every observation of the clients of a machine that the store still has, the last ones first.
pub fn query_executor_observation_history(
    snapshot: &StoreSnapshot,
    machine_id: &str,
    zone: &TimeZone,
) -> Result<Vec<ExecutorObservation>, StoreError> {
    snapshot.read("queryExecutorObservationHistory", |db| history(db, machine_id, zone))
}

/// None at all from a store that no engine has opened since it has a table for them.
pub fn query_executor_account_changes(
    snapshot: &StoreSnapshot,
    machine_id: &str,
    zone: &TimeZone,
) -> Result<Vec<AccountChange>, StoreError> {
    snapshot.read("queryExecutorAccountChanges", |db| {
        account_changes(db, machine_id, zone)
    })
}

fn latest(db: &Connection, machine_id: &str, zone: &TimeZone) -> Result<Vec<ExecutorObservation>, StoreFailure> {
    let from = "(SELECT *, ROW_NUMBER() OVER (PARTITION BY harness ORDER BY observed_at DESC, id DESC) AS recency
                 FROM executor_observations WHERE machine_id = ?)
                WHERE recency = 1 ORDER BY harness";
    observations(db, from, machine_id, MAX_CLIENTS, zone)
}

fn history(db: &Connection, machine_id: &str, zone: &TimeZone) -> Result<Vec<ExecutorObservation>, StoreFailure> {
    let from = "executor_observations WHERE machine_id = ? ORDER BY observed_at DESC, id DESC";
    observations(db, from, machine_id, MAX_OBSERVATIONS, zone)
}

fn observations(
    db: &Connection,
    from: &str,
    machine_id: &str,
    limit: usize,
    zone: &TimeZone,
) -> Result<Vec<ExecutorObservation>, StoreFailure> {
    // A store that no engine has opened since the accounts are observed has none.
    let has_accounts = columns_of(db, "executor_observations")?
        .iter()
        .any(|column| column == "account_fingerprint");
    let account = if has_accounts {
        "account_fingerprint"
    } else {
        "NULL AS account_fingerprint"
    };
    let mut select = db.prepare(&format!(
        "SELECT machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, auth_method,
           {account}, outcome
         FROM {from} LIMIT {limit}"
    ))?;
    let observations = select.query_map([machine_id], |row| Ok(observation_of(row, zone)))?;
    let observations = observations.collect::<Result<Vec<_>, _>>()?;
    let sound = observations.into_iter().flatten().filter(ExecutorObservation::is_sound);
    Ok(sound.collect())
}

/// `None` when one of its values is of another kind. Its date may be a time of this zone.
fn observation_of(row: &Row<'_>, zone: &TimeZone) -> Option<ExecutorObservation> {
    Some(ExecutorObservation {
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
    })
}

fn account_changes(db: &Connection, machine_id: &str, zone: &TimeZone) -> Result<Vec<AccountChange>, StoreFailure> {
    if !has_table(db, "executor_account_changes")? {
        return Ok(Vec::new());
    }
    let mut select = db.prepare(&format!(
        "SELECT machine_id, harness, account_fingerprint, observed_at, changed_at
         FROM executor_account_changes WHERE machine_id = ? ORDER BY harness LIMIT {MAX_CLIENTS}"
    ))?;
    let changes = select.query_map([machine_id], |row| Ok(account_change_of(row, zone)))?;
    Ok(changes.collect::<Result<Vec<_>, _>>()?.into_iter().flatten().collect())
}

fn account_change_of(row: &Row<'_>, zone: &TimeZone) -> Option<AccountChange> {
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
        machine_id: text(row, "machine_id").filter(|machine_id| !machine_id.is_empty())?,
    })
}

fn text(row: &Row<'_>, column: &str) -> Option<String> {
    row.get_ref(column).ok()?.as_str().ok().map(str::to_owned)
}

fn text_or_null(row: &Row<'_>, column: &str) -> Option<Option<String>> {
    if row.get_ref(column).ok()? == ValueRef::Null {
        return Some(None);
    }
    text(row, column).map(Some)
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
            include_str!("../../../ai-usage-store-writer/src/schema/base.sql"),
            include_str!("../../../ai-usage-store-writer/src/schema/executor_account_changes.sql"),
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
        let last = latest(&db, "desk", &TimeZone::UTC).unwrap();
        assert_eq!(versions(&last), ["of the same moment"]);
        assert_eq!(last[0].account_fingerprint.as_deref(), Some(FINGERPRINT));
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
        assert_eq!(account_changes(&db, "desk", &TimeZone::UTC).unwrap(), []);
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
            let changes = account_changes(&db, "desk", &TimeZone::UTC).unwrap();
            let changed: Vec<_> = changes
                .iter()
                .map(|change| change.changed_at.map(|at| at.to_string()))
                .collect();
            let expected: Vec<_> = expected.into_iter().map(|at| at.map(str::to_owned)).collect();
            assert_eq!(
                changed, expected,
                "{fingerprint} seen {observed_at}, changed {changed_at:?}"
            );
            assert_eq!(account_changes(&db, "laptop", &TimeZone::UTC).unwrap(), []);
        }
    }
}
