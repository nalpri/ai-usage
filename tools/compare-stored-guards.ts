#!/usr/bin/env bun
/**
 * Prints, as JSON, what the stored-fact guards of this checkout accept in a usage store (plan 148 phase E):
 * run it on a copy of a store, once on a branch that changes a guard and once on its base with this same
 * file copied in, and compare the two outputs byte for byte. Any difference is a stored row newly accepted
 * or newly rejected.
 *
 * `bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>`
 *
 * Families: `usageRows` (the stored usage rows), `delegation` (each stored delegation job, evaluation and
 * qualification read through the store's own reads, then each qualification through the engine's re-check) and
 * `reviewAttempts` (the stored review attempts read through the store's own read, partition by partition).
 *
 * Read-only: the reads go through `@ai-usage/usage-store/reader` (`query_only`); the census, the id
 * enumeration and the review attempt partitions open the file `readonly` with `query_only` set. The output holds
 * counts and sha256 digests only: no row content, no row key or id, no title, no path. It uses only exports that
 * existed before phase E, so the file runs unchanged on the base commit.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { parseDelegationQualification } from '@ai-usage/report-core/delegation-qualification';
import { isSerializedMergeRow, migrateLegacySerializedMergeRow } from '@ai-usage/report-core/merge-bundle';
import { MAX_PORTABLE_USAGE_BYTES } from '@ai-usage/report-core/portable-usage';
import { parseUsageSnapshot } from '@ai-usage/report-core/snapshot';
import { REVIEW_ATTEMPT_BOUNDS, type ReviewAttemptState } from '@ai-usage/report-core/work-attempts';
import {
  queryDelegationEvaluations,
  queryDelegationJobs,
  queryReportRows,
  queryReviewAttempts,
  readDelegationQualification,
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

/**
 * The stored review attempts as the store's own read returns them (`queryReviewAttempts`), read whole: one read
 * per (machine, target, state) partition, the finest the read filters, so a list bound truncates nothing unless one
 * partition holds more rows than the bound (`truncatedReads` counts those reads). A read that fails (a JSON column
 * that no longer decodes fails it as `corrupt`) is counted by its tag and reason, with the rows of its partition.
 */
export interface ReviewAttemptsCount {
  /** Rows the reads returned as attempts. */
  readonly attempts: number;
  /** sha256 of the returned attempts as JSON, partition after partition, in the order each read returns them. */
  readonly attemptsSha256: string;
  readonly partitions: number;
  /** Failed reads by `<tag>, <reason>`. */
  readonly readFailures: Readonly<Record<string, number>>;
  readonly rows: number;
  /** Rows of the partitions whose read failed. */
  readonly rowsInFailedReads: number;
  /** Rows no read reached (`rows` less the returned, skipped and failed ones); 0 unless a read was truncated. */
  readonly rowsNotReached: number;
  /** Rows the reads counted as no longer valid. */
  readonly skipped: number;
  readonly truncatedReads: number;
  /** Skipped rows listed for their reservation's release (`UnreadableReviewAttempt`). */
  readonly unreadable: number;
  /** sha256 of the listed tuples as JSON, in the same order as the attempts. */
  readonly unreadableSha256: string;
}

/** Stored rows of one verdict, by count and the sha256 of their sorted ids (never the ids themselves). */
export interface IdCensus {
  readonly count: number;
  readonly idsSha256: string;
}

/** Rows the store's own read returned, with the sha256 of what it returned, in id order. */
export interface ReadCensus extends IdCensus {
  readonly outputSha256: string;
}

export interface DelegationComparison {
  readonly evaluations: {
    /** Per job id that has evaluations, the store's read of them (`queryDelegationEvaluations`). */
    readonly jobs: number;
    readonly read: ReadCensus;
    /** Job ids whose read failed, by failure (tag and reason). */
    readonly readFailures: Readonly<Record<string, IdCensus>>;
    readonly skipped: number;
  };
  readonly jobs: {
    /** Per stored job id, the store's read (`queryDelegationJobs({ jobId })`). */
    readonly ok: ReadCensus;
    /** Job ids whose read failed, by failure (tag and reason). */
    readonly readFailures: Readonly<Record<string, IdCensus>>;
    readonly rows: number;
    /** Skipped rows the read can no longer release (counted in `skipped` only). */
    readonly skipped: IdCensus;
    /** Skipped rows returned as a releasable tuple. */
    readonly unreadable: IdCensus;
  };
  readonly qualifications: {
    /** Of the qualifications the store returned, those `parseDelegationQualification` accepts (the engine's re-check). */
    readonly reparsed: ReadCensus;
    /** Of the qualifications the store returned, those `parseDelegationQualification` refuses. */
    readonly reparseRefused: IdCensus;
    /** Qualifications whose read failed, by failure (tag and reason). */
    readonly readFailures: Readonly<Record<string, IdCensus>>;
    readonly readSkipped: IdCensus;
    readonly rows: number;
  };
  /** `false` for a store without the delegation tables: every count is then zero. */
  readonly tables: boolean;
}

