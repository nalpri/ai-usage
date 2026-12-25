//! Which clients a machine has, and the account each one is signed in to. The counterpart of
//! `executor-observation-store.ts` in `packages/usage-store`.
//!
//! No report shows an observation, so none makes another report. Only the last ones of a client stay. When its account
//! last changed is kept beside them, for as long as the store: a quota that was read before that is of another account,
//! however many observations of the new one follow.

use ai_usage_domain::executor::ExecutorObservation;
use ai_usage_store::{StoreError, StoreFailure};
use rusqlite::{Connection, OptionalExtension as _, params};

use crate::StoreWriter;

const RECORD: &str = "importExecutorObservations";
/// Observations that stay of one client of one machine.
const RETAINED: u32 = 10;

/// Stores observations in their order, in one transaction. Gives how many: one that is unsound is left out.
pub fn record_observations(writer: &mut StoreWriter, observations: &[ExecutorObservation]) -> Result<u64, StoreError> {
    writer.transaction(RECORD, |transaction| {
        let sound = || observations.iter().filter(|observation| observation.is_sound());
        let mut stored = 0;
        for observation in sound() {
            insert(transaction, observation)?;
            note_account(transaction, observation)?;
            stored += 1;
        }
        // Only now, so that no row takes the number of one that was deleted meanwhile.
        for observation in sound() {
            retain(transaction, observation)?;
        }
        Ok(stored)
    })
}

fn insert(store: &Connection, observation: &ExecutorObservation) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(
            "INSERT INTO executor_observations
               (machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, auth_method,
                account_fingerprint, outcome)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?
        .execute(params![
            observation.machine_id,
            observation.harness.as_str(),
            observation.observed_at.to_string(),
            observation.binary_path,
            observation.version,
            observation.auth_state.as_str(),
            observation.auth_evidence,
            observation.auth_method,
            observation.account_fingerprint,
            observation.outcome.as_str(),
        ])
        .map(drop)
}

fn retain(store: &Connection, observation: &ExecutorObservation) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(
            "DELETE FROM executor_observations
             WHERE machine_id = ?1 AND harness = ?2 AND id NOT IN (
               SELECT id FROM executor_observations
               WHERE machine_id = ?1 AND harness = ?2
               ORDER BY observed_at DESC, id DESC
               LIMIT ?3
             )",
        )?
        .execute(params![observation.machine_id, observation.harness.as_str(), RETAINED])
        .map(drop)
}

/// The account that a client was last seen signed in to. The dates are canonical, so they compare as their texts do.
#[derive(Clone, Debug, Eq, PartialEq)]
struct Account {
    fingerprint: String,
    /// The last time this account was seen.
    observed_at: String,
    /// The last time another account was seen before it.
    changed_at: Option<String>,
}

/// Takes an observation into what is known of the account of its client. One that names no account says nothing of a
/// change.
pub(crate) fn note_account(store: &Connection, observation: &ExecutorObservation) -> Result<(), StoreFailure> {
    let Some(fingerprint) = &observation.account_fingerprint else {
        return Ok(());
    };
    let client = [observation.machine_id.as_str(), observation.harness.as_str()];
    let known = store
        .prepare_cached(
            "SELECT account_fingerprint, observed_at, changed_at FROM executor_account_changes
             WHERE machine_id = ? AND harness = ?",
        )?
        .query_row(client, |row| {
            Ok(Account {
                fingerprint: row.get(0)?,
                observed_at: row.get(1)?,
                changed_at: row.get(2)?,
            })
        })
        .optional()?;
    let account = after(known.as_ref(), fingerprint, observation.observed_at.to_string());
    if known.as_ref() != Some(&account) {
        store
            .prepare_cached(
                "INSERT INTO executor_account_changes (machine_id, harness, account_fingerprint, observed_at, changed_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (machine_id, harness) DO UPDATE SET
                   account_fingerprint = excluded.account_fingerprint,
                   observed_at = excluded.observed_at,
                   changed_at = excluded.changed_at",
            )?
            .execute(params![
                client[0],
                client[1],
                account.fingerprint,
                account.observed_at,
                account.changed_at
            ])?;
    }
    Ok(())
}

/// What is known once an account was seen. The date of the change never goes back.
fn after(known: Option<&Account>, fingerprint: &str, observed_at: String) -> Account {
    let Some(known) = known else {
        return Account {
            fingerprint: fingerprint.to_owned(),
            observed_at,
            changed_at: None,
        };
    };
    let mut account = known.clone();
    if fingerprint == known.fingerprint {
        account.observed_at = observed_at.max(account.observed_at);
    } else if observed_at >= known.observed_at {
        account = Account {
            fingerprint: fingerprint.to_owned(),
            changed_at: Some(observed_at.clone()),
            observed_at,
        };
    } else if known
        .changed_at
        .as_ref()
        .is_none_or(|changed_at| observed_at >= *changed_at)
    {
        // Another account, seen before this one was last seen: the change was no later than that.
        account.changed_at = Some(known.observed_at.clone());
    }
    account
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_date_of_a_change_never_goes_back() {
        let seen = |fingerprint: &str, observed_at: &str, changed_at: Option<&str>| Account {
            fingerprint: fingerprint.to_owned(),
            observed_at: observed_at.to_owned(),
            changed_at: changed_at.map(str::to_owned),
        };
        for (known, fingerprint, observed_at, expected) in [
            (None, "a", "2", seen("a", "2", None)),
            (Some(seen("a", "2", None)), "a", "3", seen("a", "3", None)),
            (Some(seen("a", "2", None)), "a", "1", seen("a", "2", None)),
            (Some(seen("a", "2", None)), "b", "2", seen("b", "2", Some("2"))),
            (Some(seen("a", "2", None)), "b", "3", seen("b", "3", Some("3"))),
            // An older observation of another account comes late.
            (Some(seen("a", "3", None)), "b", "2", seen("a", "3", Some("3"))),
            (Some(seen("a", "5", Some("3"))), "b", "4", seen("a", "5", Some("5"))),
            (Some(seen("a", "5", Some("3"))), "b", "3", seen("a", "5", Some("5"))),
            (Some(seen("a", "5", Some("3"))), "b", "2", seen("a", "5", Some("3"))),
        ] {
            let account = after(known.as_ref(), fingerprint, observed_at.to_owned());
            assert_eq!(account, expected, "{known:?} then {fingerprint} at {observed_at}");
        }
    }
}
