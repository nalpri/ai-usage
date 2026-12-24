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

#[cfg(test)]
mod tests {
    use super::*;

    /// The number of a row says when it was stored, and not when the client was seen.
    #[test]
    fn a_change_has_the_date_at_which_the_new_account_was_seen_first() -> Result<(), StoreFailure> {
        let store = Connection::open_in_memory()?;
        store.execute_batch(include_str!("../schema/base.sql"))?;
        for (harness, day, account) in [
            ("codex", 3, "b"),
            ("codex", 2, "b"),
            ("codex", 1, "a"),
            ("claude-code", 1, "a"),
            ("claude-code", 1, "b"),
        ] {
            store.execute(
                "INSERT INTO executor_observations
                   (machine_id, harness, observed_at, auth_state, auth_evidence, account_fingerprint, outcome)
                 VALUES ('machine', ?, '2026-07-0' || ? || 'T00:00:00.000Z', 'logged-in', 'exit 0', ?, 'observed')",
                (harness, day, account.repeat(16)),
            )?;
        }
        assert!(create(&store)?);
        let mut select = store.prepare(
            "SELECT harness, substr(account_fingerprint, 1, 1), substr(observed_at, 1, 10), substr(changed_at, 1, 10)
             FROM executor_account_changes ORDER BY harness",
        )?;
        let accounts = select.query_map([], |row| Ok([row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?]))?;
        let accounts = accounts.collect::<Result<Vec<[String; 4]>, _>>()?;
        let expected = [
            ["claude-code", "b", "2026-07-01", "2026-07-01"],
            ["codex", "b", "2026-07-03", "2026-07-02"],
        ];
        assert_eq!(accounts, expected);
        Ok(())
    }

    #[test]
    fn a_time_without_an_offset_is_one_of_this_place() -> Result<(), rusqlite::Error> {
        let paris = TimeZone::get("Europe/Paris").ok();
        let read = "SELECT NULL AS account_fingerprint, 'exit 0' AS auth_evidence, NULL AS auth_method,
                      'unknown' AS auth_state, NULL AS binary_path, 'codex' AS harness, 'machine' AS machine_id,
                      '2026-07-01 10:00:00' AS observed_at, 'observed' AS outcome, NULL AS version";
        for (zone, expected) in [
            (paris, "2026-07-01T08:00:00.000Z"),
            (Some(TimeZone::UTC), "2026-07-01T10:00:00.000Z"),
        ] {
            let zone = zone.expect("the zone is known");
            let store = Connection::open_in_memory()?;
            let observation = store.query_row(read, [], |row| Ok(observation_of(row, &zone)))?;
            let observed_at = observation.map(|observation| observation.observed_at.to_string());
            assert_eq!(observed_at.as_deref(), Some(expected));
        }
        Ok(())
    }
}
