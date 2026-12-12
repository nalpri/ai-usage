/**
 * The `quotaExecutorsContext` family of `compare-stored-guards.ts` (plan 148, packet E2): the stored provider
 * quota observations, the executor observations and the served report local contexts, each read through the
 * store's own reads, so every row reaches the guard that re-checks it.
 *
 * - Quota history: one partition per (provider, machine, exact account scope), read in ranges of observation
 *   instants small enough that no read is cut by its bound. A read also returns, for each of the partition's
 *   sources, the latest observation before its range (its anchor): the digest covers every observation in read
 *   order, anchors included, and `skipped` adds each read's own count, so a refused anchor counts in two reads.
 *   `rowsNotReturned` counts the rows no read returned, which are the refused ones when no read failed or was cut.
 * - Quota latest: the latest-heads read, once.
 * - Executors: the latest read per machine, and the retained history per (machine, harness).
 * - Served local contexts: the portable config read of every revision that has a local context, at time 0 so
 *   that no revision reads as expired (its local context is the whole of what this read checks).
 *
 * Read-only: the reads go through `@ai-usage/usage-store/reader` (`query_only`; the executor history read is
 * exported from `@ai-usage/usage-store/writer` but opens a reader too), and the partition listings open the file
 * `readonly` with `query_only` set. The output holds counts and sha256 digests only. It uses only exports that
 * existed before this family's conversion, so it runs unchanged on the base commit.
 */
import { Database } from 'bun:sqlite';
import { isExecutorHarness } from '@ai-usage/report-core/work-executors';
import {
  queryLatestExecutorObservations,
  queryLatestProviderQuotaObservations,
  queryProviderQuotaObservations,
  queryServedReportRevisionPortableConfig,
} from '@ai-usage/usage-store/reader';
import { queryExecutorObservationHistory } from '@ai-usage/usage-store/writer';
import { Cause, Effect, Exit } from 'effect';
import { sha256 } from './compare-stored-guards-shared';

/** The largest bound a quota read accepts (`MAX_PROVIDER_QUOTA_OBSERVATIONS` in the store). */
export const QUOTA_READ_MAXIMUM = 10_000;
/** The largest bound the executor history read accepts (`MAX_EXECUTOR_OBSERVATION_HISTORY` in the store). */
const EXECUTOR_HISTORY_MAXIMUM = 640;

export interface FamilyReadCount {
  /** sha256 of what the successful reads returned, as JSON, one read per line, in read order. */
  readonly digest: string;
  /** Failed reads by `<tag>, <reason>, <cause class>`, never a message (store paths, stored text). */
  readonly readFailures: Readonly<Record<string, number>>;
  readonly reads: number;
  /** Values the successful reads returned (observations or configs). */
  readonly returned: number;
  /** The sum of the reads' own `skipped` counts. */
  readonly skipped: number;
  readonly truncatedReads: number;
}

export interface QuotaHistoryCount extends FamilyReadCount {
  readonly partitions: number;
  readonly rows: number;
  readonly rowsInFailedReads: number;
  /** Rows no read returned (refused rows, when no read failed or was truncated). */
  readonly rowsNotReturned: number;
}

export interface QuotaExecutorsContextCount {
  readonly executorHistory: FamilyReadCount & {
    readonly partitions: number;
    readonly rows: number;
    /** Rows of a harness the history read cannot filter by (outside the store's vocabulary). */
    readonly rowsNotQueryable: number;
  };
  readonly executorLatest: FamilyReadCount & { readonly machines: number };
  readonly quotaHistory: QuotaHistoryCount;
  readonly quotaLatest: FamilyReadCount & { readonly heads: number };
  readonly servedLocalContext: FamilyReadCount & { readonly revisions: number };
}

