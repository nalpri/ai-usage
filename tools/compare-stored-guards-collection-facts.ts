import { Database } from 'bun:sqlite';
import { harnessKeys } from '@ai-usage/report-core/harness-metadata';
import { isSkillObservationTier } from '@ai-usage/report-core/skill-observation';
import {
  MAX_SESSION_LAUNCH_EDGE_QUERY_IDS,
  queryCodexWorkObservations,
  querySessionLaunchEdges,
  querySkillObservations,
} from '@ai-usage/usage-store/reader';
import { Effect, Result } from 'effect';
import { describeFailure, sha256 } from './compare-stored-guards-shared';

// ---------------------------------------------------------------------------------------------------------
// collectionFacts (plan 148 packet E2): the Codex work observations, skill observations and session launch
// edges collection stores beside the usage rows, read back whole through the store's own queries. Each read
// is partitioned so no read bound cuts it short (`truncatedReads` counts the reads that still were, and must be
// 0). The RTK savings enrichments are read by `queryReportRows`, so the `usageRows` family covers them.

/** Failed reads by `<tag>, <reason>`, sorted, with the stored rows of the partitions they would have read. */
export interface CollectionFactReadFailures {
  readonly reads: Readonly<Record<string, number>>;
  readonly rows: number;
}

export interface CodexWorkObservationsCount {
  /** sha256 of the incomplete session ids as JSON, read after read. */
  readonly incompleteSessionIdsSha256: string;
  readonly observations: number;
  /** sha256 of the returned observations as JSON, read after read, in the order each read returns them. */
  readonly observationsSha256: string;
  readonly readFailures: CollectionFactReadFailures;
  readonly reads: number;
  readonly rows: number;
  /** Rows no read returned or counted (`rows` less the returned, skipped and failed ones). */
  readonly rowsNotReached: number;
  readonly skipped: number;
}

export interface SkillObservationsCount {
  readonly observations: number;
  readonly observationsSha256: string;
  readonly readFailures: CollectionFactReadFailures;
  readonly reads: number;
  /** The store's three refusal counters, summed over the reads. */
  readonly refusedRows: { readonly exposure: number; readonly invocation: number; readonly unknown: number };
  readonly rows: number;
  readonly rowsNotReached: number;
  readonly skipped: number;
  readonly truncatedReads: number;
}

export interface SessionLaunchEdgesCount {
  /** Stored coverage rows (`session_launch_edge_sessions`). */
  readonly coverageRows: number;
  /** Stored edge rows (`session_launch_edges`). */
  readonly edgeRows: number;
  readonly edges: number;
  readonly edgesSha256: string;
  readonly readFailures: CollectionFactReadFailures;
  readonly reads: number;
  /** Rows no read returned or counted (both tables less the returned, skipped and failed ones). */
  readonly rowsNotReached: number;
  readonly sessions: number;
  readonly sessionsSha256: string;
  /** Edge and coverage rows the reads refused, as the query counts them together. */
  readonly skipped: number;
  readonly truncatedReads: number;
}

export interface CollectionFactsCount {
  readonly codexWorkObservations: CodexWorkObservationsCount | 'table-absent';
  readonly sessionLaunchEdges: SessionLaunchEdgesCount | 'table-absent';
  readonly skillObservations: SkillObservationsCount | 'table-absent';
}

class ReadFailureCounter {
  private readonly reads: Record<string, number> = {};
  rows = 0;

  record(failure: unknown, rows: number): void {
    this.recordReason(describeFailure(failure), rows);
  }

  /** A partition no read can be asked for (a stored key outside the query vocabulary), counted like a failed read. */
  recordReason(reason: string, rows: number): void {
    this.reads[reason] = (this.reads[reason] ?? 0) + 1;
    this.rows += rows;
  }

  result(): CollectionFactReadFailures {
    return {
      reads: Object.fromEntries(Object.entries(this.reads).sort(([left], [right]) => left.localeCompare(right))),
      rows: this.rows,
    };
  }
}

const chunksOf = <T>(values: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

/** Runs `use` on a `readonly`, `query_only` connection, or answers `table-absent` when the table is missing. */
const withCensusConnection = <T>(dbPath: string, table: string, use: (db: Database) => T): T | 'table-absent' => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const exists = db
      .query<{ found: number }, [string]>(
        "SELECT COUNT(*) AS found FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table);
    return exists?.found === 1 ? use(db) : 'table-absent';
  } finally {
    db.close();
  }
};

/**
 * Session ids per Codex work read: under the store's filter bound (500, not exported at b9546b58). The read has no
 * row bound of its own; a bound lowered under this size would show as failed reads, never as missing rows.
 */
const CODEX_WORK_IDS_PER_READ = 100;

