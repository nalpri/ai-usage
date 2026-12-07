#!/usr/bin/env bun
/**
 * Prints, as JSON, what the stored-fact guards of this checkout accept in a usage store (plan 148 phase E):
 * run it on a copy of a store, once on a branch that changes a guard and once on its base with this same
 * file copied in, and compare the two outputs byte for byte. Any difference is a stored row newly accepted
 * or newly rejected.
 *
 * `bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>`
 *
 * Read-only: the report and work fact reads go through the store's own readers (`query_only` connections; the
 * Jira checkpoint read is exported from `@ai-usage/usage-store/writer` but opens a reader too), the census and the
 * work fact partition queries open the file `readonly` with `query_only` set. The output holds counts and sha256
 * digests only: no row content, no row key, no title, no path. It uses only exports that existed before phase E, so
 * the file runs unchanged on the base commit.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { isSerializedMergeRow, migrateLegacySerializedMergeRow } from '@ai-usage/report-core/merge-bundle';
import { MAX_PORTABLE_USAGE_BYTES } from '@ai-usage/report-core/portable-usage';
import { parseUsageSnapshot } from '@ai-usage/report-core/snapshot';
import { JIRA_ISSUE_KEY_PATTERN, WORK_ATTENTION_BOUNDS } from '@ai-usage/report-core/work-attention';
import {
  MAX_CLAUDE_DESKTOP_SESSION_ID_FILTER,
  MAX_CLAUDE_DESKTOP_SESSION_READ,
  MAX_WORK_FACT_QUERY_LIMIT,
  queryClaudeDesktopSessions,
  queryClaudeDesktopTurnDeclarations,
  queryLatestCheckoutStatusObservations,
  queryLatestJiraIssueObservations,
  queryLatestPullRequestObservations,
  queryReportRows,
} from '@ai-usage/usage-store/reader';
import { queryJiraSyncState } from '@ai-usage/usage-store/writer';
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
  readonly workFacts: WorkFactsCount;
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

// ---------------------------------------------------------------------------------------------------------------
// Work facts (plan 148 packet E2): pull requests, checkouts, Jira issues and checkpoints, Claude Desktop sessions
// and their turn declarations, each read through the store's own reader, partitioned so that no read is truncated.

/** Failed reads by `<tag>, <reason>`, sorted by reason. */
type ReadFailures = Readonly<Record<string, number>>;

/** What a run of reads returned, skipped and failed on; `truncatedReads` counts reads that were cut short anyway. */
class WorkFactReads {
  readonly failures: Record<string, number> = {};
  reads = 0;
  readonly returned: unknown[] = [];
  rowsInFailedReads = 0;
  skipped = 0;
  truncatedReads = 0;

  /** Runs one read over `rows` stored rows (or identities) and adds its outcome. */
  async run<A>(
    rows: number,
    read: Effect.Effect<A, unknown>,
    outcome: (success: A) => {
      readonly returned: readonly unknown[];
      readonly skipped: number;
      readonly truncated: boolean;
    },
  ): Promise<void> {
    this.reads += 1;
    const result = await Effect.runPromise(Effect.result(read));
    if (Result.isFailure(result)) {
      const reason = describeFailure(result.failure);
      this.failures[reason] = (this.failures[reason] ?? 0) + 1;
      this.rowsInFailedReads += rows;
      return;
    }
    const { returned, skipped, truncated } = outcome(result.success);
    this.returned.push(...returned);
    this.skipped += skipped;
    this.truncatedReads += truncated ? 1 : 0;
  }

  readFailures(): ReadFailures {
    return Object.fromEntries(Object.entries(this.failures).sort(([left], [right]) => left.localeCompare(right)));
  }
}

/**
 * Per identity, the latest observation and the latest successful one, as `queryLatestPullRequestObservations`,
 * `queryLatestCheckoutStatusObservations` or `queryLatestJiraIssueObservations` returns them (they re-validate those
 * two rows of each identity). One read per machine holding at most one read's worth of identities, otherwise one
 * read per batch of identities named by the reader's own filter.
 */