export interface StoredGuardComparison {
  readonly delegation: DelegationComparison;
  readonly reviewAttempts: ReviewAttemptsCount;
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

interface ReviewAttemptPartition {
  readonly harness: string;
  readonly machineId: string;
  readonly rows: number;
  readonly sourceSessionId: string;
  readonly state: string;
}

const reviewAttemptPartitions = (dbPath: string): readonly ReviewAttemptPartition[] => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    return db
      .query<ReviewAttemptPartition, []>(
        `SELECT machine_id AS machineId, target_harness AS harness, source_session_id AS sourceSessionId, state,
                COUNT(*) AS rows
           FROM review_attempts
          GROUP BY machine_id, target_harness, source_session_id, state
          ORDER BY machine_id, target_harness, source_session_id, state`,
      )
      .all();
  } finally {
    db.close();
  }
};

/** Ids grouped under a verdict; each census digests its ids sorted, so the read order never matters. */
class IdTally {
  private readonly ids: string[] = [];
  private readonly outputs = new Map<string, string>();

  add(id: string, output?: unknown): void {
    this.ids.push(id);
    if (output !== undefined) {
      this.outputs.set(id, JSON.stringify(output));
    }
  }

  census(): IdCensus {
    return { count: this.ids.length, idsSha256: sha256([...this.ids].sort().join('\n')) };
  }

  readCensus(): ReadCensus {
    const sorted = [...this.ids].sort();
    return {
      count: sorted.length,
      idsSha256: sha256(sorted.join('\n')),
      outputSha256: sha256(sorted.map((id) => this.outputs.get(id) ?? '').join('\n')),
    };
  }
}

class FailureTally {
  private readonly byFailure = new Map<string, IdTally>();

  add(failure: string, id: string): void {
    const tally = this.byFailure.get(failure) ?? new IdTally();
    tally.add(id);
    this.byFailure.set(failure, tally);
  }

  census(): Readonly<Record<string, IdCensus>> {
    return Object.fromEntries(
      [...this.byFailure.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([failure, tally]) => [failure, tally.census()]),
    );
  }
}

const DELEGATION_TABLES = ['delegation_evaluations', 'delegation_jobs', 'delegation_qualifications'];

/** The ids to read, from a connection opened `readonly` with `query_only` set; `null` without the delegation tables. */
const delegationIds = (
  dbPath: string,
): {
  readonly evaluationJobIds: readonly string[];
  readonly jobIds: readonly string[];
  readonly qualifications: readonly { readonly machineId: string; readonly qualificationId: string }[];
} | null => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'delegation_%'")
      .all()
      .map(({ name }) => name);
    if (!DELEGATION_TABLES.every((table) => tables.includes(table))) {
      return null;
    }
    return {
      evaluationJobIds: db
        .query<{ job_id: string }, []>('SELECT DISTINCT job_id FROM delegation_evaluations ORDER BY job_id')
        .all()
        .map(({ job_id }) => job_id),
      jobIds: db
        .query<{ job_id: string }, []>('SELECT DISTINCT job_id FROM delegation_jobs ORDER BY job_id')
        .all()
        .map(({ job_id }) => job_id),
      qualifications: db
        .query<{ machine_id: string; qualification_id: string }, []>(
          'SELECT machine_id, qualification_id FROM delegation_qualifications ORDER BY machine_id, qualification_id',
        )
        .all()
        .map((row) => ({ machineId: row.machine_id, qualificationId: row.qualification_id })),
    };
  } finally {
    db.close();
  }
};

const countReviewAttempts = async (dbPath: string): Promise<ReviewAttemptsCount> => {
  const partitions = reviewAttemptPartitions(dbPath);
  const attempts: unknown[] = [];
  const unreadable: unknown[] = [];
  const readFailures: Record<string, number> = {};
  let skipped = 0;
  let truncatedReads = 0;
  let rowsInFailedReads = 0;
  for (const partition of partitions) {
    const read = await Effect.runPromise(
      Effect.result(
        queryReviewAttempts({
          dbPath,
          limit: REVIEW_ATTEMPT_BOUNDS.maxListLimit,
          machineId: partition.machineId,
          states: [partition.state as ReviewAttemptState],
          target: { harness: partition.harness, sourceSessionId: partition.sourceSessionId },
        }),
      ),
    );
    if (Result.isFailure(read)) {
      const reason = describeFailure(read.failure);
      readFailures[reason] = (readFailures[reason] ?? 0) + 1;
      rowsInFailedReads += partition.rows;
      continue;
    }
    attempts.push(...read.success.attempts);
    unreadable.push(...read.success.unreadable);
    skipped += read.success.skipped;
    truncatedReads += read.success.truncated ? 1 : 0;
  }
  const rows = partitions.reduce((total, partition) => total + partition.rows, 0);
  return {
    attempts: attempts.length,
    attemptsSha256: sha256(JSON.stringify(attempts)),
    partitions: partitions.length,
    readFailures: Object.fromEntries(Object.entries(readFailures).sort(([left], [right]) => left.localeCompare(right))),
    rows,
    rowsInFailedReads,
    rowsNotReached: rows - attempts.length - skipped - rowsInFailedReads,
    skipped,
    truncatedReads,
    unreadable: unreadable.length,
    unreadableSha256: sha256(JSON.stringify(unreadable)),
  };
};

