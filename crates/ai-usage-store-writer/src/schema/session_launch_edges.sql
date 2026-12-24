  CREATE TABLE IF NOT EXISTS session_launch_edge_sessions (
    machine_id TEXT NOT NULL,
    harness_key TEXT NOT NULL,
    parent_source_session_id TEXT NOT NULL,
    complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
    first_observed_at TEXT NOT NULL,
    PRIMARY KEY (machine_id, harness_key, parent_source_session_id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS session_launch_edges (
    machine_id TEXT NOT NULL,
    harness_key TEXT NOT NULL,
    parent_source_session_id TEXT NOT NULL,
    launch_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    evidence TEXT NOT NULL,
    child_source_session_id TEXT,
    occurred_at TEXT NOT NULL,
    first_observed_at TEXT NOT NULL,
    PRIMARY KEY (machine_id, harness_key, parent_source_session_id, launch_key)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_session_launch_edges_child
    ON session_launch_edges(machine_id, harness_key, child_source_session_id);
