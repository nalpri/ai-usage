import type { CanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import {
  WORK_THREAD_TABS,
  WORK_THREAD_VIEW_BOUNDS,
  type WorkThreadRow,
  type WorkThreadSourceStatus,
} from '@ai-usage/report-core/work-thread-view';
import type { WorkThreadsClient } from '../../../rpc/work-threads-client';

/** Per tab, pages of WORK_THREAD_VIEW_BOUNDS.maxPageSize: the timeline reads a bounded history, not all of it. */
export const TIMELINE_MAX_PAGES = 10;

export interface WorkTimelineDataset {
  /** Every page of both tabs was read (no page cap hit). */
  readonly complete: boolean;
  readonly counts: { readonly done: number; readonly open: number };
  /** The first page's. */
  readonly generatedAt: CanonicalInstant;
  readonly loaded: { readonly done: number; readonly open: number };
  readonly projects: readonly string[];
  /**
   * Followed tasks then ended follow-ups, deduplicated by threadId. Each row carries its reading, read
   * with the sources of the page it was kept from, never with the merged `sources`: one page that
   * could not read a source says nothing about the tasks of the other pages.
   */
  readonly rows: readonly WorkThreadRow[];
  /**
   * History entries the pages could not read, added up: each page counts those of its own rows and
   * their combined members. A page states one total, not one per row, so a task that two pages both
   * return (the list moved between page reads) is kept once in `rows` but counted once per page here:
   * the sum can then exceed the unread entries of the rows kept.
   */
  readonly skippedEvents: number;
  /**
   * For display. Per source: the first page's status, replaced by a later page's when that one is
   * not 'ok' and the kept one is.
   */
  readonly sources: readonly WorkThreadSourceStatus[];
}
/**
 * Follows `nextCursor` through the existing list read for the `open` then the `done` tab. Any
 * failed page fails the whole read with that page's error (a partial timeline would read as "nothing
 * happened").
 */
export const readWorkTimeline = async (
  client: Pick<WorkThreadsClient, 'list'>,
  filter: { readonly project: string | null; readonly search: string | null },
  options: { readonly signal?: AbortSignal } = {},
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): Promise<WorkTimelineDataset> => {
  const rows = new Map<string, WorkThreadRow>();
  const sources = new Map<WorkThreadSourceStatus['source'], WorkThreadSourceStatus>();
  const loaded = { done: 0, open: 0 };
  let first: Pick<WorkTimelineDataset, 'counts' | 'generatedAt' | 'projects'> | null = null;
  let complete = true;
  let skippedEvents = 0;
  for (const tab of WORK_THREAD_TABS) {
    let cursor: string | null = null;
    for (let page = 0; page < TIMELINE_MAX_PAGES; page++) {
      // An abandoned read stops following cursors instead of finishing twenty requests for nobody.
      options.signal?.throwIfAborted();
      const data = await client.list(
        { cursor, limit: WORK_THREAD_VIEW_BOUNDS.maxPageSize, project: filter.project, search: filter.search, tab },
        options,
      );
      first ??= { counts: data.counts, generatedAt: data.generatedAt, projects: data.projects };
      skippedEvents += data.skippedEvents;
      for (const row of data.rows) {
        if (!rows.has(row.thread.threadId)) {
          rows.set(row.thread.threadId, row);
          loaded[tab] += 1;
        }
      }
      for (const status of data.sources) {
        const kept = sources.get(status.source);
        if (kept === undefined || (kept.state === 'ok' && status.state !== 'ok')) {
          sources.set(status.source, status);
        }
      }
      cursor = data.nextCursor;
      if (cursor === null) {
        break;
      }
    }
    if (cursor !== null) {
      complete = false;
    }
  }
  if (first === null) {
    throw new RangeError('The task timeline read no page.');
  }
  return { ...first, complete, loaded, rows: [...rows.values()], skippedEvents, sources: [...sources.values()] };
};

/**
 * Hour resolution: where the detail reads of the tasks that may have sessions that day stand, one
 * bucket per task. `read` answered with no failure since; `kept` answered once, then a refresh
 * failed, so the spans drawn are the last ones read; `failed` has no spans to draw (its read failed
 * before any answer, or the task is gone since the list was read). A task still being read is in
 * none of them.
 */
export interface TimelineDetailProgress {
  readonly failed: number;
  readonly kept: number;
  readonly read: number;
  /** Not read at all (`TIMELINE_DETAIL_MAX`). */
  readonly skipped: number;
  readonly targets: number;
}

/** `TimelineDetailProgress` of the detail queries (`data` is `undefined` until a first answer). */
export const timelineDetailProgress = (
  results: readonly { readonly data: unknown; readonly error: Error | null }[],
  skipped: number,
): TimelineDetailProgress => {
  let failed = 0;
  let kept = 0;
  let read = 0;
  for (const result of results) {
    if (result.data !== undefined && result.data !== null) {
      if (result.error === null) {
        read += 1;
      } else {
        kept += 1;
      }
    } else if (result.error !== null || result.data === null) {
      failed += 1;
    }
  }
  return { failed, kept, read, skipped, targets: results.length + skipped };
};
