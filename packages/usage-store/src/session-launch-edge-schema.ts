// Session launch edge tables (ADR 0111). Imports no store module, so `migration.ts` can import it.

export const SESSION_LAUNCH_EDGE_TABLES = ['session_launch_edge_sessions', 'session_launch_edges'] as const;

/**
 * Auxiliary local evidence, excluded from report generations, snapshots and merge bundles: the dated
 * launches and messages a parent session declared, kept after the harness prunes its transcript.
 * Identities, kind, instant and the native call id only. There is no label, agent type, prompt or tool
 * input column, and there must never be one. `kind` and `evidence` carry no CHECK: they are validated on
 * read and widen only (ADR 0075 rule 3). Rows are never deleted on absence (ADR 0089).
 */
export const sessionLaunchEdgeSchemaSql = `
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
`;
