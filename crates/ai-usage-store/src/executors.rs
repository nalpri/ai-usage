//! What was last seen of the clients that review: whether each one is installed, and whether somebody is signed in to it.

use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Row, params};

use crate::schema::columns_of;
use crate::{StoreError, StoreSnapshot};

/// The most clients that one read gives. A machine has a few of them.
const MAX_CLIENTS: usize = 64;

/// The last observation of each client of each machine, in the order of the machines.
#[derive(Debug, Default)]
pub struct LatestObservations {
    pub observations: Vec<ExecutorObservation>,
    /// How many of them hold what no version of this program writes. They are counted, and not among the others.
    pub skipped: usize,
    /// Whether the store knows more clients than one read gives.
    pub truncated: bool,
}

/// `machine` leaves out the clients of the others. A time that was stored without an offset is one of `zone`.
pub fn latest_observations(
    snapshot: &StoreSnapshot,
    machine: Option<&str>,
    zone: &TimeZone,
) -> Result<LatestObservations, StoreError> {
    snapshot.read("queryLatestExecutorObservations", |db| {
        // A store that no engine opened since accounts are told apart has no column for them.
        let has_account = columns_of(db, "executor_observations")?
            .iter()
            .any(|column| column == "account_fingerprint");
        let account = if has_account { "account_fingerprint" } else { "NULL" };
        let mut select = db.prepare(&format!(
            "SELECT machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, auth_method,
               {account} AS account_fingerprint, outcome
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
            match observation_of(row, zone).filter(ExecutorObservation::is_sound) {
                Some(observation) => latest.observations.push(observation),
                None => latest.skipped += 1,
            }
        }
        latest.truncated = rows.next()?.is_some();
        Ok(latest)
    })
}

/// `None` when a value is of another kind, or a word that nobody knows.
fn observation_of(row: &Row<'_>, zone: &TimeZone) -> Option<ExecutorObservation> {
    let text_or_null = |column: &str| match row.get_ref(column).ok()? {
        ValueRef::Null => Some(None),
        ValueRef::Text(text) => Some(Some(String::from_utf8_lossy(text).into_owned())),
        ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => None,
    };
    let text = |column: &str| text_or_null(column).flatten();
    Some(ExecutorObservation {
        account_fingerprint: text_or_null("account_fingerprint")?,
        auth_evidence: text("auth_evidence")?,
        auth_method: text_or_null("auth_method")?,
        auth_state: AuthState::parse(&text("auth_state")?)?,
        binary_path: text_or_null("binary_path")?,
        harness: ExecutorHarness::parse(&text("harness")?)?,
        machine_id: text("machine_id")?,
        observed_at: Instant::from_ms(instant_ms_in(&text("observed_at")?, zone)?)?,
        outcome: ObservationOutcome::parse(&text("outcome")?)?,
        version: text_or_null("version")?,
    })
}
