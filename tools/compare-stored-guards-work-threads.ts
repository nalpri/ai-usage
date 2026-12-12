import { Database } from 'bun:sqlite';
import { isWorkThreadId, WORK_THREAD_BOUNDS } from '@ai-usage/report-core/work-thread';
import { WORK_THREAD_VIEW_BOUNDS, type WorkThreadTab } from '@ai-usage/report-core/work-thread-view';
import {
  type QueryWorkThreadsPageResult,
  queryWorkThreadById,
  queryWorkThreadEvents,
  queryWorkThreadLinks,
  queryWorkThreadsPage,
} from '@ai-usage/usage-store/reader';
import { Effect, Result } from 'effect';
import { describeFailure, sha256 } from './compare-stored-guards-shared';

// ---------------------------------------------------------------------------------------------------------------
// Work threads (plan 148 packet E2): the stored threads (with their wait), links and events, each read back through
// the store's own reads, one thread at a time so that no read is cut short, plus every page of both Work tabs.
//
// Recorded command results (`work_thread_commands.result_json`) are not reached: the only read of them is the replay
// inside `applyWorkThreadCommand`, a writer that opens the store read-write, and this tool only reads.

/** Failed reads by `<tag>, <reason>`, sorted by reason. */
type ReadFailures = Readonly<Record<string, number>>;

/** Every stored thread read by its id through `queryWorkThreadById` (a thread that fails its guard fails the read). */
export interface WorkThreadRowsCount {
  readonly readFailures: ReadFailures;
  readonly returned: number;
  /** sha256 of the returned threads as JSON, in thread id order. */
  readonly returnedSha256: string;
  readonly rows: number;
}

/** Every page of one Work tab through `queryWorkThreadsPage`, following its cursor; a failed page ends the tab. */
export interface WorkThreadTabCount {
  readonly pages: number;
  readonly readFailures: ReadFailures;
  readonly rows: number;
  /** sha256 of the page rows (thread and list activity) as JSON, page after page. */
  readonly rowsSha256: string;
}

/**
 * Stored links or events read per thread through `queryWorkThreadLinks` or `queryWorkThreadEvents`. A link that fails
 * its guard fails its thread's read; an event that fails is counted in `skipped`.
 */
export interface WorkThreadChildrenCount {
  readonly readFailures: ReadFailures;
  readonly reads: number;
  readonly returned: number;
  /** sha256 of the returned values as JSON, read after read, in thread id order. */
  readonly returnedSha256: string;
  readonly rows: number;
  readonly rowsInFailedReads: number;
  /** Rows of threads the read's scope check refuses (a thread id that is not a uuid). */
  readonly rowsNotQueryable: number;
  /**
   * Rows no read reached (`rows` less the returned, skipped, failed and unqueryable ones): 0 unless a read was
   * truncated or a row names no stored thread.
   */
  readonly rowsNotReached: number;
  readonly skipped: number;
  /** Reads whose thread holds more rows than the read's per-thread history bound. */
  readonly truncatedReads: number;
}

export interface WorkThreadsCount {
  readonly events: WorkThreadChildrenCount;
  readonly links: WorkThreadChildrenCount;
  readonly tablesPresent: boolean;
  readonly tabs: Readonly<Record<WorkThreadTab, WorkThreadTabCount>>;
  readonly threads: WorkThreadRowsCount;
}

interface ThreadCensus {
  /** Detached links of the thread (the read keeps at most the bound of them). */
  readonly detachedLinks: number;
  readonly events: number;
  readonly links: number;
  readonly threadId: string;
}

interface WorkThreadCensus {
  readonly eventRows: number;
  readonly linkRows: number;
  readonly threads: readonly ThreadCensus[];
}

/** Stored thread ids and per-thread row counts, from the copy opened read-only; `undefined` without the tables. */
const workThreadCensus = (dbPath: string): WorkThreadCensus | undefined => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const present = db
      .query<{ present: number }, []>(
        `SELECT COUNT(*) AS present FROM sqlite_master WHERE type = 'table'
           AND name IN ('work_threads', 'work_thread_links', 'work_thread_events')`,
      )
      .get();
    if (present?.present !== 3) {
      return;
    }
    const threads = db
      .query<ThreadCensus, []>(
        `SELECT t.thread_id AS threadId,
                (SELECT COUNT(*) FROM work_thread_links l WHERE l.thread_id = t.thread_id) AS links,
                (SELECT COUNT(*) FROM work_thread_links l
                   WHERE l.thread_id = t.thread_id AND l.detached_at IS NOT NULL) AS detachedLinks,
                (SELECT COUNT(*) FROM work_thread_events e WHERE e.thread_id = t.thread_id) AS events
           FROM work_threads t ORDER BY t.thread_id`,
      )
      .all();
    const total = (table: string): number =>
      db.query<{ rows: number }, []>(`SELECT COUNT(*) AS rows FROM ${table}`).get()?.rows ?? 0;
    return { eventRows: total('work_thread_events'), linkRows: total('work_thread_links'), threads };
  } finally {
    db.close();
  }
};

const sortedFailures = (failures: Readonly<Record<string, number>>): ReadFailures =>
  Object.fromEntries(Object.entries(failures).sort(([left], [right]) => left.localeCompare(right)));

