//! The order in which the machines are shown: by name as a reader sorts names, then by identity.

use ai_usage_store::StoreFailure;
use ai_usage_store::text_order::TextOrder;
use rusqlite::Connection;

/// Writes the order again from the names in the rows. A machine has the name of the row that was seen last.
pub(crate) fn rebuild(store: &Connection) -> Result<(), StoreFailure> {
    let order = TextOrder::new()?;
    let mut machines: Vec<(String, String)> = store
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
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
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
