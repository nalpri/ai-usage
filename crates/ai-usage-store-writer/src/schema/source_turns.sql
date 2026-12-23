  CREATE TABLE IF NOT EXISTS usage_row_source_turns (
    row_key TEXT PRIMARY KEY,
    harness_key TEXT NOT NULL CHECK (length(harness_key) > 0),
    turn_key_version INTEGER NOT NULL CHECK (turn_key_version > 0),
    row_content_hash TEXT NOT NULL CHECK (length(row_content_hash) = 64),
    turn_count INTEGER NOT NULL CHECK (turn_count > 0),
    turn_digest TEXT NOT NULL CHECK (length(turn_digest) = 64),
    turn_keys TEXT NOT NULL,
    coverage_only INTEGER NOT NULL DEFAULT 0 CHECK (coverage_only IN (0, 1)),
    recorded_at TEXT NOT NULL
  );