export interface LatestWorkFactsCount {
  readonly identities: number;
  readonly identitiesInFailedReads: number;
  /** Identities the reader's filters cannot name (a blank machine, or a key its batch filter refuses). */
  readonly identitiesNotQueryable: number;
  readonly items: number;
  /** sha256 of the returned items as JSON, read after read, in the order each read returns them. */
  readonly itemsSha256: string;
  readonly readFailures: ReadFailures;
  readonly reads: number;
  /** Stored rows the reads refused. */
  readonly skipped: number;
  readonly tablePresent: boolean;
  readonly truncatedReads: number;
}

/** Stored rows read once each, through `queryClaudeDesktopSessions` or `queryClaudeDesktopTurnDeclarations`. */
export interface WorkFactRowsCount {
  readonly readFailures: ReadFailures;
  readonly reads: number;
  readonly returned: number;
  /** sha256 of the returned values as JSON, read after read, in the order each read returns them. */
  readonly returnedSha256: string;
  readonly rows: number;
  readonly rowsInFailedReads: number;
  /** Rows the reader's filters cannot name (a blank machine or session id). */
  readonly rowsNotQueryable: number;
  /** Rows no read reached (`rows` less the returned, skipped, failed and unqueryable ones); 0 unless truncated. */
  readonly rowsNotReached: number;
  readonly skipped: number;
  readonly tablePresent: boolean;
  readonly truncatedReads: number;
}

/** The Jira synchronization checkpoints, one `queryJiraSyncState` read per stored machine. */
export interface JiraSyncStatesCount {
  readonly absent: number;
  readonly present: number;
  /** sha256 of the present states as JSON, in machine order. */
  readonly presentSha256: string;
  readonly readFailures: ReadFailures;
  readonly rows: number;
  readonly tablePresent: boolean;
  readonly unreadable: number;
}

export interface WorkFactsCount {
  readonly checkoutStatus: LatestWorkFactsCount;
  readonly claudeDesktopSessions: WorkFactRowsCount;
  readonly claudeDesktopTurnDeclarations: WorkFactRowsCount;
  readonly jiraIssues: LatestWorkFactsCount;
  readonly jiraSyncStates: JiraSyncStatesCount;
  readonly pullRequests: LatestWorkFactsCount;
}

/** Runs one partition query on the copy, opened read-only; `undefined` when the table is absent. */
const workFactCensus = <Row>(dbPath: string, table: string, sql: string): Row[] | undefined => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const present = db
      .query<{ present: number }, [string]>(
        "SELECT COUNT(*) AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table);
    return present?.present === 1 ? db.query<Row, []>(sql).all() : undefined;
  } finally {
    db.close();
  }
};

/** The readers' machine filter check: a non-blank id within the id bound. */
const isQueryableMachine = (machineId: unknown): machineId is string =>
  typeof machineId === 'string' && machineId.trim().length > 0 && machineId.length <= WORK_ATTENTION_BOUNDS.maxId;

const isNonBlankText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const chunked = <T>(items: readonly T[], size: number): T[][] => {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
};

/** Groups partition rows by machine, in their query order. */
const byMachine = <Row extends { readonly machineId: unknown }>(rows: readonly Row[]): Map<unknown, Row[]> => {
  const groups = new Map<unknown, Row[]>();
  for (const row of rows) {
    const group = groups.get(row.machineId);
    if (group === undefined) {
      groups.set(row.machineId, [row]);
    } else {
      group.push(row);
    }
  }
  return groups;
};

