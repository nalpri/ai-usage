//! What a report is made from: the stored Sessions that count, what other tables say of them, and the machines.

use std::collections::HashMap;

use ai_usage_domain::json_input;
use ai_usage_domain::json_output::{sha256_hex, stringify};
use ai_usage_domain::quota::instant::instant_ms;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, RtkSavings, UsageRow};
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use ai_usage_store::quota_read::{QuotaFilter, latest_observations_in};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row as stored;
use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Value, json};

const RTK_SOURCE: &str = "rtk.savings";
const RTK_SCHEMA_VERSION: i64 = 1;
/// The machines a report names. The others are counted.
const MAX_MACHINES: u64 = 100;

/// Which rows a machine wrote itself. The others came in a file, and say nothing about this disk.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Authority {
    LocalObserved,
    PortableOpaque,
}

impl Authority {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::LocalObserved => "local-observed",
            Self::PortableOpaque => "portable-opaque",
        }
    }
}

/// A Session of the store.
pub(super) struct StoredSession {
    pub(super) row: UsageRow,
    pub(super) authority: Authority,
}

/// The Sessions that count, the last active one first, by the numbers SQLite gives their rows. The rows themselves are
/// read one by one: together they are larger than the rest of the engine.
pub(super) fn active_sessions(store: &Connection) -> Result<Vec<i64>, StoreFailure> {
    let mut statement = store.prepare(
        "SELECT rowid FROM usage_rows WHERE status = 'active' ORDER BY COALESCE(active_date, '') DESC, row_key ASC",
    )?;
    let rows = statement.query_map([], |row| row.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Reads a Session after checking everything its row says. `None` when no version can have written it: one damaged row
/// hides itself, not the others.
pub(super) fn read_checked(
    store: &Connection,
    rowid: i64,
    order: &TextOrder,
) -> Result<Option<StoredSession>, StoreFailure> {
    let (json, authority) = row_at(store, rowid)?;
    if stored::UsageRow::parse(&json, order).is_none() {
        return Ok(None);
    }
    Ok(UsageRow::from_stored(&json)
        .ok()
        .map(|row| StoredSession { row, authority }))
}

/// Reads a Session that [`read_checked`] gave in the same transaction, with the savings of its commands.
pub(super) fn read_again(store: &Connection, rowid: i64) -> Result<StoredSession, StoreFailure> {
    let (json, authority) = row_at(store, rowid)?;
    let mut row = UsageRow::from_stored(&json)
        .map_err(|_| StoreFailure::corrupt("usage_rows.row_json changed while it was published"))?;
    row.rtk = rtk_savings(store, rowid)?;
    Ok(StoredSession { row, authority })
}

fn row_at(store: &Connection, rowid: i64) -> Result<(String, Authority), StoreFailure> {
    let mut statement = store.prepare_cached("SELECT row_json, source_authority FROM usage_rows WHERE rowid = ?")?;
    let (json, authority): (String, String) = statement.query_row([rowid], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let authority = match authority.as_str() {
        "local-observed" => Authority::LocalObserved,
        "portable-opaque" => Authority::PortableOpaque,
        _ => return Err(StoreFailure::corrupt("usage_rows.source_authority is invalid")),
    };
    Ok((json, authority))
}

/// What the rewritten commands of a Session saved. A stored value that no version writes says nothing.
fn rtk_savings(store: &Connection, rowid: i64) -> Result<Option<RtkSavings>, StoreFailure> {
    let mut statement = store.prepare_cached(
        "SELECT enrichments.schema_version, enrichments.content_hash, enrichments.payload_json
         FROM usage_row_enrichments AS enrichments
         JOIN usage_rows AS rows ON rows.row_key = enrichments.row_key
         WHERE rows.rowid = ? AND enrichments.source_id = ?",
    )?;
    let enrichment: Option<(i64, String, String)> = statement
        .query_row(params![rowid, RTK_SOURCE], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()?;
    Ok(enrichment.and_then(|(version, hash, payload)| {
        let payload: Value = json_input::from_str(&payload).ok()?;
        let is_whole = version == RTK_SCHEMA_VERSION
            && payload.as_object().is_some_and(|members| members.len() == 4)
            && sha256_hex(&stringify(&payload)) == hash;
        let savings: RtkSavings = serde_json::from_value(payload).ok()?;
        let counts = [
            savings.command_count,
            savings.input_tokens,
            savings.output_tokens,
            savings.saved_tokens,
        ];
        let is_exact = counts.iter().all(|count| *count <= MAX_EXACT_INTEGER);
        (is_whole && is_exact && savings.saved_tokens > 0).then_some(savings)
    }))
}

/// The titles that Claude Desktop gives the Sessions of Claude Code.
#[derive(Default)]
pub(super) struct DesktopTitles {
    titles: HashMap<(String, String), String>,
    /// Desktop Sessions that cannot be read, and so name nothing.
    pub(super) skipped: u64,
}

impl DesktopTitles {
    pub(super) fn read(store: &Connection) -> Result<Self, StoreFailure> {
        let mut found = Self::default();
        // The last active one names a Session that several of them went on with.
        let mut statement = store.prepare(
            "SELECT machine_id, cli_session_id, prior_cli_session_ids_json, title FROM claude_desktop_sessions
             ORDER BY last_activity_at DESC, id DESC",
        )?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let (machine_id, session_id, prior, title): (String, String, String, String) =
                (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
            let Ok(prior) = json_input::from_str::<Vec<String>>(&prior) else {
                found.skipped += 1;
                continue;
            };
            if trimmed(&title).is_empty() {
                continue;
            }
            for session_id in [session_id].into_iter().chain(prior) {
                let key = (machine_id.clone(), session_id);
                found.titles.entry(key).or_insert_with(|| title.clone());
            }
        }
        Ok(found)
    }

    /// Names a Session that has no better name than its id.
    pub(super) fn name(&self, row: &mut UsageRow) {
        let machine_id = row.source.machine_id.clone().unwrap_or_default();
        let session_id = row.source.source_session_id.clone().unwrap_or_default();
        if let Some(title) = self.titles.get(&(machine_id, session_id)) {
            row.set_desktop_title(title);
        }
    }
}

/// The machines that Sessions come from, and when each was heard of last, the one with the newest Session first. The
/// JSON is the `machineFreshness` of the report.
pub(super) fn machine_freshness(store: &Connection, observed_at: &str) -> Result<Value, StoreFailure> {
    let mut statement = store.prepare(
        "WITH ranked_rows AS (
           SELECT
             active_date, last_seen_at, machine_label, origin_machine_id, status,
             ROW_NUMBER() OVER (PARTITION BY origin_machine_id ORDER BY last_seen_at DESC, row_key ASC) AS freshness_rank
           FROM usage_rows
           WHERE fleet_metadata_valid = 1
         ),
         machine_rows AS (
           SELECT
             origin_machine_id,
             COALESCE(MAX(CASE WHEN freshness_rank = 1 THEN NULLIF(machine_label, '') END), origin_machine_id) AS label,
             MAX(last_seen_at) AS last_seen_at,
             MAX(CASE WHEN status = 'active' THEN active_date END) AS newest_session_at
           FROM ranked_rows
           GROUP BY origin_machine_id
         )
         SELECT machine_rows.origin_machine_id, machine_rows.label, machine_rows.last_seen_at
         FROM machine_rows
         INNER JOIN usage_machine_fleet_order AS fleet_order
           ON fleet_order.origin_machine_id = machine_rows.origin_machine_id
           AND fleet_order.machine_label = machine_rows.label
         ORDER BY COALESCE(newest_session_at, '') DESC, fleet_order.sort_rank ASC, machine_rows.origin_machine_id ASC
         LIMIT ?",
    )?;
    let machines = statement.query_map([MAX_MACHINES], |row| {
        let (id, label, last_seen_at): (String, String, String) = (row.get(0)?, row.get(1)?, row.get(2)?);
        Ok(json!({"id": id, "label": label, "lastSeenAt": last_seen_at}))
    })?;
    let machines = machines.collect::<Result<Vec<_>, _>>()?;
    let count = |sql: &str| store.query_row(sql, [], |row| row.get::<_, usize>(0));
    let all = count("SELECT COUNT(DISTINCT origin_machine_id) FROM usage_rows WHERE fleet_metadata_valid = 1")?;
    let skipped = count("SELECT COUNT(*) FROM usage_rows WHERE fleet_metadata_valid = 0")?;
    let omitted = all.saturating_sub(machines.len());
    Ok(json!({
        "kind": "available",
        "machines": machines,
        "observedAt": observed_at,
        "omittedMachines": omitted,
        "skippedRows": skipped,
    }))
}

/// The last readings of the quotas of this machine, as the `datasets` of the report hold them. `None` without any.
pub(super) fn provider_status(
    store: &Connection,
    machine_id: &str,
    generated_at: &str,
) -> Result<Option<Value>, StoreFailure> {
    let zone = time_zone::of_host();
    let filter = QuotaFilter {
        machine_id: Some(machine_id),
        provider_key: None,
    };
    let readings = latest_observations_in(store, filter, &zone)?;
    // One account can be read by several sources. The best one comes first, and the latest reading counts.
    let mut providers: Vec<ProviderStatus> = Vec::new();
    for reading in readings.observations {
        let status = ProviderStatus::of_latest(reading.observation, &reading.last_observed_at, &zone);
        let known = providers
            .iter_mut()
            .find(|known| known.machine_id == status.machine_id && known.key == status.key);
        match known {
            Some(known) if instant_ms(&status.generated_at) >= instant_ms(&known.generated_at) => *known = status,
            Some(_) => {}
            None => providers.push(status),
        }
    }
    if providers.is_empty() {
        return Ok(None);
    }
    let providers = serde_json::to_value(providers)
        .map_err(|_| StoreFailure::corrupt("A provider status of the report is no JSON"))?;
    Ok(Some(
        json!({"schemaVersion": 1, "generatedAt": generated_at, "providers": providers}),
    ))
}