/** One read per machine and per `CODEX_WORK_IDS_PER_READ` stored sessions, in key order. */
const countCodexWorkObservations = async (dbPath: string): Promise<CodexWorkObservationsCount | 'table-absent'> => {
  const keys = withCensusConnection(dbPath, 'codex_work_observations', (db) =>
    db
      .query<{ machineId: string; sourceSessionId: string }, []>(
        `SELECT machine_id AS machineId, source_session_id AS sourceSessionId FROM codex_work_observations
          ORDER BY machine_id, source_session_id`,
      )
      .all(),
  );
  if (keys === 'table-absent') {
    return keys;
  }
  const byMachine = new Map<string, string[]>();
  for (const { machineId, sourceSessionId } of keys) {
    byMachine.getOrInsertComputed(machineId, () => []).push(sourceSessionId);
  }
  const observations: unknown[] = [];
  const incomplete: unknown[] = [];
  const failures = new ReadFailureCounter();
  let skipped = 0;
  let reads = 0;
  for (const [machineId, sessionIds] of byMachine) {
    for (const chunk of chunksOf(sessionIds, CODEX_WORK_IDS_PER_READ)) {
      reads += 1;
      const read = await Effect.runPromise(
        Effect.result(queryCodexWorkObservations({ dbPath, machineId, sourceSessionIds: chunk })),
      );
      if (Result.isFailure(read)) {
        failures.record(read.failure, chunk.length);
        continue;
      }
      observations.push(...read.success.observations);
      incomplete.push(...read.success.incompleteSessionIds);
      skipped += read.success.skipped;
    }
  }
  return {
    incompleteSessionIdsSha256: sha256(JSON.stringify(incomplete)),
    observations: observations.length,
    observationsSha256: sha256(JSON.stringify(observations)),
    readFailures: failures.result(),
    reads,
    rows: keys.length,
    rowsNotReached: keys.length - observations.length - skipped - failures.rows,
    skipped,
  };
};

interface SkillPartition {
  readonly harnessKey: string;
  readonly machineId: string;
  readonly rows: number;
  readonly skillName: string;
  readonly tier: string;
}

interface SkillTally {
  failures: ReadFailureCounter;
  observations: unknown[];
  /** The store read; a test passes one that fails or bounds a chosen range. */
  readonly query: typeof querySkillObservations;
  reads: number;
  refused: { exposure: number; invocation: number; unknown: number };
  skipped: number;
  truncatedReads: number;
}

/** One distinct stored `observed_at` text of a partition and the rows stored at it. */
interface SkillInstant {
  readonly observedAt: string;
  readonly rows: number;
}

/**
 * Reads one (machine, harness, skill, tier) partition between two stored `observed_at` texts (inclusive). A read
 * the store's bound cut short is split in two halves of its distinct instants and read again; a single instant
 * with more rows than the bound is counted in `truncatedReads`. A failed read counts the rows of its own
 * instants, so a failed half never counts the rows of the other.
 */
const readSkillPartition = async (
  dbPath: string,
  partition: SkillPartition,
  instants: readonly SkillInstant[],
  tally: SkillTally,
): Promise<void> => {
  const from = instants[0]?.observedAt;
  const to = instants.at(-1)?.observedAt;
  if (from === undefined || to === undefined) {
    return;
  }
  const rangeRows = instants.reduce((total, instant) => total + instant.rows, 0);
  const { tier } = partition;
  if (!isSkillObservationTier(tier)) {
    tally.failures.recordReason('not queryable, unknown tier', rangeRows);
    return;
  }
  const read = await Effect.runPromise(
    Effect.result(
      tally.query({
        dbPath,
        from,
        harnessKey: partition.harnessKey,
        machineId: partition.machineId,
        skillName: partition.skillName,
        tier,
        to,
      }),
    ),
  );
  tally.reads += 1;
  if (Result.isFailure(read)) {
    tally.failures.record(read.failure, rangeRows);
    return;
  }
  if (read.success.truncated && instants.length > 1) {
    const middle = Math.ceil(instants.length / 2);
    await readSkillPartition(dbPath, partition, instants.slice(0, middle), tally);
    await readSkillPartition(dbPath, partition, instants.slice(middle), tally);
    return;
  }
  tally.truncatedReads += read.success.truncated ? 1 : 0;
  tally.observations.push(...read.success.observations);
  tally.skipped += read.success.skipped;
  tally.refused.exposure += read.success.refusedRows.exposure;
  tally.refused.invocation += read.success.refusedRows.invocation;
  tally.refused.unknown += read.success.refusedRows.unknown;
};

