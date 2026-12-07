#!/usr/bin/env bun
/**
 * Prints, as JSON, what the stored-fact guards of this checkout accept in a usage store (plan 148 phase E):
 * run it on a copy of a store, once on a branch that changes a guard and once on its base with this same
 * file copied in, and compare the two outputs byte for byte. Any difference is a stored row newly accepted
 * or newly rejected.
 *
 * `bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>`
 *
 * Read-only: the report and collection-fact reads go through `@ai-usage/usage-store/reader` (`query_only`), the
 * census and the partition listings open the file `readonly` with `query_only` set. The output holds counts and sha256 digests only: no row
 * content, no row key, no title, no path. It uses only exports that existed before phase E, so the file
 * runs unchanged on the base commit.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { harnessKeys } from '@ai-usage/report-core/harness-metadata';
import { isSerializedMergeRow, migrateLegacySerializedMergeRow } from '@ai-usage/report-core/merge-bundle';
import { MAX_PORTABLE_USAGE_BYTES } from '@ai-usage/report-core/portable-usage';
import { isSkillObservationTier } from '@ai-usage/report-core/skill-observation';
import { parseUsageSnapshot } from '@ai-usage/report-core/snapshot';
import {
  MAX_SESSION_LAUNCH_EDGE_QUERY_IDS,
  queryCodexWorkObservations,
  queryReportRows,
  querySessionLaunchEdges,
  querySkillObservations,
} from '@ai-usage/usage-store/reader';
import { Effect, Result } from 'effect';

export interface GuardCensus {
  readonly accepted: number;
  readonly rejected: number;
  /** sha256 of the rejected row keys, sorted and joined with `\n`; the digest of the empty text when none. */
  readonly rejectedRowKeysSha256: string;
}

/** Rows set aside from a census, by count and the sha256 of their sorted row keys. */
export interface NotProbedRows {
  readonly rowKeysSha256: string;
  readonly rows: number;
}

export interface ReportRowsCount {
  readonly rows: number;
  /** sha256 of the returned rows as JSON, in the order the read returns them. */
  readonly rowsSha256: string;
  readonly skipped: number;
}

export interface StoredGuardComparison {
  readonly collectionFacts: CollectionFactsCount;
  readonly usageRows: {
    readonly census: {
      readonly legacyV2Migration: GuardCensus;
      readonly mergeRow: GuardCensus;
      /** Rows whose text is not JSON; they enter no guard below. */
      readonly notJson: number;
      readonly rows: number;
      /** The stored row without its four merge keys, as a one-row v3 snapshot. */
      readonly snapshotRow: GuardCensus;
      /**
       * Rows whose snapshot row (the stored row without its four merge keys) the envelope cannot carry
       * unchanged, so `snapshotRow` does not count them: a number JSON cannot write back (an overflow read as an
       * infinity, or -0), or an envelope past the snapshot byte limit.
       */
      readonly snapshotRowNotProbed: NotProbedRows;
    };
    readonly reportRows: ReportRowsCount;
    readonly reportRowsEveryStatus: ReportRowsCount;
  };
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const MERGE_KEYS = new Set(['contentHash', 'rowKey', 'sourceFingerprint', 'status']);
const CENSUS_MACHINE = { id: 'census', label: 'census' };

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * Containers nested at most this deep are written by `JSON.stringify` itself, which recurses once per level
 * and overflows the call stack somewhere past 10,000 levels; deeper values go through `writeParsedJson`. Both
 * write the same text, so the bound changes only how the text is built, never an outcome.
 */
const NATIVE_WRITE_DEPTH = 1000;

/**
 * Whether the value holds a number `JSON.stringify` would not write back as itself, and, when it does not,
 * how deep its containers nest. Iterative, with its own stack: a stored row nests as deep as `JSON.parse`
 * accepts, far deeper than the call stack allows.
 */
const scanParsedJson = (root: unknown): { readonly depth: number; readonly unwritableNumber: boolean } => {
  // Two parallel stacks rather than one object per member: a very wide row stays cheap to scan.
  const values: unknown[] = [root];
  const depths: number[] = [0];
  let depth = 0;
  while (values.length > 0) {
    const value = values.pop();
    const level = (depths.pop() ?? 0) + 1;
    if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) {
      return { depth, unwritableNumber: true };
    }
    if (typeof value === 'object' && value !== null) {
      depth = Math.max(depth, level);
      for (const child of Object.values(value)) {
        values.push(child);
        depths.push(level);
      }
    }
  }
  return { depth, unwritableNumber: false };
};

/** One open container being written: its members (array items or object keys) and the next one to write. */
type WriteFrame =
  | { readonly items: readonly unknown[]; index: number }
  | { readonly keys: readonly string[]; readonly record: Readonly<Record<string, unknown>>; index: number };

