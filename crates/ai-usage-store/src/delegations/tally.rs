//! Counts include jobs beyond the newest page and are independent of job decoding.
use super::assert_delegation_tables;
use crate::{StoreError, StoreSnapshot, reviews::invalid};
use ai_usage_domain::executor::ExecutorHarness;
use serde::Deserialize;
use serde_json::{Value, json};

pub const MAX_GROUPS: usize = 200;
pub const MAX_CATALOG_ENTRIES: usize = 64;
pub const MAX_ENTRY_HARNESSES: usize = 4;

pub fn query_delegation_model_tally(store: &StoreSnapshot) -> Result<Value, StoreError> {
    store.read("queryDelegationModelTally", |db| {
        assert_delegation_tables(db)?;
        let mut statement = db.prepare(
            "SELECT executor_harness,model_requested,model_resolved,COUNT(*),MAX(requested_at),COUNT(*) OVER ()
            FROM delegation_jobs WHERE executor_harness IS NOT NULL AND model_requested IS NOT NULL
            GROUP BY executor_harness,model_requested,model_resolved
            ORDER BY executor_harness,model_requested,model_resolved IS NULL,model_resolved LIMIT ?",
        )?;
        let mut groups = statement.query([MAX_GROUPS])?;
        let mut rows = Vec::new();
        let mut total = 0usize;
        let mut skipped = 0usize;
        while let Some(row) = groups.next()? {
            total = row.get(5)?;
            let harness: String = row.get(0)?;
            if ExecutorHarness::parse(&harness).is_none() {
                skipped += 1;
                continue;
            }
            rows.push(json!({"harness":harness,"modelRequested":row.get::<_,String>(1)?,"modelResolved":row.get::<_,Option<String>>(2)?,
                "jobs":row.get::<_,usize>(3)?,"lastSeenAt":row.get::<_,String>(4)?}));
        }
        Ok(json!({"omitted":total-rows.len()-skipped,"rows":rows,"skipped":skipped}))
    })
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub alias: Option<String>,
    pub harnesses: Vec<String>,
    pub native_id: String,
}

pub fn query_delegation_catalog_tally(
    store: &StoreSnapshot,
    entries: &[CatalogEntry],
) -> Result<Vec<Option<Value>>, StoreError> {
    store.read("queryDelegationCatalogTally", |db| {
        if entries.len() > MAX_CATALOG_ENTRIES || entries.iter().any(|e| e.harnesses.len() > MAX_ENTRY_HARNESSES) {
            return Err(invalid(format!("A catalog tally takes at most {MAX_CATALOG_ENTRIES} entries of at most {MAX_ENTRY_HARNESSES} harnesses")));
        }
        assert_delegation_tables(db)?;
        let mut statement = db.prepare(
            "SELECT requested_at,model_resolved,COUNT(*) OVER () FROM delegation_jobs
            WHERE model_resolved IS NOT NULL AND executor_harness IN (SELECT value FROM json_each(?))
            AND model_requested IN (?,?) ORDER BY requested_at DESC,job_id DESC LIMIT 1",
        )?;
        let mut result = Vec::new();
        for e in entries {
            let mut rows = statement.query((json!(e.harnesses).to_string(), &e.native_id, &e.alias))?;
            result.push(if let Some(row) = rows.next()? {
                Some(json!({"lastSeenAt":row.get::<_,String>(0)?,"modelResolved":row.get::<_,String>(1)?,"jobs":row.get::<_,usize>(2)?}))
            } else {
                None
            });
        }
        Ok(result)
    })
}
