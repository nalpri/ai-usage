import type { WebQueryHydrationState } from '../../../query/client';
import type { WebQueryRuntime } from '../../../query/composition';
import { prefetchWorkJournal } from '../../../query/options/work-journal';
import { createWorkJournalClient, WORK_JOURNAL_UNAVAILABLE } from '../../../rpc/work-journal-client';
import { createAwaitedRouteQueryState, type RouteQueryLoadOptions } from '../../shell/query-load';

export interface WorkJournalPageData {
  /**
   * The document load's Journal read failed (`null` when it answered, and on a client-side entry, which
   * reads in the browser). A failed read is never dehydrated: the browser asks again on mount.
   */
  readonly failure: string | null;
  readonly queryState: WebQueryHydrationState;
}

export const deferredWorkJournalPageData = (): WorkJournalPageData => ({
  failure: null,
  queryState: { dehydratedState: { mutations: [], queries: [] } },
});

const isAbortError = (cause: unknown): boolean => cause instanceof Error && cause.name === 'AbortError';

export const prefetchWorkJournalRoute = async (runtime: WebQueryRuntime): Promise<void> => {
  await prefetchWorkJournal(runtime, createWorkJournalClient(runtime.rpc.work));
};

/** The document load: a failed read is page data, so the page renders it with its Retry. Aborts propagate. */
export const loadWorkJournalPageData = async (options: RouteQueryLoadOptions): Promise<WorkJournalPageData> => {
  let failure: string | null = null;
  const queryState = await createAwaitedRouteQueryState(options, async (runtime) => {
    try {
      await prefetchWorkJournalRoute(runtime);
    } catch (cause) {
      if (isAbortError(cause)) {
        throw cause;
      }
      failure = cause instanceof Error && cause.message !== '' ? cause.message : WORK_JOURNAL_UNAVAILABLE;
    }
  });
  return { failure, queryState };
};