interface LatestWorkFactSource<Identity extends { readonly machineId: unknown }> {
  /** Every stored identity as `machineId` plus the reader's identity columns, in a stable order. */
  readonly identitiesSql: string;
  /** Whether the reader's batch filter can name this identity. */
  readonly queryable: (identity: Identity) => boolean;
  readonly read: (
    dbPath: string,
    machineId: string,
    batch: readonly Identity[] | undefined,
  ) => Effect.Effect<
    { readonly items: readonly unknown[]; readonly skipped: number; readonly truncated: boolean },
    unknown
  >;
  readonly table: string;
}

const countLatestWorkFacts = async <Identity extends { readonly machineId: unknown }>(
  dbPath: string,
  source: LatestWorkFactSource<Identity>,
): Promise<LatestWorkFactsCount> => {
  const identities = workFactCensus<Identity>(dbPath, source.table, source.identitiesSql);
  const reads = new WorkFactReads();
  let notQueryable = 0;
  for (const [machineId, members] of byMachine(identities ?? [])) {
    if (!isQueryableMachine(machineId)) {
      notQueryable += members.length;
      continue;
    }
    if (members.length <= MAX_WORK_FACT_QUERY_LIMIT) {
      await reads.run(members.length, source.read(dbPath, machineId, undefined), (success) => ({
        ...success,
        returned: success.items,
      }));
      continue;
    }
    const named = members.filter(source.queryable);
    notQueryable += members.length - named.length;
    for (const batch of chunked(named, MAX_WORK_FACT_QUERY_LIMIT)) {
      await reads.run(batch.length, source.read(dbPath, machineId, batch), (success) => ({
        ...success,
        returned: success.items,
      }));
    }
  }
  return {
    identities: identities?.length ?? 0,
    identitiesInFailedReads: reads.rowsInFailedReads,
    identitiesNotQueryable: notQueryable,
    items: reads.returned.length,
    itemsSha256: sha256(JSON.stringify(reads.returned)),
    readFailures: reads.readFailures(),
    reads: reads.reads,
    skipped: reads.skipped,
    tablePresent: identities !== undefined,
    truncatedReads: reads.truncatedReads,
  };
};

interface PullRequestIdentity {
  readonly host: unknown;
  readonly machineId: unknown;
  readonly number: unknown;
  readonly repository: unknown;
}

const PULL_REQUEST_SOURCE: LatestWorkFactSource<PullRequestIdentity> = {
  identitiesSql: `SELECT machine_id AS machineId, host, repository, number FROM pull_request_observations
    GROUP BY machine_id, host, repository, number ORDER BY machine_id, host, repository, number`,
  queryable: (identity) =>
    typeof identity.host === 'string' &&
    typeof identity.repository === 'string' &&
    typeof identity.number === 'number' &&
    Number.isSafeInteger(identity.number) &&
    identity.number > 0,
  read: (dbPath, machineId, batch) =>
    queryLatestPullRequestObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      machineId,
      ...(batch === undefined
        ? {}
        : {
            links: batch.map((identity) => ({
              host: String(identity.host),
              number: Number(identity.number),
              repository: String(identity.repository),
            })),
          }),
    }),
  table: 'pull_request_observations',
};

interface CheckoutIdentity {
  readonly checkoutPath: unknown;
  readonly machineId: unknown;
}

const CHECKOUT_SOURCE: LatestWorkFactSource<CheckoutIdentity> = {
  identitiesSql: `SELECT machine_id AS machineId, checkout_path AS checkoutPath FROM checkout_status_observations
    GROUP BY machine_id, checkout_path ORDER BY machine_id, checkout_path`,
  queryable: (identity) => typeof identity.checkoutPath === 'string' && identity.checkoutPath.length > 0,
  read: (dbPath, machineId, batch) =>
    queryLatestCheckoutStatusObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      machineId,
      ...(batch === undefined ? {} : { paths: batch.map((identity) => String(identity.checkoutPath)) }),
    }),
  table: 'checkout_status_observations',
};

interface JiraIssueIdentity {
  readonly issueKey: unknown;
  readonly machineId: unknown;
}