/** Names a failure by its tag (or error name), reason and cause class only. */
const describeExit = (exit: Exit.Exit<unknown, unknown>): string => {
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

interface ReadResult {
  readonly returned: readonly unknown[];
  readonly skipped: number;
  readonly truncated: boolean;
}

/** Runs reads, keeping their results' digests, skipped and truncated counts and failures. */
class FamilyCounter {
  private readonly failures: Record<string, number> = {};
  private readonly lines: string[] = [];
  private reads = 0;
  private returned = 0;
  private skipped = 0;
  private truncatedReads = 0;

  /** The read's result, or `undefined` when it failed. */
  async read<T>(effect: Effect.Effect<T, unknown>, project: (value: T) => ReadResult): Promise<ReadResult | undefined> {
    this.reads += 1;
    const exit = await Effect.runPromiseExit(effect);
    if (!Exit.isSuccess(exit)) {
      const failure = describeExit(exit);
      this.failures[failure] = (this.failures[failure] ?? 0) + 1;
      return;
    }
    const result = project(exit.value);
    this.lines.push(sha256(JSON.stringify(result.returned)));
    this.returned += result.returned.length;
    this.skipped += result.skipped;
    this.truncatedReads += result.truncated ? 1 : 0;
    return result;
  }

  count(): FamilyReadCount {
    return {
      digest: sha256(this.lines.join('\n')),
      readFailures: Object.fromEntries(
        Object.entries(this.failures).sort(([left], [right]) => left.localeCompare(right)),
      ),
      reads: this.reads,
      returned: this.returned,
      skipped: this.skipped,
      truncatedReads: this.truncatedReads,
    };
  }
}

/** The rows `sql` lists from `table`, none when the store has no such table. */
const listRows = <Row>(dbPath: string, table: string, sql: string, ...params: (string | number | null)[]): Row[] => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const exists = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    return exists === null ? [] : (db.query(sql).all(...params) as Row[]);
  } finally {
    db.close();
  }
};

interface QuotaPartition {
  readonly accountScope: string | null;
  readonly machineId: string;
  readonly providerKey: string;
  readonly rows: number;
  readonly sources: number;
}

interface InstantCount {
  readonly at: string;
  readonly rows: number;
}

/** Consecutive instant ranges of at most `budget` rows each (one instant over the budget stays alone). */
export const instantRanges = (
  instants: readonly InstantCount[],
  budget: number,
): { readonly from: string; readonly rows: number; readonly to: string }[] => {
  const ranges: { from: string; rows: number; to: string }[] = [];
  for (const { at, rows } of instants) {
    const current = ranges.at(-1);
    if (current !== undefined && current.rows + rows <= budget) {
      current.rows += rows;
      current.to = at;
    } else {
      ranges.push({ from: at, rows, to: at });
    }
  }
  return ranges;
};

interface QuotaRead {
  readonly observations: readonly { readonly id: number }[];
  readonly skipped: number;
  readonly truncated: boolean;
}

const countQuotaHistory = async (dbPath: string, maximum: number): Promise<QuotaHistoryCount> => {
  const partitions = listRows<QuotaPartition>(
    dbPath,
    'provider_quota_observations',
    `SELECT provider_key AS providerKey, machine_id AS machineId, account_scope AS accountScope, COUNT(*) AS rows,
            COUNT(DISTINCT source_key) AS sources
       FROM provider_quota_observations
      GROUP BY provider_key, machine_id, account_scope
      ORDER BY provider_key, machine_id, account_scope`,
  );
  const counter = new FamilyCounter();
  const returnedIds = new Set<number>();
  let rowsInFailedReads = 0;
  for (const partition of partitions) {
    const instants = listRows<InstantCount>(
      dbPath,
      'provider_quota_observations',
      `SELECT first_observed_at AS at, COUNT(*) AS rows FROM provider_quota_observations
        WHERE provider_key = ? AND machine_id = ? AND account_scope IS ?
        GROUP BY first_observed_at ORDER BY first_observed_at`,
      partition.providerKey,
      partition.machineId,
      partition.accountScope,
    );
    // Each read may add one anchor per source of the partition before its range.
    for (const range of instantRanges(instants, Math.max(1, maximum - partition.sources))) {
      const read = await counter.read(
        queryProviderQuotaObservations({
          accountScope: partition.accountScope,
          dbPath,
          from: range.from,
          machineId: partition.machineId,
          maximumObservations: maximum,
          providerKey: partition.providerKey,
          to: range.to,
        }),
        (value: QuotaRead) => ({ returned: value.observations, skipped: value.skipped, truncated: value.truncated }),
      );
      if (read === undefined) {
        rowsInFailedReads += range.rows;
        continue;
      }
      for (const observation of read.returned as QuotaRead['observations']) {
        returnedIds.add(observation.id);
      }
    }
  }
  const rows = partitions.reduce((total, partition) => total + partition.rows, 0);
  return {
    ...counter.count(),
    partitions: partitions.length,
    rows,
    rowsInFailedReads,
    rowsNotReturned: rows - returnedIds.size - rowsInFailedReads,
  };
};

