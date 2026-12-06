// Source turn record table and its migration (ADR 0100). Imports no store module, so `migration.ts` can
// import it.

export const SOURCE_TURN_TABLES = ['usage_row_source_turns'] as const;

/**
 * One record per local usage row: the sorted, distinct keys of the source turns it holds, joined by `\n`,
 * tied to the content hash of the row's active form. `coverage_only` marks a record moved onto content the
 * collector rebuilt without those turns: it keeps them counted and decides nothing (ADR 0100, decision 3).
 * A rowid table because a record can hold kilobytes. Auxiliary local evidence: no generation, bundle,
 * served revision or snapshot reads it.
 */
const sourceTurnSchemaSql = `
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
`;

interface MigrationDatabase {
  exec: (sql: string) => unknown;
  query: (sql: string) => { get: (...params: unknown[]) => unknown };
}

/**
 * Creates the table when absent, inside the caller's migration transaction, under the current
 * `user_version` (ADR 0075 rule 2). `true` when it created it, so the first open takes the pre-migration
 * snapshot (ADR 0094); a second open changes nothing.
 */
export const migrateSourceTurnRecords = (db: MigrationDatabase): boolean => {
  const present =
    db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'usage_row_source_turns'").get() !== null;
  if (present) {
    return false;
  }
  db.exec(sourceTurnSchemaSql);
  return true;
};
