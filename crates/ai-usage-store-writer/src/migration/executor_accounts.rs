//! The account each harness was last seen signed in to, and since when: what the store knew before it had a table for it
//! is read from the observations it kept.

use std::collections::HashMap;

use ai_usage_domain::quota::instant::{instant_ms_in, instant_text};
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use ai_usage_store::quota_observation::is_javascript_space;
use ai_usage_store::schema::has_table;
use jiff::tz::TimeZone;
use rusqlite::{Connection, Row, params};

const MAX_TEXT: usize = 256;
const MAX_AUTH_METHOD: usize = 64;
const MAX_PATH: usize = 4096;

#[derive(Clone, Debug, Eq, PartialEq)]
struct Account {
    fingerprint: String,
    /// The last time this account was seen.
    observed_at: String,
    /// The last time another account was seen before it.
    changed_at: Option<String>,
}

/// Makes the table when it is missing, and fills it. `true` when it made it.
pub(super) fn create(store: &Connection) -> Result<bool, StoreFailure> {
    let is_missing = !has_table(store, "executor_account_changes")?;
    store.execute_batch(include_str!("../schema/executor_account_changes.sql"))?;
    if !is_missing {
        return Ok(false);
    }
    // In the order of the first observation of each, which is the order of the rows.
    let mut order: Vec<(String, String)> = Vec::new();
    let mut accounts: HashMap<(String, String), Account> = HashMap::new();
    let mut select = store.prepare(
        "SELECT machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, auth_method,
           account_fingerprint, outcome
         FROM executor_observations
         ORDER BY machine_id, harness, observed_at ASC, id ASC",
    )?;
    let zone = time_zone::of_host();
    let mut rows = select.query([])?;
    while let Some(row) = rows.next()? {
        let Some((machine, harness, fingerprint, observed_at)) = signed_in(row, &zone) else {
            continue;
        };
        let executor = (machine, harness);
        if let Some(account) = accounts.get_mut(&executor) {
            advance(account, fingerprint, observed_at);
        } else {
            order.push(executor.clone());
            let account = Account {
                fingerprint,
                observed_at,
                changed_at: None,
            };
            accounts.insert(executor, account);
        }
    }
    let mut insert = store.prepare(
        "INSERT INTO executor_account_changes (machine_id, harness, account_fingerprint, observed_at, changed_at)
         VALUES (?, ?, ?, ?, ?)",
    )?;
    for executor in order {
        if let Some(account) = accounts.get(&executor) {
            insert.execute(params![
                executor.0,
                executor.1,
                account.fingerprint,
                account.observed_at,
                account.changed_at
            ])?;
        }
    }
    Ok(true)
}

/// Takes in one observation of an account. Two canonical instants compare as their texts do.
fn advance(account: &mut Account, fingerprint: String, observed_at: String) {
    if fingerprint == account.fingerprint {
        if observed_at > account.observed_at {
            account.observed_at = observed_at;
        }
    } else if observed_at >= account.observed_at {
        *account = Account {
            fingerprint,
            changed_at: Some(observed_at.clone()),
            observed_at,
        };
    } else if account
        .changed_at
        .as_ref()
        .is_none_or(|changed_at| observed_at >= *changed_at)
    {
        // Another account, seen before this one was last seen: the change was no later than that.
        account.changed_at = Some(account.observed_at.clone());
    }
}

/// The machine, the harness, the account and the instant of an observation that keeps every rule and names an account.
/// The instant may be a day alone, or a time of this zone.
fn signed_in(row: &Row<'_>, zone: &TimeZone) -> Option<(String, String, String, String)> {
    let text = |column: &str| row.get_ref(column).ok()?.as_str().ok();
    let is_absent = |column: &str| {
        row.get_ref(column)
            .is_ok_and(|value| value == rusqlite::types::ValueRef::Null)
    };
    let is_text = |column: &str, maximum: usize| text(column).is_some_and(|text| is_printable(text, maximum));
    let is_valid = is_text("machine_id", MAX_TEXT)
        && is_text("auth_evidence", MAX_TEXT)
        && (is_absent("auth_method") || is_text("auth_method", MAX_AUTH_METHOD))
        && (is_absent("binary_path") || is_text("binary_path", MAX_PATH))
        && (is_absent("version") || is_text("version", MAX_TEXT))
        && ["claude-code", "codex"].contains(&text("harness")?)
        && ["logged-in", "logged-out", "unknown"].contains(&text("auth_state")?)
        && ["observed", "unavailable", "timeout", "invalid"].contains(&text("outcome")?);
    let observed_at = instant_ms_in(text("observed_at")?, zone).and_then(instant_text)?;
    let fingerprint = text("account_fingerprint")
        .filter(|text| text.len() == 16 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))?;
    is_valid.then_some(())?;
    Some((
        text("machine_id")?.to_owned(),
        text("harness")?.to_owned(),
        fingerprint.to_owned(),
        observed_at,
    ))
}

/// Text that is not blank and holds no control character, up to a number of UTF-16 units.
fn is_printable(text: &str, maximum: usize) -> bool {
    !text.chars().all(is_javascript_space)
        && text.encode_utf16().count() <= maximum
        && !text.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_barrier_only_grows() {
        let seen = |fingerprint: &str, observed_at: &str, changed_at: Option<&str>| Account {
            fingerprint: fingerprint.to_owned(),
            observed_at: observed_at.to_owned(),
            changed_at: changed_at.map(str::to_owned),
        };
        for (before, fingerprint, observed_at, after) in [
            (seen("a", "2", None), "a", "3", seen("a", "3", None)),
            (seen("a", "2", None), "a", "1", seen("a", "2", None)),
            (seen("a", "2", None), "b", "2", seen("b", "2", Some("2"))),
            (seen("a", "2", None), "b", "3", seen("b", "3", Some("3"))),
            // An older observation of another account comes late.
            (seen("a", "3", None), "b", "2", seen("a", "3", Some("3"))),
            (seen("a", "5", Some("3")), "b", "4", seen("a", "5", Some("5"))),
            (seen("a", "5", Some("3")), "b", "2", seen("a", "5", Some("3"))),
        ] {
            let mut account = before.clone();
            advance(&mut account, fingerprint.to_owned(), observed_at.to_owned());
            assert_eq!(account, after, "{before:?} then {fingerprint} at {observed_at}");
        }
    }
}
