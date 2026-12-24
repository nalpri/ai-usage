//! The order in which the machines are shown: by name as a reader sorts names, then by identity.

use ai_usage_store::StoreFailure;
use ai_usage_store::text_order::TextOrder;
use rusqlite::Connection;

use crate::rows::text_of;

/// Writes the order again from the names in the rows. A machine has the name of the row that was seen last, or its identity
/// when that one is no text. A machine whose identity is no text has no place.
pub(crate) fn rebuild(store: &Connection) -> Result<(), StoreFailure> {
    let order = TextOrder::new()?;
    let machines: Vec<(Option<String>, Option<String>)> = store
        .prepare(
            "WITH ranked AS (
               SELECT machine_label, origin_machine_id,
                 ROW_NUMBER() OVER (PARTITION BY origin_machine_id ORDER BY last_seen_at DESC, row_key ASC) AS freshness
               FROM usage_rows
               WHERE fleet_metadata_valid = 1
             )
             SELECT COALESCE(NULLIF(machine_label, ''), origin_machine_id), origin_machine_id
             FROM ranked
             WHERE freshness = 1
             ORDER BY origin_machine_id",
        )?
        .query_map([], |row| Ok((text_of(row, 0)?, text_of(row, 1)?)))?
        .collect::<Result<_, _>>()?;
    let mut machines: Vec<(String, String)> = machines
        .into_iter()
        .filter_map(|(name, id)| id.map(|id| (name.unwrap_or_else(|| id.clone()), id)))
        .collect();
    machines.sort_by(|(left, left_id), (right, right_id)| {
        order
            .compare(left, right)
            .then_with(|| order.compare(left_id, right_id))
    });
    store.execute("DELETE FROM usage_machine_fleet_order", [])?;
    let mut insert = store.prepare(
        "INSERT INTO usage_machine_fleet_order (origin_machine_id, machine_label, sort_rank) VALUES (?, ?, ?)",
    )?;
    for (rank, (name, id)) in machines.iter().enumerate() {
        insert.execute((id, name, i64::try_from(rank).unwrap_or(i64::MAX)))?;
    }
    Ok(())
}