const countQuotaLatest = async (dbPath: string, maximum: number) => {
  const heads = listRows<{ readonly heads: number }>(
    dbPath,
    'provider_quota_latest_heads',
    'SELECT COUNT(*) AS heads FROM provider_quota_latest_heads',
  );
  const counter = new FamilyCounter();
  await counter.read(
    queryLatestProviderQuotaObservations({ dbPath, maximumObservations: maximum }),
    (value: QuotaRead) => ({ returned: value.observations, skipped: value.skipped, truncated: value.truncated }),
  );
  return { ...counter.count(), heads: heads[0]?.heads ?? 0 };
};

interface ExecutorRead {
  readonly observations: readonly unknown[];
  readonly skipped: number;
  readonly truncated: boolean;
}

const executorResult = (value: ExecutorRead): ReadResult => ({
  returned: value.observations,
  skipped: value.skipped,
  truncated: value.truncated,
});

const countExecutors = async (dbPath: string) => {
  const partitions = listRows<{ readonly harness: string; readonly machineId: string; readonly rows: number }>(
    dbPath,
    'executor_observations',
    `SELECT machine_id AS machineId, harness, COUNT(*) AS rows FROM executor_observations
      GROUP BY machine_id, harness ORDER BY machine_id, harness`,
  );
  const machines = [...new Set(partitions.map((partition) => partition.machineId))];
  const latest = new FamilyCounter();
  for (const machineId of machines) {
    await latest.read(queryLatestExecutorObservations({ dbPath, machineId }), executorResult);
  }
  const history = new FamilyCounter();
  let rowsNotQueryable = 0;
  for (const partition of partitions) {
    // The history read filters by a known harness only; another harness's rows are counted, not read.
    if (!isExecutorHarness(partition.harness)) {
      rowsNotQueryable += partition.rows;
      continue;
    }
    await history.read(
      queryExecutorObservationHistory({
        dbPath,
        harness: partition.harness,
        limit: EXECUTOR_HISTORY_MAXIMUM,
        machineId: partition.machineId,
      }),
      executorResult,
    );
  }
  return {
    executorHistory: {
      ...history.count(),
      partitions: partitions.length,
      rows: partitions.reduce((total, partition) => total + partition.rows, 0),
      rowsNotQueryable,
    },
    executorLatest: { ...latest.count(), machines: machines.length },
  };
};

const countServedLocalContexts = async (dbPath: string) => {
  const revisions = listRows<{ readonly revision: string }>(
    dbPath,
    'served_report_local_context',
    'SELECT revision FROM served_report_local_context ORDER BY revision',
  );
  const counter = new FamilyCounter();
  for (const { revision } of revisions) {
    await counter.read(queryServedReportRevisionPortableConfig({ dbPath, now: 0, revision }), (value) => ({
      returned: [value],
      skipped: 0,
      truncated: false,
    }));
  }
  return { ...counter.count(), revisions: revisions.length };
};

export const countQuotaExecutorsContext = async (
  dbPath: string,
  { quotaReadMaximum = QUOTA_READ_MAXIMUM }: { readonly quotaReadMaximum?: number } = {},
): Promise<QuotaExecutorsContextCount> => ({
  ...(await countExecutors(dbPath)),
  quotaHistory: await countQuotaHistory(dbPath, quotaReadMaximum),
  quotaLatest: await countQuotaLatest(dbPath, quotaReadMaximum),
  servedLocalContext: await countServedLocalContexts(dbPath),
});