const runRead = async <A>(
  read: Effect.Effect<A, unknown>,
  failures: Record<string, number>,
): Promise<A | undefined> => {
  const result = await Effect.runPromise(Effect.result(read));
  if (Result.isSuccess(result)) {
    return result.success;
  }
  const reason = describeFailure(result.failure);
  failures[reason] = (failures[reason] ?? 0) + 1;
};

const countThreads = async (dbPath: string, census: WorkThreadCensus): Promise<WorkThreadRowsCount> => {
  const failures: Record<string, number> = {};
  const returned: unknown[] = [];
  for (const { threadId } of census.threads) {
    const thread = await runRead(queryWorkThreadById({ dbPath, threadId }), failures);
    if (thread !== undefined) {
      returned.push(thread);
    }
  }
  return {
    readFailures: sortedFailures(failures),
    returned: returned.length,
    returnedSha256: sha256(JSON.stringify(returned)),
    rows: census.threads.length,
  };
};

const countTab = async (dbPath: string, tab: WorkThreadTab): Promise<WorkThreadTabCount> => {
  const failures: Record<string, number> = {};
  const rows: unknown[] = [];
  let pages = 0;
  let cursor: string | null = null;
  do {
    pages += 1;
    const page: QueryWorkThreadsPageResult | undefined = await runRead(
      queryWorkThreadsPage({
        dbPath,
        query: { cursor, limit: WORK_THREAD_VIEW_BOUNDS.maxPageSize, project: null, search: null, tab },
      }),
      failures,
    );
    if (page === undefined) {
      break;
    }
    rows.push(...page.rows);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return { pages, readFailures: sortedFailures(failures), rows: rows.length, rowsSha256: sha256(JSON.stringify(rows)) };
};

interface ChildRead {
  readonly returned: readonly unknown[];
  readonly skipped: number;
}

const countChildren = async (
  census: WorkThreadCensus,
  totalRows: number,
  rowsOf: (thread: ThreadCensus) => number,
  truncated: (thread: ThreadCensus) => boolean,
  read: (threadId: string) => Effect.Effect<ChildRead, unknown>,
): Promise<WorkThreadChildrenCount> => {
  const failures: Record<string, number> = {};
  const returned: unknown[] = [];
  let reads = 0;
  let skipped = 0;
  let rowsInFailedReads = 0;
  let rowsNotQueryable = 0;
  let truncatedReads = 0;
  for (const thread of census.threads) {
    if (!isWorkThreadId(thread.threadId)) {
      rowsNotQueryable += rowsOf(thread);
      continue;
    }
    reads += 1;
    truncatedReads += truncated(thread) ? 1 : 0;
    const success = await runRead(read(thread.threadId), failures);
    if (success === undefined) {
      rowsInFailedReads += rowsOf(thread);
      continue;
    }
    returned.push(...success.returned);
    skipped += success.skipped;
  }
  return {
    readFailures: sortedFailures(failures),
    reads,
    returned: returned.length,
    returnedSha256: sha256(JSON.stringify(returned)),
    rows: totalRows,
    rowsInFailedReads,
    rowsNotQueryable,
    rowsNotReached: totalRows - returned.length - skipped - rowsInFailedReads - rowsNotQueryable,
    skipped,
    truncatedReads,
  };
};

const emptyChildren: WorkThreadChildrenCount = {
  readFailures: {},
  reads: 0,
  returned: 0,
  returnedSha256: sha256('[]'),
  rows: 0,
  rowsInFailedReads: 0,
  rowsNotQueryable: 0,
  rowsNotReached: 0,
  skipped: 0,
  truncatedReads: 0,
};

export const countWorkThreads = async (dbPath: string): Promise<WorkThreadsCount> => {
  const census = workThreadCensus(dbPath);
  if (census === undefined) {
    const emptyTab: WorkThreadTabCount = { pages: 0, readFailures: {}, rows: 0, rowsSha256: sha256('[]') };
    return {
      events: emptyChildren,
      links: emptyChildren,
      tablesPresent: false,
      tabs: { done: emptyTab, open: emptyTab },
      threads: { readFailures: {}, returned: 0, returnedSha256: sha256('[]'), rows: 0 },
    };
  }
  const historyBound = WORK_THREAD_BOUNDS.maxEventsPerThread;
  const tabs = { done: await countTab(dbPath, 'done'), open: await countTab(dbPath, 'open') };
  return {
    events: await countChildren(
      census,
      census.eventRows,
      (thread) => thread.events,
      (thread) => thread.events > historyBound,
      (threadId) =>
        Effect.map(queryWorkThreadEvents({ dbPath, threadId }), (read) => ({
          returned: read.events,
          skipped: read.skipped,
        })),
    ),
    links: await countChildren(
      census,
      census.linkRows,
      (thread) => thread.links,
      (thread) => thread.detachedLinks > historyBound,
      (threadId) =>
        Effect.map(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }), (links) => ({
          returned: links,
          skipped: 0,
        })),
    ),
    tablesPresent: true,
    tabs,
    threads: await countThreads(dbPath, census),
  };
};
