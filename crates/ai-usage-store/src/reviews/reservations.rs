//! Both families reserve from the same pools. A missing fact widens a reservation.

use std::collections::HashMap;

use ai_usage_domain::{json_input, json_output::stringify};
use rusqlite::{Connection, Row};
use serde::Serialize;
use serde_json::{Value, json};

use super::{
    MAX_RECORDS, RESERVING_SQL, check_size,
    contract::{declaration, object_id},
};
use crate::{
    StoreError, StoreFailure, StoreSnapshot,
    schema::{columns_of, has_table},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Family {
    ReviewAttempt,
    Delegation,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Scope {
    Machine,
    Checkout {
        checkout_path: String,
    },
    Revision {
        checkout_path: String,
        base_sha: String,
        head_sha: String,
        provenance: Provenance,
    },
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Provenance {
    Frozen,
    RecordedScope,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub action: String,
    pub family: Family,
    pub harness: Option<String>,
    pub id: String,
    pub pool_id: Option<String>,
    pub scope: Scope,
    pub state: String,
}

pub struct Pool<'a> {
    pub harness: &'a str,
    pub pool_id: &'a str,
}

pub struct Target<'a> {
    pub action: &'a str,
    pub checkout_path: &'a str,
    pub base_sha: &'a str,
    pub head_sha: &'a str,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Check {
    Free,
    TargetReserved {
        holder: Box<Holder>,
        message: String,
    },
    PoolBusy {
        count: usize,
        holders: Vec<Holder>,
        message: String,
    },
}

fn legacy(row: &Row<'_>, column: &str) -> rusqlite::Result<Value> {
    Ok(row
        .get_ref(column)?
        .as_str()
        .ok()
        .and_then(|s| json_input::from_str(s).ok())
        .unwrap_or_default())
}

fn scope(row: &Row<'_>) -> rusqlite::Result<Scope> {
    let Some(checkout_path) = row.get::<_, Option<String>>("checkout_path")? else {
        return Ok(Scope::Machine);
    };
    let base = row.get::<_, Option<String>>("base_sha")?;
    let head = row.get::<_, Option<String>>("head_sha")?;
    if let (Some(base_sha), Some(head_sha)) = (base.filter(|s| object_id(s)), head.filter(|s| object_id(s))) {
        return Ok(Scope::Revision {
            checkout_path,
            base_sha,
            head_sha,
            provenance: Provenance::Frozen,
        });
    }
    let recorded = legacy(row, "scope_json")?;
    if let (Some(base), Some(head)) = (
        recorded["baseSha"].as_str().filter(|s| object_id(s)),
        recorded["headSha"].as_str().filter(|s| object_id(s)),
    ) {
        return Ok(Scope::Revision {
            checkout_path,
            base_sha: base.to_owned(),
            head_sha: head.to_owned(),
            provenance: Provenance::RecordedScope,
        });
    }
    Ok(Scope::Checkout { checkout_path })
}

/// The order of the reference is attempts first, then jobs, oldest first within each family.
/// Admission calls this inside its immediate transaction. Never decide from a truncated list.
pub fn read_review_reservation_holders(db: &Connection, machine: &str) -> Result<Vec<Holder>, StoreFailure> {
    let columns = columns_of(db, "review_attempts")?;
    let frozen = if ["base_sha", "head_sha"]
        .iter()
        .all(|c| columns.iter().any(|name| name == c))
    {
        "base_sha, head_sha"
    } else {
        "NULL AS base_sha, NULL AS head_sha"
    };
    let mut statement = db.prepare(&format!(
        "SELECT attempt_id, state, executor_harness, declaration_json, checkout_path, scope_json, {frozen}
        FROM review_attempts WHERE machine_id = ? AND {RESERVING_SQL} ORDER BY requested_at, attempt_id LIMIT ?"
    ))?;
    let mut holders = Vec::new();
    let mut rows = statement.query((machine, MAX_RECORDS + 1))?;
    while let Some(row) = rows.next()? {
        check_size(holders.len() + 1)?;
        let pool_id = declaration(legacy(row, "declaration_json")?, machine).map(|d| {
            format!(
                "declared:{}",
                stringify(&json!([d["machineId"], d["harness"], d["accountScope"]]))
            )
        });
        holders.push(Holder {
            action: "read-only-review".into(),
            family: Family::ReviewAttempt,
            harness: row.get("executor_harness")?,
            id: row.get("attempt_id")?,
            pool_id,
            scope: scope(row)?,
            state: row.get("state")?,
        });
    }
    if has_table(db, "delegation_jobs")? {
        let mut statement = db.prepare(&format!(
            "SELECT job_id,state,action,executor_harness,pool_id,checkout_path,base_sha,head_sha,NULL AS scope_json
            FROM delegation_jobs WHERE machine_id = ? AND {RESERVING_SQL} ORDER BY requested_at, job_id LIMIT ?"
        ))?;
        let mut rows = statement.query((machine, MAX_RECORDS + 1 - holders.len()))?;
        while let Some(row) = rows.next()? {
            check_size(holders.len() + 1)?;
            holders.push(Holder {
                action: row.get("action")?,
                family: Family::Delegation,
                harness: row.get("executor_harness")?,
                id: row.get("job_id")?,
                pool_id: row.get("pool_id")?,
                scope: scope(row)?,
                state: row.get("state")?,
            });
        }
    }
    Ok(holders)
}

#[derive(Debug, Serialize)]
pub struct Reservations {
    pub holders: Vec<Holder>,
}

pub fn query_review_reservations(store: &StoreSnapshot, machine: &str) -> Result<Reservations, StoreError> {
    store.read("queryReviewReservations", |db| {
        Ok(Reservations {
            holders: read_review_reservation_holders(db, machine)?,
        })
    })
}

impl Holder {
    fn label(&self) -> String {
        let name = match self.family {
            Family::ReviewAttempt => "review attempt",
            Family::Delegation => "delegation job",
        };
        format!("{name} {} ({})", self.id, self.state)
    }
    pub fn reserves(&self, target: &Target<'_>) -> bool {
        self.action == target.action
            && match &self.scope {
                Scope::Machine => true,
                Scope::Checkout { checkout_path } => checkout_path == target.checkout_path,
                Scope::Revision {
                    checkout_path,
                    base_sha,
                    head_sha,
                    ..
                } => {
                    checkout_path == target.checkout_path && base_sha == target.base_sha && head_sha == target.head_sha
                }
            }
    }
    fn occupies(&self, pool: &Pool<'_>) -> bool {
        match &self.pool_id {
            Some(id) => id == pool.pool_id,
            None => self.harness.as_deref().is_none_or(|h| h == pool.harness),
        }
    }
    fn occupant(&self) -> String {
        let label = self.label();
        if self.pool_id.is_some() {
            return label;
        }
        let harness = self.harness.as_deref().unwrap_or("executor");
        format!(
            "{label} [pool unknown: its declaration is missing or does not parse, so it counts against every {harness} pool on this machine]"
        )
    }
}

pub fn describe_review_reservation(holder: &Holder) -> String {
    let label = holder.label();
    match &holder.scope {
        Scope::Machine => format!(
            "{label} reserves every target of this machine: it recorded neither a checkout nor a reviewed revision (a row from before frozen revisions), so every review on this machine counts as reserved until it is released with evidence"
        ),
        Scope::Checkout { checkout_path } => format!(
            "{label} reserves the whole checkout {checkout_path}: it recorded no reviewed revision (a row from before frozen revisions), so every revision of that checkout counts as reserved until it is released with evidence"
        ),
        Scope::Revision {
            provenance: Provenance::Frozen,
            ..
        } => format!("{label} already reserves this review (same action, checkout and frozen revision)"),
        Scope::Revision {
            provenance: Provenance::RecordedScope,
            ..
        } => format!(
            "{label} already reserves this review: the scope it recorded at launch names the same checkout and revision (its frozen revision was not persisted at request time)"
        ),
    }
}

pub(crate) fn review_target_reservation_holder<'a>(holders: &'a [Holder], target: &Target<'_>) -> Option<&'a Holder> {
    holders.iter().find(|h| h.reserves(target))
}

/// Preserve the order of the policy, then the order of first sight for pools outside it.
pub fn count_review_reservations_by_pool(holders: &[Holder], pools: &[Pool<'_>]) -> serde_json::Map<String, Value> {
    let mut counts = serde_json::Map::new();
    for pool in pools {
        let n = holders.iter().filter(|h| h.occupies(pool)).count();
        counts.insert(pool.pool_id.to_owned(), json!(n));
    }
    let mut recorded = HashMap::<&str, usize>::new();
    for id in holders.iter().filter_map(|h| h.pool_id.as_deref()) {
        *recorded.entry(id).or_default() += 1;
    }
    for id in holders.iter().filter_map(|h| h.pool_id.as_deref()) {
        if !counts.contains_key(id) {
            counts.insert(id.to_owned(), json!(recorded[id]));
        }
    }
    counts
}

pub fn check_review_reservations(
    holders: &[Holder],
    max_concurrent: usize,
    pool: &Pool<'_>,
    target: &Target<'_>,
) -> Check {
    if let Some(holder) = review_target_reservation_holder(holders, target) {
        return Check::TargetReserved {
            holder: Box::new(holder.clone()),
            message: format!(
                "{}; follow it instead of starting another.",
                describe_review_reservation(holder)
            ),
        };
    }
    let matching = holders.iter().filter(|h| h.occupies(pool));
    let count = matching.clone().count();
    if count < max_concurrent {
        return Check::Free;
    }
    let occupants: Vec<_> = matching.cloned().collect();
    let names = occupants
        .iter()
        .take(8)
        .map(Holder::occupant)
        .collect::<Vec<_>>()
        .join(", ");
    Check::PoolBusy {
        count,
        holders: occupants,
        message: format!(
            "Pool {} runs {count} reserving job(s) or attempt(s): {names}; the limit is {max_concurrent}.",
            pool.pool_id
        ),
    }
}