const WRITE_CHUNK_PIECES = 4096;

/** Joins the written pieces into chunks as it goes, so they can be collected, and reports past `maxLength`. */
class WriteSink {
  private readonly chunks: string[] = [];
  private pieces: string[] = [];
  private length = 0;
  readonly maxLength: number;

  constructor(maxLength: number) {
    this.maxLength = maxLength;
  }

  /** False once the text written so far is longer than `maxLength`. */
  write(piece: string): boolean {
    this.pieces.push(piece);
    this.length += piece.length;
    if (this.pieces.length >= WRITE_CHUNK_PIECES) {
      this.chunks.push(this.pieces.join(''));
      this.pieces = [];
    }
    return this.length <= this.maxLength;
  }

  text(): string {
    this.chunks.push(this.pieces.join(''));
    this.pieces = [];
    return this.chunks.join('');
  }
}

/** Writes a leaf, or the opening text of a container and pushes its frame. False once past the length. */
const writeValue = (sink: WriteSink, stack: WriteFrame[], value: unknown): boolean => {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return sink.write(JSON.stringify(value));
  }
  if (Array.isArray(value)) {
    stack.push({ index: 0, items: value });
    return sink.write('[');
  }
  if (isRecord(value)) {
    stack.push({ index: 0, keys: Object.keys(value), record: value });
    return sink.write('{');
  }
  throw new TypeError(`writeParsedJson: not a parsed JSON value (${typeof value})`);
};

/** Writes the next member of the innermost open container, or closes it. False once past the length. */
const writeNextMember = (sink: WriteSink, stack: WriteFrame[]): boolean => {
  const frame = stack.at(-1);
  if (frame === undefined) {
    return true;
  }
  const isArray = 'items' in frame;
  const size = isArray ? frame.items.length : frame.keys.length;
  if (frame.index >= size) {
    stack.pop();
    return sink.write(isArray ? ']' : '}');
  }
  const index = frame.index;
  frame.index += 1;
  if (index > 0 && !sink.write(',')) {
    return false;
  }
  if (isArray) {
    return writeValue(sink, stack, frame.items[index]);
  }
  const key = frame.keys[index] ?? '';
  return sink.write(`${JSON.stringify(key)}:`) && writeValue(sink, stack, frame.record[key]);
};

/**
 * `JSON.stringify` for a parsed JSON value (objects, arrays, strings, finite numbers, booleans, null), with
 * the same text, but iterative: `JSON.stringify` recurses once per level and overflows the call stack on a
 * row `JSON.parse` accepted. It walks each container with a cursor and keeps the text in large chunks, so a
 * very wide value costs about what `JSON.stringify` costs. `undefined` once the text is longer than
 * `maxLength` (in UTF-16 code units); it stops writing there. Any other value is a defect of the caller and
 * throws.
 */
export const writeParsedJson = (root: unknown, maxLength = Number.POSITIVE_INFINITY): string | undefined => {
  const sink = new WriteSink(maxLength);
  const stack: WriteFrame[] = [];
  let withinLength = writeValue(sink, stack, root);
  while (withinLength && stack.length > 0) {
    withinLength = writeNextMember(sink, stack);
  }
  return withinLength ? sink.text() : undefined;
};

/**
 * The snapshot-row guard is private to `snapshot.ts`; a one-row v3 snapshot reaches it through the public
 * parser. Its machine copies the row's own, so the machine checks pass whenever the row guard does.
 * `not-probed` when the envelope text would not carry the snapshot row unchanged (the stored row without its
 * merge keys) or would pass the byte limit: the parser would then judge a different value, or refuse the text
 * before any row guard. Depth alone never sets a row aside: a deep envelope is written iteratively.
 */
const snapshotRowOutcome = (parsed: unknown): 'accepted' | 'not-probed' | 'rejected' => {
  const row = isRecord(parsed)
    ? Object.fromEntries(Object.entries(parsed).filter(([key]) => !MERGE_KEYS.has(key)))
    : parsed;
  const scan = scanParsedJson(row);
  if (scan.unwritableNumber) {
    return 'not-probed';
  }
  const source = isRecord(row) && isRecord(row.source) ? row.source : {};
  const machine =
    nonEmptyString(source.machineId) && typeof source.machineLabel === 'string'
      ? { id: source.machineId, label: source.machineLabel }
      : CENSUS_MACHINE;
  const envelope = {
    generatedAt: '2026-01-01T00:00:00.000Z',
    machine,
    rows: [row],
    schemaVersion: 3,
    snapshotId: 'census',
    source: { appVersion: null, platform: 'linux' },
  };
  // A UTF-8 text is never shorter in bytes than in UTF-16 code units, so a text cut off past the byte limit
  // as a length would also pass it in bytes: the outcome is the one the whole text would give.
  const text =
    scan.depth <= NATIVE_WRITE_DEPTH ? JSON.stringify(envelope) : writeParsedJson(envelope, MAX_PORTABLE_USAGE_BYTES);
  if (text === undefined || Buffer.byteLength(text, 'utf8') > MAX_PORTABLE_USAGE_BYTES) {
    return 'not-probed';
  }
  try {
    parseUsageSnapshot(text);
    return 'accepted';
  } catch {
    return 'rejected';
  }
};

