//! What the Sessions of Codex asked the person. The counterpart of `codex-work-store.ts` in `packages/usage-store`.
//!
//! What a Session asked stays when its rollout is gone. Whether it asked nothing else can only be told from a pass that
//! went over all rollouts and ended well, so each Session names the last pass that saw it. The one without a name stands
//! for the last pass that began. No report shows any of it, so no change of it makes another report.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_domain::work_observation::{WorkObservation, is_id};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};
use uuid::Uuid;

use crate::StoreWriter;

const IMPORT: &str = "importCodexWorkObservations";
/// Sessions that one transaction may have. What a pass found comes in as many transactions as it takes.
pub const MAX_SESSIONS: usize = 10_000;

/// A pass over the rollouts of a machine that did not end yet.
#[derive(Debug)]
pub struct CodexWorkPass {
    machine_id: String,
    id: String,
}

impl CodexWorkPass {
    /// Begins one. From now on, until it ended, nothing can be said of what a Session did not ask.
    pub fn begin(writer: &mut StoreWriter, machine_id: &str) -> Result<Self, StoreError> {
        if !is_id(machine_id) {
            return Err(refused(writer));
        }
        let pass = Self {
            machine_id: machine_id.to_owned(),
            id: Uuid::new_v4().to_string(),
        };
        writer.transaction(IMPORT, |transaction| {
            transaction
                .prepare_cached(
                    "INSERT INTO codex_work_collection_coverage (machine_id, source_session_id, collection_id, complete)
                     VALUES (?, '', ?, 0)
                     ON CONFLICT (machine_id, source_session_id) DO UPDATE SET collection_id = excluded.collection_id, complete = 0",
                )?
                .execute([&pass.machine_id, &pass.id])?;
            Ok(())
        })?;
        Ok(pass)
    }

    /// Records what these Sessions asked, in one transaction. What is known already is not written again, and what an
    /// older copy of a Session says is left out.
    ///
    /// Gives the number of Sessions that were refused: they contradict themselves, or go on after `now`.
    pub fn record(
        &self,
        writer: &mut StoreWriter,
        sessions: &[WorkObservation],
        now: Timestamp,
    ) -> Result<usize, StoreError> {
        if sessions.len() > MAX_SESSIONS {
            return Err(refused(writer));
        }
        let now = Instant::from(now);
        writer.transaction(IMPORT, |transaction| {
            let mut refused = 0;
            for session in sessions {
                if session.is_sound() && session.last_event_at <= now {
                    self.record_session(transaction, session, now)?;
                } else {
                    refused += 1;
                }
            }
            Ok(refused)
        })
    }

    fn record_session(&self, store: &Connection, session: &WorkObservation, now: Instant) -> Result<(), StoreFailure> {
        let (machine_id, id) = (&self.machine_id, &session.source_session_id);
        let written = serde_json::to_string(session).map_err(|error| StoreFailure::corrupt(error.to_string()))?;
        let (hash, last_event_at) = (sha256_hex(&written), session.last_event_at.to_string());
        let known: Option<(bool, bool)> = store
            .prepare_cached(
                "SELECT content_hash = ?, typeof(last_event_at) = 'text' AND last_event_at > ?
                 FROM codex_work_observations WHERE machine_id = ? AND source_session_id = ?",
            )?
            .query_row([&hash, &last_event_at, machine_id, id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        let (is_known, is_older) = known.unwrap_or_default();
        if is_older {
            return Ok(());
        }
        self.cover(store, id)?;
        if is_known {
            return Ok(());
        }
        store
            .prepare_cached(
                "INSERT INTO codex_work_observations
                   (machine_id, source_session_id, observed_at, last_event_at, content_hash, observation_json)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (machine_id, source_session_id) DO UPDATE SET
                   observed_at = excluded.observed_at,
                   last_event_at = excluded.last_event_at,
                   content_hash = excluded.content_hash,
                   observation_json = excluded.observation_json",
            )?
            .execute(params![machine_id, id, now.to_string(), last_event_at, hash, written])?;
        Ok(())
    }

    /// The Session was seen by this pass, unless another one began since.
    fn cover(&self, store: &Connection, session_id: &str) -> Result<(), rusqlite::Error> {
        store
            .prepare_cached(
                "INSERT INTO codex_work_collection_coverage (machine_id, source_session_id, collection_id, complete)
                 SELECT machine_id, ?, collection_id, 1 FROM codex_work_collection_coverage
                 WHERE machine_id = ? AND source_session_id = '' AND collection_id = ?
                 ON CONFLICT (machine_id, source_session_id) DO UPDATE SET collection_id = excluded.collection_id, complete = 1",
            )?
            .execute([session_id, &self.machine_id, &self.id])
            .map(drop)
    }

    /// Every rollout was read and every Session recorded.
    pub fn complete(self, writer: &mut StoreWriter) -> Result<(), StoreError> {
        writer.transaction(IMPORT, |transaction| {
            transaction
                .prepare_cached(
                    "UPDATE codex_work_collection_coverage SET complete = 1
                     WHERE machine_id = ? AND source_session_id = '' AND collection_id = ?",
                )?
                .execute([&self.machine_id, &self.id])?;
            Ok(())
        })
    }
}

fn refused(writer: &StoreWriter) -> StoreError {
    let failure = StoreFailure::stated(
        StoreErrorReason::InvalidInput,
        "Invalid or over-bound Codex work import",
    );
    StoreError::writing(IMPORT, writer.path(), failure)
}