export const countSkillObservations = async (
  dbPath: string,
  query: typeof querySkillObservations = querySkillObservations,
): Promise<SkillObservationsCount | 'table-absent'> => {
  const census = withCensusConnection(dbPath, 'skill_observations', (db) => {
    const partitions = db
      .query<SkillPartition, []>(
        `SELECT machine_id AS machineId, harness_key AS harnessKey, skill_name AS skillName, tier, COUNT(*) AS rows
           FROM skill_observations
          GROUP BY machine_id, harness_key, skill_name, tier
          ORDER BY machine_id, harness_key, skill_name, tier`,
      )
      .all();
    const instantsOf = db.query<SkillInstant, [string, string, string, string]>(
      `SELECT observed_at AS observedAt, COUNT(*) AS rows FROM skill_observations
        WHERE machine_id = ? AND harness_key = ? AND skill_name = ? AND tier = ?
        GROUP BY observed_at ORDER BY observed_at`,
    );
    return partitions.map((partition) => ({
      instants: instantsOf.all(partition.machineId, partition.harnessKey, partition.skillName, partition.tier),
      partition,
    }));
  });
  if (census === 'table-absent') {
    return census;
  }
  const tally: SkillTally = {
    failures: new ReadFailureCounter(),
    observations: [],
    query,
    reads: 0,
    refused: { exposure: 0, invocation: 0, unknown: 0 },
    skipped: 0,
    truncatedReads: 0,
  };
  for (const { instants, partition } of census) {
    await readSkillPartition(dbPath, partition, instants, tally);
  }
  const rows = census.reduce((total, { partition }) => total + partition.rows, 0);
  return {
    observations: tally.observations.length,
    observationsSha256: sha256(JSON.stringify(tally.observations)),
    readFailures: tally.failures.result(),
    reads: tally.reads,
    refusedRows: tally.refused,
    rows,
    rowsNotReached: rows - tally.observations.length - tally.skipped - tally.failures.rows,
    skipped: tally.skipped,
    truncatedReads: tally.truncatedReads,
  };
};

interface LaunchParent {
  readonly harnessKey: string;
  readonly machineId: string;
  readonly parentSourceSessionId: string;
  readonly rows: number;
}

/** One read per (machine, harness) and per `MAX_SESSION_LAUNCH_EDGE_QUERY_IDS` parents of either table. */
const countSessionLaunchEdges = async (dbPath: string): Promise<SessionLaunchEdgesCount | 'table-absent'> => {
  const census = withCensusConnection(dbPath, 'session_launch_edges', (db) => ({
    coverageRows: db.query<{ rows: number }, []>('SELECT COUNT(*) AS rows FROM session_launch_edge_sessions').get()
      ?.rows,
    edgeRows: db.query<{ rows: number }, []>('SELECT COUNT(*) AS rows FROM session_launch_edges').get()?.rows,
    parents: db
      .query<LaunchParent, []>(
        `SELECT machine_id AS machineId, harness_key AS harnessKey, parent_source_session_id AS parentSourceSessionId,
                COUNT(*) AS rows
           FROM (SELECT machine_id, harness_key, parent_source_session_id FROM session_launch_edge_sessions
                 UNION ALL
                 SELECT machine_id, harness_key, parent_source_session_id FROM session_launch_edges)
          GROUP BY machine_id, harness_key, parent_source_session_id
          ORDER BY machine_id, harness_key, parent_source_session_id`,
      )
      .all(),
  }));
  if (census === 'table-absent') {
    return census;
  }
  const scopes = new Map<string, LaunchParent[]>();
  for (const parent of census.parents) {
    scopes.getOrInsertComputed(JSON.stringify([parent.machineId, parent.harnessKey]), () => []).push(parent);
  }
  const edges: unknown[] = [];
  const sessions: unknown[] = [];
  const failures = new ReadFailureCounter();
  let skipped = 0;
  let reads = 0;
  let truncatedReads = 0;
  for (const parents of scopes.values()) {
    for (const chunk of chunksOf(parents, MAX_SESSION_LAUNCH_EDGE_QUERY_IDS)) {
      const [first] = chunk;
      if (first === undefined) {
        continue;
      }
      const harnessKey = harnessKeys.find((key) => key === first.harnessKey);
      if (harnessKey === undefined) {
        failures.recordReason(
          'not queryable, unknown harness',
          chunk.reduce((total, parent) => total + parent.rows, 0),
        );
        continue;
      }
      reads += 1;
      const read = await Effect.runPromise(
        Effect.result(
          querySessionLaunchEdges({
            dbPath,
            harnessKey,
            machineId: first.machineId,
            parentSourceSessionIds: chunk.map((parent) => parent.parentSourceSessionId),
          }),
        ),
      );
      if (Result.isFailure(read)) {
        failures.record(
          read.failure,
          chunk.reduce((total, parent) => total + parent.rows, 0),
        );
        continue;
      }
      edges.push(...read.success.edges);
      sessions.push(...read.success.sessions);
      skipped += read.success.skipped;
      truncatedReads += read.success.truncated ? 1 : 0;
    }
  }
  const coverageRows = census.coverageRows ?? 0;
  const edgeRows = census.edgeRows ?? 0;
  return {
    coverageRows,
    edgeRows,
    edges: edges.length,
    edgesSha256: sha256(JSON.stringify(edges)),
    readFailures: failures.result(),
    reads,
    rowsNotReached: coverageRows + edgeRows - edges.length - sessions.length - skipped - failures.rows,
    sessions: sessions.length,
    sessionsSha256: sha256(JSON.stringify(sessions)),
    skipped,
    truncatedReads,
  };
};

export const countCollectionFacts = async (dbPath: string): Promise<CollectionFactsCount> => ({
  codexWorkObservations: await countCodexWorkObservations(dbPath),
  sessionLaunchEdges: await countSessionLaunchEdges(dbPath),
  skillObservations: await countSkillObservations(dbPath),
});
