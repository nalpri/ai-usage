/**
 * The `servedRevision` family of `compare-stored-guards.ts`.
 *
 * The `servedRevision` family reads the current served report revision (whose stored JSON goes through the
 * session, row, anchor, support and focused result parsers) the way the web server does: every page of a
 * default Sessions request, the campaign children of every campaign row met, a session detail anchor and a
 * lookup for every row met, and one default Overview and Breakdown. It prints, per read kind, how many reads
 * succeeded, how many failed by error tag, reason and cause class, and a digest of the successful results.
 */
import {
  queryCurrentServedReportRevision,
  queryCurrentServedReportRevisionBootstrap,
  queryServedReportRevisionSupport,
  queryServedRevisionData,
} from '@ai-usage/usage-store/reader';
import { Cause, Effect, Exit } from 'effect';
import { sha256 } from './compare-stored-guards-shared';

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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

export const compareServedRevision = async (dbPath: string, pageSize: number): Promise<ServedRevisionComparison> => {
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
