  CREATE TABLE IF NOT EXISTS work_fact_run_state (
    source_id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL,
    ran_at TEXT NOT NULL,
    observed INTEGER NOT NULL CHECK (observed >= 0),
    failed INTEGER NOT NULL CHECK (failed >= 0),
    disabled INTEGER NOT NULL CHECK (disabled IN (0, 1)),
    message TEXT,
    outcome_code TEXT CHECK (outcome_code IS NULL OR outcome_code = 'unauthenticated')
  ) WITHOUT ROWID;
