#!/usr/bin/env bun
/**
 * Prints, as JSON, what the stored-fact guards of this checkout accept in a usage store (plan 148 phase E):
 * run it on a copy of a store, once on a branch that changes a guard and once on its base with this same
 * file copied in, and compare the two outputs byte for byte. Any difference is a stored row newly accepted
 * or newly rejected.
 *
 * `bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>`
 *
 * Read-only: the report read goes through `@ai-usage/usage-store/reader` (`query_only`), the census opens
 * the file `readonly` with `query_only` set. The output holds counts and sha256 digests only: no row
 * content, no row key, no title, no path. It uses only exports that existed before phase E, so the file
 * runs unchanged on the base commit.
 *
 * The `servedRevision` family reads the current served report revision (whose stored JSON goes through the
 * session, row, anchor, support and focused result parsers) the way the web server does: every page of a
 * default Sessions request, the campaign children of every campaign row met, a session detail anchor and a
 * lookup for every row met, and one default Overview and Breakdown. It prints, per read kind, how many reads
 * succeeded, how many failed by error tag, reason and cause class, and a digest of the successful results.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { isSerializedMergeRow, migrateLegacySerializedMergeRow } from '@ai-usage/report-core/merge-bundle';
import { MAX_PORTABLE_USAGE_BYTES } from '@ai-usage/report-core/portable-usage';
import { parseUsageSnapshot } from '@ai-usage/report-core/snapshot';
import {
  queryCurrentServedReportRevision,
  queryCurrentServedReportRevisionBootstrap,
  queryReportRows,
  queryServedReportRevisionSupport,
  queryServedRevisionData,
} from '@ai-usage/usage-store/reader';
import { Cause, Effect, Exit } from 'effect';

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

/** The reads of one kind: successes with a digest of their results, failures by error tag, reason and cause class. */
export interface ServedReadCount {
  readonly failed: Readonly<Record<string, number>>;
  /** sha256 of the successful results as JSON, one per line, in read order. */
  readonly resultsSha256: string;
  readonly succeeded: number;
}

export interface ServedRevisionComparison {
  readonly bootstrap: ServedReadCount;
  readonly breakdown: ServedReadCount;
  readonly campaignChildren: ServedReadCount;
  /** `present`, or the failure of the current-revision read (when it fails, no other read runs). */
  readonly current: string;
  readonly overview: ServedReadCount;
  readonly sessionDetailAnchor: ServedReadCount;
  readonly sessionLookup: ServedReadCount;
  readonly sessions: ServedReadCount;
  readonly support: ServedReadCount;
}

export interface StoredGuardComparison {
  readonly servedRevision: ServedRevisionComparison;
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

/**
 * Names a served read failure by its tag (or error name), reason and cause class only: store error messages
 * carry the database path, and parser messages may carry stored text.
 */
const describeServedFailure = (exit: Exit.Exit<unknown, unknown>): string => {
  const error: unknown = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  if (!(typeof error === 'object' && error !== null)) {
    return typeof error;
  }
  let name = error instanceof Error ? error.name : 'unknown';
  if ('_tag' in error && typeof error._tag === 'string') {
    name = error._tag;
  }
  const reason = 'reason' in error && typeof error.reason === 'string' ? `, ${error.reason}` : '';
  const cause = 'cause' in error && error.cause instanceof Error ? `, ${error.cause.constructor.name}` : '';
  return `${name}${reason}${cause}`;
};

class ServedReadCounter {
  private readonly failed: Record<string, number> = {};
  private readonly results: string[] = [];

  async read<T>(effect: Effect.Effect<T, unknown>): Promise<T | undefined> {
    const exit = await Effect.runPromiseExit(effect);
    if (Exit.isSuccess(exit)) {
      this.results.push(sha256(JSON.stringify(exit.value)));
      return exit.value;
    }
    const failure = describeServedFailure(exit);
    this.failed[failure] = (this.failed[failure] ?? 0) + 1;
  }