const JIRA_ISSUE_SOURCE: LatestWorkFactSource<JiraIssueIdentity> = {
  identitiesSql: `SELECT machine_id AS machineId, issue_key AS issueKey FROM jira_issue_observations
    GROUP BY machine_id, issue_key ORDER BY machine_id, issue_key`,
  queryable: (identity) => typeof identity.issueKey === 'string' && JIRA_ISSUE_KEY_PATTERN.test(identity.issueKey),
  read: (dbPath, machineId, batch) =>
    queryLatestJiraIssueObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      machineId,
      ...(batch === undefined ? {} : { keys: batch.map((identity) => String(identity.issueKey)) }),
    }),
  table: 'jira_issue_observations',
};

interface SessionPartition {
  readonly desktopSessionId: unknown;
  readonly machineId: unknown;
  readonly rows: number;
}

const rowsCount = (
  reads: WorkFactReads,
  rows: number,
  notQueryable: number,
  tablePresent: boolean,
): WorkFactRowsCount => ({
  readFailures: reads.readFailures(),
  reads: reads.reads,
  returned: reads.returned.length,
  returnedSha256: sha256(JSON.stringify(reads.returned)),
  rows,
  rowsInFailedReads: reads.rowsInFailedReads,
  rowsNotQueryable: notQueryable,
  rowsNotReached: rows - reads.returned.length - reads.skipped - reads.rowsInFailedReads - notQueryable,
  skipped: reads.skipped,
  tablePresent,
  truncatedReads: reads.truncatedReads,
});

const sessionPartitions = (dbPath: string, table: string): SessionPartition[] | undefined =>
  workFactCensus<SessionPartition>(
    dbPath,
    table,
    `SELECT machine_id AS machineId, desktop_session_id AS desktopSessionId, COUNT(*) AS rows FROM ${table}
      GROUP BY machine_id, desktop_session_id ORDER BY machine_id, desktop_session_id`,
  );

/**
 * One read per machine holding at most one read's worth of sessions (most recently active first), otherwise one
 * read per batch of session ids. A machine holds each session once (`idx_claude_desktop_sessions_identity`).
 */
const countClaudeDesktopSessions = async (dbPath: string): Promise<WorkFactRowsCount> => {
  const partitions = sessionPartitions(dbPath, 'claude_desktop_sessions');
  const reads = new WorkFactReads();
  let notQueryable = 0;
  for (const [machineId, sessions] of byMachine(partitions ?? [])) {
    const rows = sessions.reduce((total, session) => total + session.rows, 0);
    if (!isQueryableMachine(machineId)) {
      notQueryable += rows;
      continue;
    }
    const named = sessions.filter((session) => isNonBlankText(session.desktopSessionId));
    const batches: (readonly SessionPartition[] | undefined)[] =
      rows <= MAX_CLAUDE_DESKTOP_SESSION_READ ? [undefined] : chunked(named, MAX_CLAUDE_DESKTOP_SESSION_ID_FILTER);
    if (batches[0] !== undefined) {
      notQueryable += sessions
        .filter((session) => !isNonBlankText(session.desktopSessionId))
        .reduce((total, session) => total + session.rows, 0);
    }
    for (const batch of batches) {
      await reads.run(
        batch === undefined ? rows : batch.reduce((total, session) => total + session.rows, 0),
        queryClaudeDesktopSessions({
          dbPath,
          limit: MAX_CLAUDE_DESKTOP_SESSION_READ,
          machineId,
          ...(batch === undefined
            ? {}
            : { desktopSessionIds: batch.map((session) => String(session.desktopSessionId)) }),
        }),
        (success) => ({ returned: success.observations, skipped: success.skipped, truncated: success.truncated }),
      );
    }
  }
  const rows = (partitions ?? []).reduce((total, session) => total + session.rows, 0);
  return rowsCount(reads, rows, notQueryable, partitions !== undefined);
};