class CensusCounter {
  accepted = 0;
  readonly rejectedKeys: string[] = [];

  record(accepted: boolean, rowKey: string): void {
    if (accepted) {
      this.accepted += 1;
    } else {
      this.rejectedKeys.push(rowKey);
    }
  }

  result(): GuardCensus {
    return {
      accepted: this.accepted,
      rejected: this.rejectedKeys.length,
      rejectedRowKeysSha256: sha256([...this.rejectedKeys].sort().join('\n')),
    };
  }
}

const censusUsageRows = (dbPath: string): StoredGuardComparison['usageRows']['census'] => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const merge = new CensusCounter();
    const legacy = new CensusCounter();
    const snapshot = new CensusCounter();
    const notProbedKeys: string[] = [];
    let rows = 0;
    let notJson = 0;
    const records = db.query<{ row_json: unknown; row_key: string }, []>(
      'SELECT row_key, row_json FROM usage_rows ORDER BY row_key',
    );
    for (const record of records.iterate()) {
      rows += 1;
      let parsed: unknown;
      try {
        parsed = typeof record.row_json === 'string' ? (JSON.parse(record.row_json) as unknown) : undefined;
      } catch {
        parsed = undefined;
      }
      if (parsed === undefined) {
        notJson += 1;
        continue;
      }
      merge.record(isSerializedMergeRow(parsed), record.row_key);
      legacy.record(migrateLegacySerializedMergeRow(parsed) !== null, record.row_key);
      const outcome = snapshotRowOutcome(parsed);
      if (outcome === 'not-probed') {
        notProbedKeys.push(record.row_key);
      } else {
        snapshot.record(outcome === 'accepted', record.row_key);
      }
    }
    return {
      legacyV2Migration: legacy.result(),
      mergeRow: merge.result(),
      notJson,
      rows,
      snapshotRow: snapshot.result(),
      snapshotRowNotProbed: { rowKeysSha256: sha256(notProbedKeys.sort().join('\n')), rows: notProbedKeys.length },
    };
  } finally {
    db.close();
  }
};

const countReportRows = async (
  dbPath: string,
  statuses?: ('active' | 'deleted' | 'superseded')[],
): Promise<ReportRowsCount> => {
  const result = await Effect.runPromise(queryReportRows(statuses === undefined ? { dbPath } : { dbPath, statuses }));
  return { rows: result.rows.length, rowsSha256: sha256(JSON.stringify(result.rows)), skipped: result.skipped };
};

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

const countCollectionFacts = async (dbPath: string): Promise<CollectionFactsCount> => ({
  codexWorkObservations: await countCodexWorkObservations(dbPath),
  sessionLaunchEdges: await countSessionLaunchEdges(dbPath),
  skillObservations: await countSkillObservations(dbPath),
});

export const compareStoredGuards = async (dbPath: string): Promise<StoredGuardComparison> => ({
  collectionFacts: await countCollectionFacts(dbPath),
  usageRows: {
    census: censusUsageRows(dbPath),
    reportRows: await countReportRows(dbPath),
    reportRowsEveryStatus: await countReportRows(dbPath, ['active', 'superseded', 'deleted']),
  },
});

const USAGE = 'Usage: bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>';

const parseArguments = (argv: readonly string[]): string | undefined =>
  argv.length === 2 && argv[0] === '--db' && nonEmptyString(argv[1]) ? argv[1] : undefined;

/**
 * Names a failure by its tag (or error name) and reason only: store error messages carry the database path,
 * and this output is meant to be pasted into reports.
 */
const describeFailure = (error: unknown): string => {
  if (!(typeof error === 'object' && error !== null)) {
    return typeof error;
  }
  let name = error instanceof Error ? error.name : 'unknown';
  if ('_tag' in error && typeof error._tag === 'string') {
    name = error._tag;
  }
  return 'reason' in error && typeof error.reason === 'string' ? `${name}, ${error.reason}` : name;
};

if (import.meta.main) {
  const dbPath = parseArguments(process.argv.slice(2));
  if (dbPath === undefined) {
    process.stderr.write(`compare-stored-guards: ${USAGE}\n`);
    process.exit(1);
  }
  try {
    const comparison = await compareStoredGuards(dbPath);
    process.stdout.write(`${JSON.stringify(comparison, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`compare-stored-guards: failed (${describeFailure(error)})\n`);
    process.exit(1);
  }
}