  result(): ServedReadCount {
    return {
      failed: Object.fromEntries(Object.entries(this.failed).sort(([left], [right]) => left.localeCompare(right))),
      resultsSha256: sha256(this.results.join('\n')),
      succeeded: this.results.length,
    };
  }
}

/** The page size of the paged served reads: the largest a Session query accepts. */
const SERVED_PAGE_SIZE = 200;

export interface StoredGuardOptions {
  /** A smaller page size, so a test store of a few rows still spans several pages. */
  readonly servedPageSize?: number;
}

interface ServedPage {
  readonly items: readonly unknown[];
  readonly nextCursor: string | null;
}

const isServedPage = (value: unknown): value is ServedPage =>
  isRecord(value) && Array.isArray(value.items) && (value.nextCursor === null || typeof value.nextCursor === 'string');

/** The row id of a presentation row, and the campaign key of a campaign aggregate row (more than one member). */
const rowFacts = (row: unknown): { readonly campaignKey?: string; readonly rowId?: string } => {
  if (!isRecord(row)) {
    return {};
  }
  const rowId = typeof row.rowId === 'string' ? row.rowId : undefined;
  const isCampaign = typeof row.campaignTotalCount === 'number' && row.campaignTotalCount > 1;
  const campaignKey = isCampaign && typeof row.campaignKey === 'string' ? row.campaignKey : undefined;
  return { ...(rowId === undefined ? {} : { rowId }), ...(campaignKey === undefined ? {} : { campaignKey }) };
};

const defaultSessionQuery = (revision: string, cursor: string | null, pageSize: number) => ({
  cursor,
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  pageSize,
  range: { from: null, to: null },
  revision,
  sort: [{ desc: true, id: 'date' }],
});

/** Every page of one paged read, following its cursors; each page's rows go to `visit`. */
const walkPages = async (
  counter: ServedReadCounter,
  readPage: (cursor: string | null) => Effect.Effect<unknown, unknown>,
  visit: (page: ServedPage) => void,
): Promise<void> => {
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: unknown = await counter.read(readPage(cursor));
    if (!isServedPage(page)) {
      return;
    }
    visit(page);
    cursor = page.nextCursor;
    if (cursor !== null && seen.has(cursor)) {
      return;
    }
    if (cursor !== null) {
      seen.add(cursor);
    }
  } while (cursor !== null);
};

const compareServedRevision = async (dbPath: string, pageSize: number): Promise<ServedRevisionComparison> => {
  const counters = {
    bootstrap: new ServedReadCounter(),
    breakdown: new ServedReadCounter(),
    campaignChildren: new ServedReadCounter(),
    overview: new ServedReadCounter(),
    sessionDetailAnchor: new ServedReadCounter(),
    sessionLookup: new ServedReadCounter(),
    sessions: new ServedReadCounter(),
    support: new ServedReadCounter(),
  };
  const results = () => ({
    bootstrap: counters.bootstrap.result(),
    breakdown: counters.breakdown.result(),
    campaignChildren: counters.campaignChildren.result(),
    overview: counters.overview.result(),
    sessionDetailAnchor: counters.sessionDetailAnchor.result(),
    sessionLookup: counters.sessionLookup.result(),
    sessions: counters.sessions.result(),
    support: counters.support.result(),
  });
  const current = await Effect.runPromiseExit(queryCurrentServedReportRevision({ dbPath }));
  if (!Exit.isSuccess(current)) {
    return { current: describeServedFailure(current), ...results() };
  }
  const { revision } = current.value;
  const data = (kind: Parameters<typeof queryServedRevisionData>[0]['kind'], request: unknown) =>
    queryServedRevisionData({ dbPath, kind, request, revision });
  await counters.support.read(queryServedReportRevisionSupport({ dbPath, revision }));
  await counters.bootstrap.read(queryCurrentServedReportRevisionBootstrap({ dbPath }));
  // Distinct, in the order first met: a campaign's root row is met on every page of its children.
  const rowIds = new Set<string>();
  const campaignKeys = new Set<string>();
  const collect = (row: unknown): void => {
    const facts = rowFacts(row);
    if (facts.rowId !== undefined) {
      rowIds.add(facts.rowId);
    }
    if (facts.campaignKey !== undefined) {
      campaignKeys.add(facts.campaignKey);
    }
  };
  await walkPages(
    counters.sessions,
    (cursor) => data('sessions', defaultSessionQuery(revision, cursor, pageSize)),
    (page) => {
      for (const item of page.items) {
        collect(isRecord(item) ? item.row : undefined);
      }
    },
  );
  for (const campaignKey of campaignKeys) {
    await walkPages(
      counters.campaignChildren,
      (cursor) => data('campaign-children', { campaignKey, query: defaultSessionQuery(revision, cursor, pageSize) }),
      (page) => {
        collect(isRecord(page) && 'root' in page ? page.root : undefined);
        for (const item of page.items) {
          collect(item);
        }
      },
    );
  }
  for (const rowId of rowIds) {
    await counters.sessionDetailAnchor.read(data('session-detail-anchor', { revision, rowId }));
    await counters.sessionLookup.read(data('session-lookup', { revision, rowId }));
  }
  const scope = {
    filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
    range: { from: null, to: null },
    revision,
  };
  await counters.overview.read(
    data('overview', { includeAdvanced: true, query: scope, timeline: { dimension: 'model', granularity: 'week' } }),
  );
  await counters.breakdown.read(data('breakdown', { includeObservatory: true, query: scope }));
  return { current: 'present', ...results() };
};

export const compareStoredGuards = async (
  dbPath: string,
  { servedPageSize = SERVED_PAGE_SIZE }: StoredGuardOptions = {},
): Promise<StoredGuardComparison> => ({
  servedRevision: await compareServedRevision(dbPath, servedPageSize),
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
