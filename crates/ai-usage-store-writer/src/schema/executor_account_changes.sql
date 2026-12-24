  CREATE TABLE IF NOT EXISTS executor_account_changes (
    machine_id TEXT NOT NULL,
    harness TEXT NOT NULL CHECK (harness IN ('claude-code', 'codex')),
    account_fingerprint TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    changed_at TEXT,
    PRIMARY KEY (machine_id, harness)
  );
