      CREATE INDEX IF NOT EXISTS idx_usage_rows_fleet
        ON usage_rows(fleet_metadata_valid, origin_machine_id, last_seen_at DESC, row_key ASC);

      CREATE TRIGGER IF NOT EXISTS usage_rows_invalidate_fleet_metadata_after_insert
      AFTER INSERT ON usage_rows
      BEGIN
        UPDATE usage_rows
        SET machine_label = '', fleet_metadata_valid = 0
        WHERE row_key = NEW.row_key;
      END;

      CREATE TRIGGER IF NOT EXISTS usage_rows_invalidate_fleet_metadata_after_update
      AFTER UPDATE OF origin_machine_id, row_json, status, active_date, last_seen_at, source_authority ON usage_rows
      BEGIN
        UPDATE usage_rows
        SET machine_label = '', fleet_metadata_valid = 0
        WHERE row_key = NEW.row_key;
      END;