const settle = async <Value, Failure>(
  effect: Effect.Effect<Value, Failure>,
): Promise<{ readonly failure: string } | { readonly value: Value }> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return Result.isSuccess(result) ? { value: result.success } : { failure: describeFailure(result.failure) };
};

const censusDelegationJobs = async (
  dbPath: string,
  jobIds: readonly string[],
): Promise<DelegationComparison['jobs']> => {
  const ok = new IdTally();
  const unreadable = new IdTally();
  const skipped = new IdTally();
  const failures = new FailureTally();
  let rows = 0;
  for (const jobId of jobIds) {
    const read = await settle(queryDelegationJobs({ dbPath, jobId }));
    if ('failure' in read) {
      failures.add(read.failure, jobId);
      continue;
    }
    const { jobs, unreadable: tuples } = read.value;
    rows += jobs.length + read.value.skipped;
    for (const job of jobs) {
      ok.add(jobId, job);
    }
    for (const tuple of tuples) {
      unreadable.add(tuple.jobId);
    }
    for (let index = tuples.length; index < read.value.skipped; index += 1) {
      skipped.add(jobId);
    }
  }
  return {
    ok: ok.readCensus(),
    readFailures: failures.census(),
    rows,
    skipped: skipped.census(),
    unreadable: unreadable.census(),
  };
};

const censusDelegationEvaluations = async (
  dbPath: string,
  jobIds: readonly string[],
): Promise<DelegationComparison['evaluations']> => {
  const read = new IdTally();
  const failures = new FailureTally();
  let skipped = 0;
  for (const jobId of jobIds) {
    const result = await settle(queryDelegationEvaluations({ dbPath, jobIds: [jobId] }));
    if ('failure' in result) {
      failures.add(result.failure, jobId);
      continue;
    }
    skipped += result.value.skipped;
    if (result.value.evaluations.length > 0) {
      read.add(jobId, result.value.evaluations);
    }
  }
  return { jobs: jobIds.length, read: read.readCensus(), readFailures: failures.census(), skipped };
};

const censusDelegationQualifications = async (
  dbPath: string,
  keys: readonly { readonly machineId: string; readonly qualificationId: string }[],
): Promise<DelegationComparison['qualifications']> => {
  const reparsed = new IdTally();
  const reparseRefused = new IdTally();
  const readSkipped = new IdTally();
  const failures = new FailureTally();
  for (const key of keys) {
    const id = JSON.stringify([key.machineId, key.qualificationId]);
    const read = await settle(readDelegationQualification({ dbPath, ...key }));
    if ('failure' in read) {
      failures.add(read.failure, id);
      continue;
    }
    if (read.value.record === null) {
      readSkipped.add(id);
      continue;
    }
    const parsed = parseDelegationQualification(read.value.record.qualification);
    if (parsed === null) {
      reparseRefused.add(id);
    } else {
      reparsed.add(id, parsed);
    }
  }
  return {
    readFailures: failures.census(),
    readSkipped: readSkipped.census(),
    reparsed: reparsed.readCensus(),
    reparseRefused: reparseRefused.census(),
    rows: keys.length,
  };
};

const censusDelegation = async (dbPath: string): Promise<DelegationComparison> => {
  const ids = delegationIds(dbPath);
  return {
    evaluations: await censusDelegationEvaluations(dbPath, ids?.evaluationJobIds ?? []),
    jobs: await censusDelegationJobs(dbPath, ids?.jobIds ?? []),
    qualifications: await censusDelegationQualifications(dbPath, ids?.qualifications ?? []),
    tables: ids !== null,
  };
};

export const compareStoredGuards = async (dbPath: string): Promise<StoredGuardComparison> => {
  const usageRows = {
    census: censusUsageRows(dbPath),
    reportRows: await countReportRows(dbPath),
    reportRowsEveryStatus: await countReportRows(dbPath, ['active', 'superseded', 'deleted']),
  };
  return {
    delegation: await censusDelegation(dbPath),
    reviewAttempts: await countReviewAttempts(dbPath),
    usageRows,
  };
};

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
