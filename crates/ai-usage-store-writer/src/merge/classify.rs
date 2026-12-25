//! What each row of a file is to a store: new, changed, the same, or taken back.

use std::collections::HashMap;

use ai_usage_domain::quota::instant::instant_ms;
use ai_usage_domain::stored_row::RowStatus;
use ai_usage_store::peer_bundle::{PeerBundle, PeerRow};
use ai_usage_store::{StoreErrorReason, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};

use crate::rows::import::HEARTBEAT_MS;
use crate::rows::text_of;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct MergeCounts {
    pub deleted: usize,
    pub inserted: usize,
    /// The updated rows that the store held as replaced or retired, and that count again.
    pub reactivated: usize,
    pub superseded: usize,
    pub unchanged: usize,
    pub updated: usize,
    /// Whether the readers of the machines have something new to read.
    pub is_fleet_changed: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Class {
    Inserted,
    Updated,
    Unchanged,
    Superseded,
    Deleted,
}

#[derive(Clone, Debug)]
pub(super) struct Classified {
    pub(super) class: Class,
    /// The store keeps what it has, and nothing is written for this row.
    pub(super) is_kept: bool,
    pub(super) is_reactivated: bool,
    /// The name of the machine is missing beside the row, which an old store or a crash leaves so.
    pub(super) is_name_missing: bool,
    pub(super) is_fleet_changed: bool,
    pub(super) is_report_changed: bool,
}

/// What the store has under a key, or would have after the rows of the file that came before.
#[derive(Clone, Debug)]
struct Known {
    active_date: Option<String>,
    content_hash: Option<String>,
    /// `None` for a text that no version writes.
    status: Option<RowStatus>,
    is_from_peer: bool,
    is_local: bool,
    is_measured: bool,
    is_named: bool,
    is_same_machine: bool,
    last_seen: LastSeen,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum LastSeen {
    Now,
    At(Option<String>),
}

impl MergeCounts {
    pub(super) fn of(classified: &[Classified]) -> Self {
        let mut counts = Self::default();
        for said in classified {
            *match said.class {
                Class::Inserted => &mut counts.inserted,
                Class::Updated => &mut counts.updated,
                Class::Unchanged => &mut counts.unchanged,
                Class::Superseded => &mut counts.superseded,
                Class::Deleted => &mut counts.deleted,
            } += 1;
            counts.reactivated += usize::from(said.is_reactivated);
            counts.is_fleet_changed |= said.is_fleet_changed;
        }
        counts
    }
}

/// Classifies the rows in their order. A Session that the file has twice is held against its first row the second time.
///
/// Fails when this machine read one of the Sessions itself: what it saw is never replaced by what another machine says.
pub(super) fn classify(
    store: &Connection,
    bundle: &PeerBundle,
    now: Timestamp,
) -> Result<Vec<Classified>, StoreFailure> {
    let hour = now.as_millisecond().div_euclid(HEARTBEAT_MS);
    let now = format!("{now:.3}");
    // By the key: what is known of the row now, and whether the store held it as replaced or retired.
    let mut known: HashMap<&str, (Option<Known>, bool)> = HashMap::new();
    let mut classified = Vec::with_capacity(bundle.rows.len());
    for row in &bundle.rows {
        let (known, _) = match known.entry(&row.key) {
            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::hash_map::Entry::Vacant(entry) => {
                let stored = find(store, row, bundle)?;
                let was_retired = stored
                    .as_ref()
                    .is_some_and(|stored| matches!(stored.status, Some(RowStatus::Deleted | RowStatus::Superseded)));
                entry.insert((stored, was_retired))
            }
        };
        if known.as_ref().is_some_and(|known| known.is_local) {
            return Err(StoreFailure::stated(
                StoreErrorReason::StorageFailure,
                "A portable row collides with locally observed usage.",
            ));
        }
        classified.push(classify_row(known, row, hour, &now));
    }
    // Of the rows of one Session, the last one that changed it says whether it counts again.
    for (row, said) in bundle.rows.iter().zip(&mut classified).rev() {
        if said.class == Class::Updated
            && let Some((known, was_retired)) = known.get_mut(row.key.as_str())
        {
            let is_active = known
                .as_ref()
                .is_some_and(|known| known.status == Some(RowStatus::Active));
            said.is_reactivated = std::mem::take(was_retired) && is_active;
        }
    }
    Ok(classified)
}

fn classify_row(place: &mut Option<Known>, row: &PeerRow, hour: i64, now: &str) -> Classified {
    let columns = &row.columns;
    let is_active = columns.status == RowStatus::Active;
    let is_kept = match place {
        // A row that never counted here is no news.
        None => !is_active,
        // A row without counters never replaces one that has some.
        Some(known) => is_active && row.is_unmeasured && known.is_measured,
    };
    if is_kept {
        return Classified {
            class: Class::Unchanged,
            is_kept,
            is_reactivated: false,
            is_name_missing: false,
            is_fleet_changed: false,
            is_report_changed: false,
        };
    }
    let is_same_row = place.as_ref().is_some_and(|known| {
        known.content_hash.as_ref() == Some(&columns.content_hash)
            && known.status == Some(columns.status)
            && known.is_from_peer
    });
    let class = match (&place, columns.status) {
        (None, _) => Class::Inserted,
        (Some(_), _) if is_same_row => Class::Unchanged,
        (Some(_), RowStatus::Deleted) => Class::Deleted,
        (Some(_), RowStatus::Superseded) => Class::Superseded,
        (Some(_), RowStatus::Active) => Class::Updated,
    };
    let is_fleet_changed = place.as_ref().is_none_or(|known| {
        !known.is_named
            || known.active_date != columns.active_date
            || known.last_seen.is_before_hour(hour)
            || (class != Class::Unchanged && !known.last_seen.is_at(now))
            || !known.is_same_machine
            || !known.is_from_peer
            || known.status != Some(columns.status)
    });
    let was_active = place
        .as_ref()
        .is_some_and(|known| known.status == Some(RowStatus::Active));
    let said = Classified {
        class,
        is_kept,
        is_reactivated: false,
        is_name_missing: place.as_ref().is_some_and(|known| !known.is_named),
        is_fleet_changed,
        is_report_changed: if was_active { !is_same_row } else { is_active },
    };
    let last_seen = match place.take() {
        Some(known) if class == Class::Unchanged && !is_fleet_changed => known.last_seen,
        _ => LastSeen::Now,
    };
    *place = Some(Known {
        active_date: columns.active_date.clone(),
        content_hash: Some(columns.content_hash.clone()),
        status: Some(columns.status),
        is_from_peer: true,
        is_local: false,
        is_measured: !row.is_unmeasured,
        is_named: true,
        is_same_machine: true,
        last_seen,
    });
    said
}

impl LastSeen {
    /// A row that did not change is marked as seen once in each hour of the clock, as for the rows of this machine.
    fn is_before_hour(&self, hour: i64) -> bool {
        match self {
            Self::Now => false,
            Self::At(seen) => seen
                .as_deref()
                .and_then(instant_ms)
                .is_none_or(|seen| hour > seen.div_euclid(HEARTBEAT_MS)),
        }
    }

    fn is_at(&self, now: &str) -> bool {
        match self {
            Self::Now => true,
            Self::At(seen) => seen.as_deref() == Some(now),
        }
    }
}

fn find(store: &Connection, row: &PeerRow, bundle: &PeerBundle) -> Result<Option<Known>, StoreFailure> {
    if !row.is_key_exact {
        return Ok(None);
    }
    let machine = &bundle.machine;
    let name = if machine.label.is_empty() {
        &machine.id
    } else {
        &machine.label
    };
    let known = store
        .prepare_cached(
            "SELECT active_date, content_hash, status, source_authority,
               COALESCE(CASE WHEN json_valid(row_json) THEN json_extract(row_json, '$.usageUnavailable') = 1 END, 0),
               fleet_metadata_valid = 0, origin_machine_id = ?2 AND machine_label = ?3, last_seen_at
             FROM usage_rows
             WHERE row_key = ?1",
        )?
        .query_row(params![row.columns.row_key, machine.id, name], |columns| {
            let status = text_of(columns, 2)?;
            let authority = text_of(columns, 3)?;
            Ok(Known {
                active_date: text_of(columns, 0)?,
                content_hash: text_of(columns, 1)?,
                status: status.and_then(|status| {
                    let all = [RowStatus::Active, RowStatus::Superseded, RowStatus::Deleted];
                    all.into_iter().find(|known| known.as_str() == status)
                }),
                is_from_peer: authority.as_deref() == Some("portable-opaque"),
                is_local: authority.as_deref() == Some("local-observed"),
                is_measured: !columns.get::<_, bool>(4)?,
                is_named: !columns.get::<_, bool>(5)?,
                is_same_machine: bundle.is_id_exact && bundle.is_label_exact && columns.get(6)?,
                last_seen: LastSeen::At(text_of(columns, 7)?),
            })
        })
        .optional()?;
    Ok(known)
}
