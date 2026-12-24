//! Whose store it is.

use ai_usage_store::StoreError;
use jiff::Timestamp;
use rusqlite::params;

use crate::StoreWriter;

/// Records the machine that writes the store. Its readers show nothing that was read on this machine before that.
///
/// Usage rows that carry an older label keep it, as nothing in Rust writes such rows yet.
pub fn record_local_machine(
    writer: &mut StoreWriter,
    id: &str,
    label: &str,
    recorded_at: Timestamp,
) -> Result<(), StoreError> {
    writer.transaction("recordLocalMachine", |transaction| {
        let changed = transaction.execute(
            "INSERT INTO usage_local_machine (singleton, machine_id, machine_label, updated_at)
             VALUES (1, ?1, ?2, ?3)
             ON CONFLICT(singleton) DO UPDATE SET
               machine_id = excluded.machine_id,
               machine_label = excluded.machine_label,
               updated_at = excluded.updated_at
             WHERE machine_id <> excluded.machine_id OR machine_label <> excluded.machine_label",
            params![id, label, format!("{recorded_at:.3}")],
        )?;
        if changed > 0 {
            transaction.execute(
                "UPDATE usage_store_metadata SET value = value + 1
                 WHERE key IN ('generation', 'machine_fleet_generation')",
                [],
            )?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use ai_usage_platform::clock::Clock;

    use super::*;

    #[test]
    fn a_machine_is_recorded_when_it_changes() {
        let directory = tempfile::tempdir().unwrap();
        let clock = Clock::frozen("2026-07-01T10:00:00Z".parse().unwrap());
        let mut writer = StoreWriter::open(&directory.path().join("usage.sqlite"), &clock).unwrap();
        for (id, label, day, expected) in [
            ("one", "Desk", 1, ("one", "Desk", 1, 1)),
            ("one", "Desk", 2, ("one", "Desk", 1, 1)),
            ("one", "Laptop", 3, ("one", "Laptop", 3, 2)),
            ("two", "Laptop", 4, ("two", "Laptop", 4, 3)),
        ] {
            let day_of = |day: i32| format!("2026-07-0{day}T10:00:00.000Z");
            record_local_machine(&mut writer, id, label, day_of(day).parse().unwrap()).unwrap();
            let stored = writer.transaction("read", |transaction| {
                Ok(transaction.query_row(
                    "SELECT machine_id, machine_label, updated_at,
                       (SELECT value FROM usage_store_metadata WHERE key = 'generation'),
                       (SELECT value FROM usage_store_metadata WHERE key = 'machine_fleet_generation')
                     FROM usage_local_machine",
                    [],
                    |row| {
                        let texts: (String, String, String) = (row.get(0)?, row.get(1)?, row.get(2)?);
                        let generations: (i64, i64) = (row.get(3)?, row.get(4)?);
                        Ok((texts, generations))
                    },
                )?)
            });
            let (id, label, day, generation) = expected;
            let texts = (id.to_owned(), label.to_owned(), day_of(day));
            assert_eq!(stored.unwrap(), (texts, (generation, generation)));
        }
    }
}
