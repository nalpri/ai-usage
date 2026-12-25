//! Taking in the file of another machine: what would change, and the change itself. The counterpart of `peer-merge.ts` in
//! `packages/usage-store`.
//!
//! Nothing is stored that nobody saw before. A preview counts what would change and gives a proof of it, and a
//! confirmation has to bring that proof back: it holds for this file and for the store as it was then.

mod classify;
mod proof;

use std::path::Path;

use ai_usage_domain::stored_row::{RowMachine, RowStatus};
use ai_usage_store::peer_bundle::{PeerBundle, PeerSavings};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot, private_files};
use jiff::Timestamp;
use rusqlite::Connection;

use crate::StoreWriter;
use crate::rows::savings::{self, Kept, Savings};
use crate::rows::write::{Authority, Written, insert, mark_seen, update};
use crate::rows::{advance_fleet_generation, advance_generation, keep_fleet_order};
use classify::{Class, Classified};

pub use classify::MergeCounts;

const PREVIEW: &str = "previewPeerMergeBundle";
const CONFIRM: &str = "confirmPeerMergeBundle";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MergePreview {
    pub counts: MergeCounts,
    /// What has to come back with the confirmation.
    pub confirmation_token: String,
}

/// Says what the file would change, and changes nothing. `local_machine` is the identity of the machine whose store this
/// is: its own file is refused.
pub fn preview(
    snapshot: &StoreSnapshot,
    bundle: &PeerBundle,
    local_machine: &str,
    now: Timestamp,
) -> Result<MergePreview, StoreError> {
    snapshot.read(PREVIEW, |store| {
        savings_of(bundle, local_machine)?;
        let generation = proof::generation(store)?;
        let classified = classify::classify(store, bundle, now)?;
        Ok(MergePreview {
            counts: MergeCounts::of(&classified),
            confirmation_token: proof::token(store, bundle, generation, &TextOrder::new()?)?,
        })
    })
}

/// Stores the rows of the file in one transaction, when the store is the one that the preview saw. All of them are stored,
/// or nothing is.
///
/// `database` is the path by which the person knows the store. When it leads to other files by now, or others may open
/// them, nobody knows any more what the preview saw.
pub fn confirm(
    writer: &mut StoreWriter,
    database: &Path,
    bundle: &PeerBundle,
    local_machine: &str,
    confirmation_token: &str,
    now: Timestamp,
) -> Result<MergeCounts, StoreError> {
    let held = writer.held();
    writer.transaction(CONFIRM, |store| {
        let savings = savings_of(bundle, local_machine)?;
        private_files::absolute(database)
            .and_then(|database| private_files::require_unchanged(&database, held))
            .map_err(|_| stale())?;
        let generation = proof::generation_of_this_version(store)?;
        if proof::token(store, bundle, generation, &TextOrder::new()?)? != confirmation_token {
            return Err(stale());
        }
        let classified = classify::classify(store, bundle, now)?;
        store_rows(store, bundle, &classified, &savings, &format!("{now:.3}"))?;
        Ok(MergeCounts::of(&classified))
    })
}

/// What RTK saved in each row. A file of this machine is refused, and so is one with counts that no report could show.
fn savings_of(bundle: &PeerBundle, local_machine: &str) -> Result<Vec<Option<Savings>>, StoreFailure> {
    if bundle.machine.id == local_machine {
        return Err(StoreFailure::stated(
            StoreErrorReason::SelfImport,
            "Cannot import a peer merge bundle from the local machine.",
        ));
    }
    let savings = bundle.rows.iter().map(|row| match &row.savings {
        PeerSavings::None => Ok(None),
        PeerSavings::Known(savings) => Ok(Some(Savings::from(savings.clone()))),
        PeerSavings::Unusable => Err(savings::refused()),
    });
    savings.collect()
}

fn store_rows(
    store: &Connection,
    bundle: &PeerBundle,
    classified: &[Classified],
    savings: &[Option<Savings>],
    now: &str,
) -> Result<(), StoreFailure> {
    let machine = RowMachine {
        id: bundle.machine.id.clone(),
        label: bundle.machine.label.clone(),
    };
    let mut is_report_changed = false;
    for ((row, said), savings) in bundle.rows.iter().zip(classified).zip(savings) {
        is_report_changed |= said.is_report_changed;
        if said.is_kept {
            continue;
        }
        let row = &row.columns;
        let written = Written {
            row,
            machine: &machine,
            authority: Authority::PortableOpaque,
            now,
        };
        match said.class {
            Class::Inserted => insert(store, &written)?,
            Class::Unchanged if said.is_name_missing => update(store, &written)?,
            Class::Unchanged if said.is_fleet_changed => mark_seen(store, &row.row_key, &machine, now)?,
            Class::Unchanged => {}
            Class::Updated | Class::Superseded | Class::Deleted => update(store, &written)?,
        }
        if let Some(savings) = savings {
            let kept = savings::keep(store, &row.row_key, savings, now)?;
            is_report_changed |= row.status == RowStatus::Active && kept != Kept::Unchanged;
        }
    }
    if is_report_changed {
        advance_generation(store)?;
    }
    if classified.iter().any(|said| said.is_fleet_changed) {
        // The TypeScript application does not find a machine whose identity was cut inside a character among those that have a
        // place. It gives it one when another machine comes.
        if bundle.is_id_exact {
            keep_fleet_order(store, &machine.id)?;
        }
        advance_fleet_generation(store)?;
    }
    Ok(())
}

fn stale() -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::PreviewStale,
        "The usage-store state changed after preview; create a new preview before confirming.",
    )
}
