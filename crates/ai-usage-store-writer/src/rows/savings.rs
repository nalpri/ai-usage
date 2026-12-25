//! What the RTK tool saved in a Session. It stands beside the row, so the row is the same whether RTK was read or not.

use std::collections::HashMap;
use std::ops::ControlFlow;

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, RtkSavings};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, usage_row};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};

use super::advance_generation;
use crate::StoreWriter;

const UPSERT: &str = "upsertRtkSavingsContributions";
const SOURCE: &str = "rtk.savings";
const SCHEMA_VERSION: i64 = 1;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SavingsImport {
    pub inserted: usize,
    pub unchanged: usize,
    pub updated: usize,
    /// A report made now differs from the last one.
    pub is_report_changed: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Kept {
    Inserted,
    Unchanged,
    Updated,
}

/// The savings of one row, in the text and with the digest that are stored.
pub(crate) struct Savings {
    json: String,
    content_hash: String,
}

/// Stores the savings of the rows that are named, all of them or nothing: a report never tells of a part of them. The last
/// ones that are given for a row count.
///
/// `go_on` is asked before each row is written. When it breaks, nothing is stored, and the answer is why.
pub fn store_savings<Reason>(
    writer: &mut StoreWriter,
    savings: &[(String, RtkSavings)],
    imported_at: Timestamp,
    go_on: impl Fn() -> ControlFlow<Reason>,
) -> Result<ControlFlow<Reason, SavingsImport>, StoreError> {
    let now = format!("{imported_at:.3}");
    writer.transaction_unless_given_up(UPSERT, |transaction| {
        // In the order in which the rows were first named.
        let mut places: HashMap<&str, usize> = HashMap::new();
        let mut rows: Vec<(&str, Savings)> = Vec::new();
        for (row_key, counts) in savings {
            if row_key.is_empty() {
                return Err(refused());
            }
            let counts = Savings::of(counts)?;
            let place = *places.entry(row_key).or_insert(rows.len());
            match rows.get_mut(place) {
                Some(row) => row.1 = counts,
                None => rows.push((row_key, counts)),
            }
        }
        let mut import = SavingsImport::default();
        for (row_key, counts) in rows {
            if let ControlFlow::Break(reason) = go_on() {
                return Ok(ControlFlow::Break(reason));
            }
            let is_active: bool = transaction
                .prepare_cached("SELECT EXISTS (SELECT 1 FROM usage_rows WHERE row_key = ? AND status = 'active')")?
                .query_row([row_key], |row| row.get(0))?;
            let kept = keep(transaction, row_key, &counts, &now)?;
            *match kept {
                Kept::Inserted => &mut import.inserted,
                Kept::Unchanged => &mut import.unchanged,
                Kept::Updated => &mut import.updated,
            } += 1;
            import.is_report_changed |= is_active && kept != Kept::Unchanged;
        }
        if import.is_report_changed {
            advance_generation(transaction)?;
        }
        Ok(ControlFlow::Continue(import))
    })
}

impl From<usage_row::RtkSavings> for Savings {
    /// Of counts that a report can show.
    fn from(usage_row::RtkSavings { content_hash, json }: usage_row::RtkSavings) -> Self {
        Self { json, content_hash }
    }
}

impl Savings {
    /// Refuses counts that no report could show: nothing saved, or more than JavaScript counts to.
    pub(super) fn of(counts: &RtkSavings) -> Result<Self, StoreFailure> {
        let RtkSavings {
            command_count,
            input_tokens,
            output_tokens,
            saved_tokens,
        } = *counts;
        let is_exact = [command_count, input_tokens, output_tokens, saved_tokens]
            .iter()
            .all(|count| *count <= MAX_EXACT_INTEGER);
        if !is_exact || saved_tokens == 0 {
            return Err(refused());
        }
        let json = format!(
            r#"{{"rtkCommandCount":{command_count},"rtkInputTokens":{input_tokens},"rtkOutputTokens":{output_tokens},"rtkSavedTokens":{saved_tokens}}}"#
        );
        Ok(Self {
            content_hash: sha256_hex(&json),
            json,
        })
    }
}

/// Stores the savings of one row, inside the transaction of the caller.
pub(crate) fn keep(store: &Connection, row_key: &str, savings: &Savings, now: &str) -> Result<Kept, rusqlite::Error> {
    let Savings { json, content_hash } = savings;
    let is_same: Option<bool> = store
        .prepare_cached(
            "SELECT schema_version = ? AND content_hash = ? FROM usage_row_enrichments
             WHERE row_key = ? AND source_id = ?",
        )?
        .query_row(params![SCHEMA_VERSION, content_hash, row_key, SOURCE], |row| row.get(0))
        .optional()?;
    match is_same {
        None => {
            store
                .prepare_cached(
                    "INSERT INTO usage_row_enrichments (
                       row_key, source_id, schema_version, content_hash, payload_json,
                       first_seen_at, last_seen_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6)",
                )?
                .execute(params![row_key, SOURCE, SCHEMA_VERSION, content_hash, json, now])?;
            Ok(Kept::Inserted)
        }
        Some(true) => {
            store
                .prepare_cached(
                    "UPDATE usage_row_enrichments SET last_seen_at = ? WHERE row_key = ? AND source_id = ?",
                )?
                .execute([now, row_key, SOURCE])?;
            Ok(Kept::Unchanged)
        }
        Some(false) => {
            store
                .prepare_cached(
                    "UPDATE usage_row_enrichments
                     SET schema_version = ?1, content_hash = ?2, payload_json = ?3, last_seen_at = ?4, updated_at = ?4
                     WHERE row_key = ?5 AND source_id = ?6",
                )?
                .execute(params![SCHEMA_VERSION, content_hash, json, now, row_key, SOURCE])?;
            Ok(Kept::Updated)
        }
    }
}

pub(crate) fn refused() -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::StorageFailure,
        "RTK savings contribution failed strict validation",
    )
}
