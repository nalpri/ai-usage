//! The machines that the stored Sessions come from.

use rusqlite::Row;
use rusqlite::types::ValueRef;

use crate::{StoreError, StoreFailure, StoreSnapshot};

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct MachineFleet {
    /// The one with the latest Session first, then in the order of the names that the store keeps.
    pub machines: Vec<FleetMachine>,
    /// How many more there are.
    pub omitted: u64,
    /// Sessions that name no machine that can be read, and count for none.
    pub skipped: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FleetMachine {
    pub id: String,
    /// The name in the row that was seen last, or the identity when there is none in it.
    pub label: String,
    pub last_seen_at: String,
    /// Of the Sessions that count.
    pub newest_session_at: Option<String>,
    pub session_count: u64,
    /// Some of its Sessions were read here.
    pub is_observed_here: bool,
    /// Some of its Sessions came in a file.
    pub is_imported: bool,
}

/// At most `maximum` machines. One without a place in the order that the store keeps is left out and counted: its name has
/// changed since that order was made.
pub fn machine_fleet(snapshot: &StoreSnapshot, maximum: usize) -> Result<MachineFleet, StoreError> {
    snapshot.read("queryUsageMachineFleet", |connection| {
        let mut statement = connection.prepare(
            "WITH ranked_rows AS (
               SELECT
                 active_date, last_seen_at, machine_label, origin_machine_id, source_authority, status,
                 ROW_NUMBER() OVER (PARTITION BY origin_machine_id ORDER BY last_seen_at DESC, row_key ASC) AS freshness
               FROM usage_rows
               WHERE fleet_metadata_valid = 1
             ),
             machine_rows AS (
               SELECT
                 origin_machine_id,
                 COALESCE(MAX(CASE WHEN freshness = 1 THEN NULLIF(machine_label, '') END), origin_machine_id) AS label,
                 MAX(last_seen_at) AS last_seen_at,
                 MAX(CASE WHEN status = 'active' THEN active_date END) AS newest_session_at,
                 SUM(status = 'active') AS session_count,
                 MAX(source_authority = 'local-observed') AS is_observed_here,
                 MAX(source_authority = 'portable-opaque') AS is_imported
               FROM ranked_rows
               GROUP BY origin_machine_id
             )
             SELECT machine_rows.*
             FROM machine_rows
             INNER JOIN usage_machine_fleet_order AS fleet_order
               ON fleet_order.origin_machine_id = machine_rows.origin_machine_id
               AND fleet_order.machine_label = machine_rows.label
             ORDER BY COALESCE(newest_session_at, '') DESC, fleet_order.sort_rank ASC, machine_rows.origin_machine_id ASC
             LIMIT ?",
        )?;
        let mut rows = statement.query([i64::try_from(maximum).unwrap_or(i64::MAX)])?;
        let mut machines = Vec::new();
        while let Some(row) = rows.next()? {
            machines.push(machine_of(row)?);
        }
        let count = |sql: &str| connection.query_row(sql, [], |row| row.get::<_, u64>(0));
        let all = count("SELECT COUNT(DISTINCT origin_machine_id) FROM usage_rows WHERE fleet_metadata_valid = 1")?;
        let skipped = count("SELECT COUNT(*) FROM usage_rows WHERE fleet_metadata_valid = 0")?;
        Ok(MachineFleet {
            omitted: all.saturating_sub(machines.len() as u64),
            machines,
            skipped,
        })
    })
}

fn machine_of(row: &Row<'_>) -> Result<FleetMachine, StoreFailure> {
    Ok(FleetMachine {
        id: text(row, "origin_machine_id")?,
        label: text(row, "label")?,
        last_seen_at: text(row, "last_seen_at")?,
        newest_session_at: if row.get_ref("newest_session_at")? == ValueRef::Null {
            None
        } else {
            Some(text(row, "newest_session_at")?)
        },
        session_count: row.get("session_count")?,
        is_observed_here: row.get("is_observed_here")?,
        is_imported: row.get("is_imported")?,
    })
}

fn text(row: &Row<'_>, column: &str) -> Result<String, StoreFailure> {
    let ValueRef::Text(bytes) = row.get_ref(column)? else {
        return Err(StoreFailure::corrupt(format!("The {column} of a machine is no text.")));
    };
    Ok(String::from_utf8_lossy(bytes).into_owned())
}
