//! What the looks at checkouts found, in the store. The counterpart of the part of `work-fact-store.ts` in
//! `packages/usage-store` that is about them.
//!
//! The last looks at a directory stay, and the last one that told something. When its counts last changed is kept with
//! them, or a look that finds everything as it was would seem to be work once the older ones are gone.
//!
//! No report shows any of it, so none of it makes another report.

pub(crate) mod known;

use ai_usage_domain::checkout::{Checkout, CheckoutLook};
use ai_usage_store::StoreError;
use rusqlite::{Connection, OptionalExtension as _, params};

use crate::StoreWriter;
pub use known::{desktop_checkouts, reported_checkouts, unique_checkouts};

const IMPORT: &str = "importCheckoutStatusObservations";
/// Looks that stay of one directory.
const RETAINED: u32 = 5;

/// Stores looks at directories, no two at the same one, in one transaction. One that is unsound is left out.
pub fn import_looks(writer: &mut StoreWriter, looks: &[CheckoutLook]) -> Result<(), StoreError> {
    writer.transaction(IMPORT, |store| {
        let mut touched = Vec::new();
        for look in looks.iter().filter(|look| look.is_sound()) {
            touched.push((look, oldest_told(store, look)?));
            insert(store, look)?;
        }
        // Only now, so that no row takes the number of one that was deleted meanwhile.
        for (look, oldest) in touched {
            date_changes(store, look, oldest)?;
            retain(store, look)?;
        }
        Ok(())
    })
}

/// The oldest look at the directory that told something.
fn oldest_told(store: &Connection, look: &CheckoutLook) -> Result<Option<i64>, rusqlite::Error> {
    store
        .prepare_cached(
            "SELECT id FROM checkout_status_observations
             WHERE machine_id = ? AND checkout_path = ? AND outcome = 'observed'
             ORDER BY observed_at, id LIMIT 1",
        )?
        .query_row([&look.machine_id, &look.path], |row| row.get(0))
        .optional()
}

/// Of two looks from one moment the first one stays.
fn insert(store: &Connection, look: &CheckoutLook) -> Result<(), rusqlite::Error> {
    let checkout = look.found.as_ref().ok();
    store
        .prepare_cached(
            "INSERT OR IGNORE INTO checkout_status_observations (
               machine_id, checkout_path, observed_at, outcome, branch, head_sha, upstream, ahead, behind,
               staged_count, modified_count, untracked_count, last_commit_at, dirty
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?
        .execute(params![
            look.machine_id,
            look.path,
            look.looked_at.to_string(),
            look.outcome(),
            checkout.and_then(|checkout| checkout.branch.as_ref()),
            checkout.and_then(|checkout| checkout.head.as_ref()),
            checkout.and_then(|checkout| checkout.upstream.as_ref()),
            checkout.and_then(|checkout| checkout.ahead),
            checkout.and_then(|checkout| checkout.behind),
            checkout.map(|checkout| checkout.staged),
            checkout.map(|checkout| checkout.modified),
            checkout.map(|checkout| checkout.untracked),
            checkout
                .and_then(|checkout| checkout.last_commit_at)
                .map(|at| at.to_string()),
            checkout.map(Checkout::is_dirty),
        ])
        .map(drop)
}

/// A stored look that told something. The dates are canonical, so they compare as their texts do.
struct Told {
    id: i64,
    looked_at: String,
    counts: [Option<i64>; 5],
    counts_changed_at: Option<String>,
}

impl Told {
    /// A count that one of the two does not know has not changed.
    fn counts_otherwise(&self, other: &Self) -> bool {
        let mut counts = self.counts.iter().zip(&other.counts);
        counts.any(|(one, other)| one.is_some() && other.is_some() && one != other)
    }
}

/// Writes to each look when the counts had last changed by then.
///
/// `oldest` was the oldest look before this import. Only its date still says something of looks that are gone. The other
/// dates are found again, since a look that comes late can make a change an earlier one.
fn date_changes(store: &Connection, look: &CheckoutLook, oldest: Option<i64>) -> Result<(), rusqlite::Error> {
    let looks = store
        .prepare_cached(
            "SELECT id, observed_at, ahead, behind, staged_count, modified_count, untracked_count, counts_changed_at
             FROM checkout_status_observations
             WHERE machine_id = ? AND checkout_path = ? AND outcome = 'observed'
             ORDER BY observed_at, id",
        )?
        .query_map([&look.machine_id, &look.path], |row| {
            Ok(Told {
                id: row.get(0)?,
                looked_at: row.get(1)?,
                counts: [row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?],
                counts_changed_at: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut before: Option<&Told> = None;
    let mut changed_at: Option<&str> = None;
    for look in &looks {
        let kept = look.counts_changed_at.as_deref().filter(|_| Some(look.id) == oldest);
        match before.filter(|before| look.counts_otherwise(before)) {
            // One that comes before all others does not move the change that they knew of.
            Some(before) => {
                let kept = kept.filter(|kept| *before.looked_at < **kept && **kept <= *look.looked_at);
                changed_at = Some(kept.unwrap_or(&look.looked_at));
            }
            None => changed_at = changed_at.max(kept),
        }
        if look.counts_changed_at.as_deref() != changed_at {
            store
                .prepare_cached("UPDATE checkout_status_observations SET counts_changed_at = ? WHERE id = ?")?
                .execute(params![changed_at, look.id])?;
        }
        before = Some(look);
    }
    Ok(())
}

fn retain(store: &Connection, look: &CheckoutLook) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(
            "DELETE FROM checkout_status_observations
             WHERE machine_id = ?1 AND checkout_path = ?2
               AND id NOT IN (
                 SELECT id FROM checkout_status_observations
                 WHERE machine_id = ?1 AND checkout_path = ?2
                 ORDER BY observed_at DESC, id DESC
                 LIMIT ?3
               )
               AND id NOT IN (
                 SELECT id FROM checkout_status_observations
                 WHERE machine_id = ?1 AND checkout_path = ?2 AND outcome = 'observed'
                 ORDER BY observed_at DESC, id DESC
                 LIMIT 1
               )",
        )?
        .execute(params![look.machine_id, look.path, RETAINED])
        .map(drop)
}