/**
 * One read per batch of a machine's session ids. The reader returns at most `maxDeclarationsPerSession` rows per
 * session it names (the bound the import keeps), so a batch whose sessions hold more counts as truncated.
 */
const countClaudeDesktopTurnDeclarations = async (dbPath: string): Promise<WorkFactRowsCount> => {
  const partitions = sessionPartitions(dbPath, 'claude_desktop_turn_declarations');
  const reads = new WorkFactReads();
  let notQueryable = 0;
  for (const [machineId, sessions] of byMachine(partitions ?? [])) {
    const named = sessions.filter((session) => isNonBlankText(session.desktopSessionId));
    if (!isQueryableMachine(machineId)) {
      notQueryable += sessions.reduce((total, session) => total + session.rows, 0);
      continue;
    }
    notQueryable += sessions
      .filter((session) => !isNonBlankText(session.desktopSessionId))
      .reduce((total, session) => total + session.rows, 0);
    for (const batch of chunked(named, MAX_CLAUDE_DESKTOP_SESSION_ID_FILTER)) {
      const rows = batch.reduce((total, session) => total + session.rows, 0);
      await reads.run(
        rows,
        queryClaudeDesktopTurnDeclarations({
          dbPath,
          desktopSessionIds: batch.map((session) => String(session.desktopSessionId)),
          machineId,
        }),
        (success) => ({
          returned: success.declarations,
          skipped: success.skipped,
          truncated: rows > batch.length * WORK_ATTENTION_BOUNDS.maxDeclarationsPerSession,
        }),
      );
    }
  }
  const rows = (partitions ?? []).reduce((total, session) => total + session.rows, 0);
  return rowsCount(reads, rows, notQueryable, partitions !== undefined);
};

const countJiraSyncStates = async (dbPath: string): Promise<JiraSyncStatesCount> => {
  const machines = workFactCensus<{ readonly machineId: string }>(
    dbPath,
    'jira_sync_state',
    'SELECT machine_id AS machineId FROM jira_sync_state ORDER BY machine_id',
  );
  const counts = { absent: 0, present: 0, unreadable: 0 };
  const states: unknown[] = [];
  const failures: Record<string, number> = {};
  for (const { machineId } of machines ?? []) {
    const result = await Effect.runPromise(Effect.result(queryJiraSyncState({ dbPath, machineId })));
    if (Result.isFailure(result)) {
      const reason = describeFailure(result.failure);
      failures[reason] = (failures[reason] ?? 0) + 1;
      continue;
    }
    counts[result.success.kind] += 1;
    if (result.success.kind === 'present') {
      states.push(result.success.state);
    }
  }
  return {
    ...counts,
    presentSha256: sha256(JSON.stringify(states)),
    readFailures: Object.fromEntries(Object.entries(failures).sort(([left], [right]) => left.localeCompare(right))),
    rows: machines?.length ?? 0,
    tablePresent: machines !== undefined,
  };
};

const countWorkFacts = async (dbPath: string): Promise<WorkFactsCount> => ({
  checkoutStatus: await countLatestWorkFacts(dbPath, CHECKOUT_SOURCE),
  claudeDesktopSessions: await countClaudeDesktopSessions(dbPath),
  claudeDesktopTurnDeclarations: await countClaudeDesktopTurnDeclarations(dbPath),
  jiraIssues: await countLatestWorkFacts(dbPath, JIRA_ISSUE_SOURCE),
  jiraSyncStates: await countJiraSyncStates(dbPath),
  pullRequests: await countLatestWorkFacts(dbPath, PULL_REQUEST_SOURCE),
});

export const compareStoredGuards = async (dbPath: string): Promise<StoredGuardComparison> => ({
  usageRows: {
    census: censusUsageRows(dbPath),
    reportRows: await countReportRows(dbPath),
    reportRowsEveryStatus: await countReportRows(dbPath, ['active', 'superseded', 'deleted']),
  },
  workFacts: await countWorkFacts(dbPath),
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
