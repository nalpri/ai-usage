//! The account each client was last seen signed in to, and since when: what the store knew before it had a table for it
//! is read from the observations it kept.

use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use ai_usage_store::schema::has_table;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};

use crate::executors::note_account;

/// Makes the table when it is missing, and fills it. `true` when it made it.
pub(super) fn create(store: &Connection) -> Result<bool, StoreFailure> {
    let is_missing = !has_table(store, "executor_account_changes")?;
    store.execute_batch(include_str!("../schema/executor_account_changes.sql"))?;
    if !is_missing {
        return Ok(false);
    }
    let mut select = store.prepare(
        "SELECT machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, auth_method,
           account_fingerprint, outcome
         FROM executor_observations
         ORDER BY machine_id, harness, observed_at ASC, id ASC",
    )?;
    let zone = time_zone::of_host();
    let mut rows = select.query([])?;
    while let Some(row) = rows.next()? {
        if let Some(observation) = observation_of(row, &zone).filter(ExecutorObservation::is_sound) {
            note_account(store, &observation)?;
        }
    }
    Ok(true)
}

/// An observation as it was stored, unless one of its values is of another kind. Its date may be a day alone, or a time of
/// this zone.
fn observation_of(row: &Row<'_>, zone: &TimeZone) -> Option<ExecutorObservation> {
    let text = |column: &str| row.get_ref(column).ok()?.as_str().ok().map(str::to_owned);
    let text_or_null = |column: &str| {
        if row.get_ref(column).ok()? == ValueRef::Null {
            return Some(None);
        }
        text(column).map(Some)
    };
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
