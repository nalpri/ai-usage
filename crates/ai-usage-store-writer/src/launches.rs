//! Which Session started which one, and which ones it wrote to. The counterpart of `session-launch-edge-store.ts` in
//! `packages/usage-store`.
//!
//! A launch outlives the transcript that named it: nothing is deleted here, so one that a later pass no longer sees stays.
//! No report shows it, so no change of it makes another report.

use ai_usage_domain::launch_evidence::{Launch, LaunchEvidence, is_id};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, params};

use crate::StoreWriter;

const RECORD: &str = "importSessionLaunchEvidence";
/// Sessions that one transaction may have. What a pass found comes in as many transactions as it takes.
pub const MAX_SESSIONS: usize = 512;
/// How a launch is known: by a call in a transcript of Claude Code. Nothing else tells of one.
const EVIDENCE: &str = "claude-tool-call";

/// Records what is known of the launches of these Sessions, in one transaction. What is known already is not written again.
///
/// Gives the number of Sessions whose evidence is unsound. Nothing of them is stored.
pub fn record_launches(
    writer: &mut StoreWriter,
    machine_id: &str,
    harness_key: &str,
    evidence: &[LaunchEvidence],
    observed_at: Timestamp,
) -> Result<usize, StoreError> {
    if !is_id(machine_id) || !is_id(harness_key) || evidence.len() > MAX_SESSIONS {
        let refused = StoreFailure::stated(
            StoreErrorReason::InvalidInput,
            "Invalid or over-bound session launch evidence import",
        );
        return Err(StoreError::writing(RECORD, writer.path(), refused));
    }
    let observed_at = format!("{observed_at:.3}");
    writer.transaction(RECORD, |transaction| {
        let mut unsound = 0;
        for session in evidence {
            if !session.is_sound() {
                unsound += 1;
                continue;
            }
            let of = [machine_id, harness_key, &session.parent_session_id];
            record_session(transaction, of, session.is_complete, &observed_at)?;
            for launch in &session.launches {
                record_launch(transaction, of, launch, &observed_at)?;
            }
        }
        Ok(unsound)
    })
}

/// The last pass says whether launches may be missing, also when an earlier one had seen them all.
fn record_session(
    store: &Connection,
    [machine_id, harness_key, session_id]: [&str; 3],
    is_complete: bool,
    observed_at: &str,
) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(
            "INSERT INTO session_launch_edge_sessions
               (machine_id, harness_key, parent_source_session_id, complete, first_observed_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT DO UPDATE SET complete = excluded.complete WHERE complete IS NOT excluded.complete",
        )?
        .execute(params![machine_id, harness_key, session_id, is_complete, observed_at])
        .map(drop)
}

/// A Session that was known to be started is never forgotten for one that this pass cannot name.
fn record_launch(
    store: &Connection,
    [machine_id, harness_key, session_id]: [&str; 3],
    launch: &Launch,
    observed_at: &str,
) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(
            "INSERT INTO session_launch_edges
               (machine_id, harness_key, parent_source_session_id, launch_key, kind, evidence,
                child_source_session_id, occurred_at, first_observed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT DO UPDATE SET
               kind = excluded.kind,
               evidence = excluded.evidence,
               child_source_session_id = COALESCE(excluded.child_source_session_id, child_source_session_id),
               occurred_at = excluded.occurred_at
             WHERE kind IS NOT excluded.kind
               OR evidence IS NOT excluded.evidence
               OR child_source_session_id IS NOT COALESCE(excluded.child_source_session_id, child_source_session_id)
               OR occurred_at IS NOT excluded.occurred_at",
        )?
        .execute(params![
            machine_id,
            harness_key,
            session_id,
            launch.key,
            launch.kind.as_str(),
            EVIDENCE,
            launch.child_session_id,
            launch.at.to_string(),
            observed_at,
        ])
        .map(drop)
}
