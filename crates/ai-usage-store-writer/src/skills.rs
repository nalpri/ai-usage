//! Which Skills the Sessions invoked, and which ones they were offered. The counterpart of `skill-observation-store.ts` in
//! `packages/usage-store`, and of what the TypeScript engine leaves out before it stores a pass.
//!
//! An invocation is kept for ever, also when a later pass no longer sees it. That a Skill was offered says less, and every
//! Session says it of many Skills, so it is only kept for a while.

use std::cmp::Reverse;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::{Missed, SkillEvidence, SkillObservation};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::{SignedDuration, Timestamp};
use rusqlite::{Connection, params};

use crate::StoreWriter;
use crate::rows::advance_generation;

const RECORD: &str = "importSkillObservations";
const RETAIN: &str = "retainSkillObservations";

/// Observations that one pass may store.
const MAX_OBSERVATIONS: usize = 100_000;
const EXPOSURE_RETENTION: SignedDuration = SignedDuration::from_hours(400 * 24);
/// Each batch is a transaction of its own, which bounds the write-ahead log.
const RETENTION_BATCH: u32 = 20_000;

/// Records what a pass over the histories of a harness found, in one transaction. What is known already is not written again.
///
/// Gives whether a report may say something else now.
pub fn record_skills(
    writer: &mut StoreWriter,
    machine_id: &str,
    harness_key: &str,
    evidence: SkillEvidence,
    now: Timestamp,
) -> Result<bool, StoreError> {
    record_at_most(MAX_OBSERVATIONS, writer, [machine_id, harness_key], evidence, now)
}

fn record_at_most(
    most: usize,
    writer: &mut StoreWriter,
    of: [&str; 2],
    evidence: SkillEvidence,
    now: Timestamp,
) -> Result<bool, StoreError> {
    let oldest_exposure = written(now.checked_sub(EXPOSURE_RETENTION).unwrap_or(Timestamp::MIN));
    let evidence = limited(evidence, &oldest_exposure, most);
    let now = written(now);
    writer.transaction(RECORD, |transaction| {
        let mut has_changed = has_missed_something_else(transaction, of, &evidence)?;
        for observation in &evidence.observations {
            has_changed |= record(transaction, of, observation, &now)?;
        }
        record_pass(transaction, of, &evidence, &now)?;
        if has_changed {
            advance_generation(transaction)?;
        }
        Ok(has_changed)
    })
}

/// Without the exposures that are too old. When there are too many observations, the latest ones stay, and no exposure takes
/// the place of an invocation.
fn limited(evidence: SkillEvidence, oldest_exposure: &str, most: usize) -> SkillEvidence {
    // The store compares the texts of the dates, and that is not their order after the year 9999.
    let date = |observation: &SkillObservation| observation.at.to_string();
    let SkillEvidence {
        mut observations,
        mut invocations,
        mut exposures,
    } = evidence;
    observations.retain(|observation| observation.tier.is_invocation() || *date(observation) >= *oldest_exposure);
    if observations.len() > most {
        let (mut invoked, mut offered): (Vec<_>, Vec<_>) = observations
            .into_iter()
            .partition(|observation| observation.tier.is_invocation());
        let keep_latest = |observations: &mut Vec<SkillObservation>, most: usize, missed: &mut Missed| {
            observations.sort_by_cached_key(|observation| Reverse(date(observation)));
            missed.is_cut |= observations.len() > most;
            observations.truncate(most);
        };
        keep_latest(&mut invoked, most, &mut invocations);
        keep_latest(&mut offered, most - invoked.len(), &mut exposures);
        invoked.append(&mut offered);
        observations = invoked;
    }
    SkillEvidence {
        observations,
        invocations,
        exposures,
    }
}

/// Whether the last pass had missed more, or less, or there was none.
fn has_missed_something_else(
    store: &Connection,
    [machine_id, harness_key]: [&str; 2],
    evidence: &SkillEvidence,
) -> Result<bool, rusqlite::Error> {
    let SkillEvidence {
        invocations, exposures, ..
    } = evidence;
    store
        .prepare_cached(
            "SELECT NOT EXISTS (
               SELECT 1 FROM skill_observation_collection_state
               WHERE machine_id = ? AND harness_key = ?
                 AND invocation_truncated = ? AND invocation_rejected = ?
                 AND exposure_truncated = ? AND exposure_rejected = ?
             )",
        )?
        .query_row(
            params![
                machine_id,
                harness_key,
                invocations.is_cut,
                invocations.rejected,
                exposures.is_cut,
                exposures.rejected,
            ],
            |row| row.get(0),
        )
}

