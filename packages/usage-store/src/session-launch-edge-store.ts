import { isCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { isRecord } from '@ai-usage/report-core/datasets';
import { type HarnessKey, harnessKeys } from '@ai-usage/report-core/harness-metadata';
import {
  MAX_SESSION_LAUNCH_EDGES,
  parseSessionLaunchEdge,
  parseSessionLaunchEvidence,
  type SessionLaunchEdge,
  type SessionLaunchEvidence,
} from '@ai-usage/report-core/session-lineage';
import { Effect } from 'effect';
import { withUsageStoreReader, withUsageStoreWriter } from './connections';
import { UsageStoreError, usageStoreError, usageStoreReadError } from './errors';
import type { SqliteDatabase } from './sqlite-database';

/** Parent sessions per import transaction; the engine slices a pass into batches of this size. */
export const MAX_SESSION_LAUNCH_EVIDENCE_BATCH = 512;
/** Parent session ids per read. */
export const MAX_SESSION_LAUNCH_EDGE_QUERY_IDS = 512;

export interface ImportSessionLaunchEvidenceInput {
  readonly dbPath: string;
  /** Re-validated here: an item that is not one parent's valid evidence is counted as rejected. */
  readonly evidence: readonly unknown[];
  readonly harnessKey: HarnessKey;
  readonly machineId: string;
  readonly observedAt: string;
}

/** Rows of either table: coverage rows and edges. `unchanged` rows were not written at all. */
export interface SessionLaunchEvidenceImportResult {
  readonly inserted: number;
  readonly rejected: number;
  readonly unchanged: number;
  readonly updated: number;
}

export interface QuerySessionLaunchEdgesInput {
  readonly dbPath: string;
  readonly harnessKey: HarnessKey;
  readonly machineId: string;
  readonly parentSourceSessionIds: readonly string[];
}

export interface StoredSessionLaunchCoverage {
  /** The latest capture's completeness; edges of earlier captures stay stored either way. */
  readonly complete: boolean;
  readonly firstObservedAt: string;
  readonly parentSourceSessionId: string;
}

export interface SessionLaunchEdgesQueryResult {
  readonly edges: readonly SessionLaunchEdge[];
  /**
   * One row per parent whose launch evidence was ever captured. A parent without one reads "launch
   * evidence not captured", never "launched nothing" (ADR 0017).
   */
  readonly sessions: readonly StoredSessionLaunchCoverage[];
  /** Stored rows that no longer validate (an unknown kind or evidence, a malformed value). */
  readonly skipped: number;
  /** More edges than the read bound (`MAX_SESSION_LAUNCH_EDGES` per requested parent) were stored. */
  readonly truncated: boolean;
}

const CONTROL_CHARACTERS = /\p{Cc}/u;
// Well-formed only: the SQLite binding stores a lone surrogate as U+FFFD, so two ids would share a key.
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 512 &&
  value.isWellFormed() &&
  !CONTROL_CHARACTERS.test(value);
const validHarnessKey = (value: unknown): value is HarnessKey =>
  typeof value === 'string' && (harnessKeys as readonly string[]).includes(value);

interface Scope {
  readonly harnessKey: HarnessKey;
  readonly machineId: string;
  readonly observedAt: string;
}

interface RowCounts {
  inserted: number;
  unchanged: number;
  updated: number;
}

/** Latest observation wins: a capture that turned partial again overwrites an earlier complete one. */
const upsertCoverage = (db: SqliteDatabase, scope: Scope, evidence: SessionLaunchEvidence, counts: RowCounts) => {
  const key = [scope.machineId, scope.harnessKey, evidence.parentSourceSessionId] as const;
  const complete = evidence.complete ? 1 : 0;
  const previous = db
    .query(
      'SELECT complete FROM session_launch_edge_sessions WHERE machine_id = ? AND harness_key = ? AND parent_source_session_id = ?',
    )
    .get(...key);
  if (!isRecord(previous)) {
    db.query(
      `INSERT INTO session_launch_edge_sessions (machine_id, harness_key, parent_source_session_id, complete, first_observed_at)
        VALUES (?, ?, ?, ?, ?)`,
    ).run(...key, complete, scope.observedAt);
    counts.inserted++;
  } else if (previous.complete === complete) {
    counts.unchanged++;
  } else {
    db.query(
      'UPDATE session_launch_edge_sessions SET complete = ? WHERE machine_id = ? AND harness_key = ? AND parent_source_session_id = ?',
    ).run(complete, ...key);
    counts.updated++;
  }
};

/** Insert, or update only a differing value; a known child is never replaced by an unknown one. */
const upsertEdge = (db: SqliteDatabase, scope: Scope, edge: SessionLaunchEdge, counts: RowCounts) => {
  const key = [scope.machineId, scope.harnessKey, edge.parentSourceSessionId, edge.launchKey] as const;
  const previous = db
    .query(
      `SELECT kind, evidence, child_source_session_id, occurred_at FROM session_launch_edges
        WHERE machine_id = ? AND harness_key = ? AND parent_source_session_id = ? AND launch_key = ?`,
    )
    .get(...key);
  if (!isRecord(previous)) {
    db.query(
      `INSERT INTO session_launch_edges (machine_id, harness_key, parent_source_session_id, launch_key, kind, evidence,
        child_source_session_id, occurred_at, first_observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(...key, edge.kind, edge.evidence, edge.childSourceSessionId, edge.occurredAt, scope.observedAt);
    counts.inserted++;
    return;
  }
  const child = edge.childSourceSessionId ?? previous.child_source_session_id ?? null;
  if (
    previous.kind === edge.kind &&
    previous.evidence === edge.evidence &&
    previous.child_source_session_id === child &&
    previous.occurred_at === edge.occurredAt
  ) {
    counts.unchanged++;
    return;
  }
  db.query(
    `UPDATE session_launch_edges SET kind = ?, evidence = ?, child_source_session_id = ?, occurred_at = ?
      WHERE machine_id = ? AND harness_key = ? AND parent_source_session_id = ? AND launch_key = ?`,
  ).run(edge.kind, edge.evidence, child, edge.occurredAt, ...key);
  counts.updated++;
};

/**
 * Record one batch of launch evidence in one transaction. Never deletes: an edge a later capture no
 * longer shows stays stored (ADR 0089). Writes nothing for unchanged evidence, and never moves the store
 * generation, even on a real change: launch edges are not report data (ADR 0111).
 */
export const importSessionLaunchEvidence = (
  input: ImportSessionLaunchEvidenceInput,
): Effect.Effect<SessionLaunchEvidenceImportResult, UsageStoreError> => {
  if (
    !(
      validId(input.machineId) &&
      validHarnessKey(input.harnessKey) &&
      isCanonicalInstant(input.observedAt) &&
      input.evidence.length <= MAX_SESSION_LAUNCH_EVIDENCE_BATCH
    )
  ) {
    return Effect.fail(
      usageStoreError(
        'importSessionLaunchEvidence',
        input.dbPath,
        'Invalid or over-bound session launch evidence import',
        'invalid-input',
      ),
    );
  }
  const scope: Scope = { harnessKey: input.harnessKey, machineId: input.machineId, observedAt: input.observedAt };
  return withUsageStoreWriter(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        const counts: RowCounts = { inserted: 0, unchanged: 0, updated: 0 };
        let rejected = 0;
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const candidate of input.evidence) {
            const evidence = parseSessionLaunchEvidence(candidate);
            if (evidence === null) {
              rejected++;
              continue;
            }
            upsertCoverage(db, scope, evidence, counts);
            for (const edge of evidence.edges) {
              upsertEdge(db, scope, edge, counts);
            }
          }
          db.exec('COMMIT');
        } catch (cause) {
          db.exec('ROLLBACK');
          throw cause;
        }
        return { ...counts, rejected };
      },
      catch: (cause) => usageStoreError('importSessionLaunchEvidence', input.dbPath, cause, 'storage-failure'),
    }),
  );
};

const readCoverage = (row: unknown): StoredSessionLaunchCoverage | null =>
  isRecord(row) &&
  validId(row.parent_source_session_id) &&
  (row.complete === 0 || row.complete === 1) &&
  isCanonicalInstant(row.first_observed_at)
    ? {
        complete: row.complete === 1,
        firstObservedAt: row.first_observed_at,
        parentSourceSessionId: row.parent_source_session_id,
      }
    : null;

const readEdge = (row: unknown): SessionLaunchEdge | null =>
  isRecord(row)
    ? parseSessionLaunchEdge({
        childSourceSessionId: row.child_source_session_id,
        evidence: row.evidence,
        kind: row.kind,
        launchKey: row.launch_key,
        occurredAt: row.occurred_at,
        parentSourceSessionId: row.parent_source_session_id,
      })
    : null;

// The bound applies to each requested parent: a window numbers each parent's edges, and a parent with a
// row past `MAX_SESSION_LAUNCH_EDGES` marks the read truncated without crowding out the other parents.
const readLaunchEvidenceRows = (
  db: SqliteDatabase,
  machineId: string,
  harnessKey: HarnessKey,
  ids: readonly string[],
): SessionLaunchEdgesQueryResult => {
  const placeholders = ids.map(() => '?').join(',');
  const scope = [machineId, harnessKey] as const;
  let skipped = 0;
  const sessions: StoredSessionLaunchCoverage[] = [];
  for (const row of db
    .query(`SELECT parent_source_session_id, complete, first_observed_at FROM session_launch_edge_sessions
      WHERE machine_id = ? AND harness_key = ? AND parent_source_session_id IN (${placeholders})
      ORDER BY parent_source_session_id`)
    .all(...scope, ...ids)) {
    const coverage = readCoverage(row);
    if (coverage === null) {
      skipped++;
    } else {
      sessions.push(coverage);
    }
  }
  const rows = db
    .query(`SELECT parent_source_session_id, launch_key, kind, evidence, child_source_session_id, occurred_at, position
      FROM (SELECT *, ROW_NUMBER() OVER (
          PARTITION BY parent_source_session_id ORDER BY occurred_at, launch_key) AS position
        FROM session_launch_edges
        WHERE machine_id = ? AND harness_key = ? AND parent_source_session_id IN (${placeholders}))
      WHERE position <= ?
      ORDER BY parent_source_session_id, position`)
    .all(...scope, ...ids, MAX_SESSION_LAUNCH_EDGES + 1);
  const edges: SessionLaunchEdge[] = [];
  let truncated = false;
  for (const row of rows) {
    if (isRecord(row) && typeof row.position === 'number' && row.position > MAX_SESSION_LAUNCH_EDGES) {
      truncated = true;
      continue;
    }
    const edge = readEdge(row);
    if (edge === null) {
      skipped++;
    } else {
      edges.push(edge);
    }
  }
  return { edges, sessions, skipped, truncated };
};

/**
 * The stored launch evidence of some parent sessions, re-validated on read. No production caller until
 * plan 116 phase 2 draws it (ADR 0111): a dead-export sweep must not delete it.
 */
export const querySessionLaunchEdges = (
  input: QuerySessionLaunchEdgesInput,
): Effect.Effect<SessionLaunchEdgesQueryResult, UsageStoreError> => {
  if (
    !(
      validId(input.machineId) &&
      validHarnessKey(input.harnessKey) &&
      input.parentSourceSessionIds.length <= MAX_SESSION_LAUNCH_EDGE_QUERY_IDS &&
      input.parentSourceSessionIds.every(validId)
    )
  ) {
    return Effect.fail(
      usageStoreError(
        'querySessionLaunchEdges',
        input.dbPath,
        'Invalid or over-bound session launch edge filter',
        'invalid-input',
      ),
    );
  }
  const ids = [...new Set(input.parentSourceSessionIds)];
  if (ids.length === 0) {
    return Effect.succeed({ edges: [], sessions: [], skipped: 0, truncated: false });
  }
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'session_launch_edges'").get()) {
          throw usageStoreError(
            'querySessionLaunchEdges',
            input.dbPath,
            'Session launch edges require the current store schema',
            'schema-too-old',
          );
        }
        // One read transaction: the coverage and the edges come from one committed state, never a coverage
        // row of one capture beside the edges of the next.
        db.exec('BEGIN');
        try {
          const result = readLaunchEvidenceRows(db, input.machineId, input.harnessKey, ids);
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      catch: (cause) =>
        cause instanceof UsageStoreError ? cause : usageStoreReadError('querySessionLaunchEdges', input.dbPath, cause),
    }),
  );
};