/// The date of the pass is stored also when nothing changed: a reader does not trust an old one.
fn record_pass(
    store: &Connection,
    [machine_id, harness_key]: [&str; 2],
    evidence: &SkillEvidence,
    now: &str,
) -> Result<(), rusqlite::Error> {
    let SkillEvidence {
        invocations, exposures, ..
    } = evidence;
    store
        .prepare_cached(
            "INSERT OR REPLACE INTO skill_observation_collection_state
               (machine_id, harness_key, invocation_truncated, invocation_rejected, exposure_truncated,
                exposure_rejected, collected_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )?
        .execute(params![
            machine_id,
            harness_key,
            invocations.is_cut,
            invocations.rejected,
            exposures.is_cut,
            exposures.rejected,
            now,
        ])
        .map(drop)
}

/// Gives whether the observation is new or says something else. What was read of it before was read worse, so it is replaced.
fn record(
    store: &Connection,
    [machine_id, harness_key]: [&str; 2],
    observation: &SkillObservation,
    now: &str,
) -> Result<bool, rusqlite::Error> {
    let written_rows = store
        .prepare_cached(
            "INSERT INTO skill_observations
               (harness_key, skill_name, tier, machine_id, session_id, observation_key, observed_at, project_path,
                resolved_path, args_present, success, first_observed_at, last_observed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)
             ON CONFLICT DO UPDATE SET
               last_observed_at = excluded.last_observed_at,
               skill_name = excluded.skill_name,
               observed_at = excluded.observed_at,
               project_path = excluded.project_path,
               resolved_path = excluded.resolved_path,
               args_present = excluded.args_present,
               success = excluded.success
             WHERE skill_name IS NOT excluded.skill_name
               OR observed_at IS NOT excluded.observed_at
               OR project_path IS NOT excluded.project_path
               OR resolved_path IS NOT excluded.resolved_path
               OR args_present IS NOT excluded.args_present
               OR success IS NOT excluded.success",
        )?
        .execute(params![
            harness_key,
            observation.skill,
            observation.tier.as_str(),
            machine_id,
            observation.session_id,
            observation.key,
            observation.at.to_string(),
            observation.project_path,
            observation.resolved_path,
            observation.has_arguments,
            observation.has_succeeded,
            now,
        ])?;
    Ok(written_rows > 0)
}

/// Deletes the exposures that are older than 400 days, and gives how many they were.
pub fn retain_exposures(writer: &mut StoreWriter, now: Timestamp) -> Result<usize, StoreError> {
    retain_in_batches(writer, now, RETENTION_BATCH)
}

fn retain_in_batches(writer: &mut StoreWriter, now: Timestamp, batch: u32) -> Result<usize, StoreError> {
    // A clock before 1970 is wrong, and what it says must not decide what is deleted.
    let oldest = now
        .checked_sub(EXPOSURE_RETENTION)
        .ok()
        .filter(|_| now >= Timestamp::UNIX_EPOCH);
    let Some(oldest) = oldest.map(written) else {
        let refused = StoreFailure::stated(
            StoreErrorReason::InvalidInput,
            "Skill observation retention options are invalid",
        );
        return Err(StoreError::writing(RETAIN, writer.path(), refused));
    };
    let mut deleted = 0;
    loop {
        let changed = writer.transaction(RETAIN, |transaction| {
            Ok(transaction.execute(
                "DELETE FROM skill_observations
                 WHERE id IN (
                   SELECT id FROM skill_observations
                   WHERE tier = 'exposed' AND observed_at < ?
                   LIMIT ?
                 )",
                params![oldest, batch],
            )?)
        })?;
        deleted += changed;
        if u32::try_from(changed).is_ok_and(|changed| changed < batch) {
            return Ok(deleted);
        }
    }
}

fn written(instant: Timestamp) -> String {
    Instant::from(instant).to_string()
}

#[cfg(test)]
mod tests;
