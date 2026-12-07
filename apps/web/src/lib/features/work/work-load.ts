import type { RuntimeMode } from '../../foundation/runtime-mode';
import type { WebQueryHydrationState } from '../../query/client';
import type { WebQueryRuntime } from '../../query/composition';
import { type WorkContextSearchRead, workAttentionRequestFromSearch } from '../../query/options/work-attention';
import {
  LIVE_WORK_SOURCES,
  prefetchWorkQueries,
  type WorkLoadFailure,
  type WorkPrefetchFailures,
  type WorkPrefetchSources,
  type WorkSessionsLoadFailure,
} from '../../query/work-prefetch';
import { createAwaitedRouteQueryState, type RouteQueryLoadOptions } from '../shell/query-load';
import { createSyntheticWorkAttentionClient } from './attention/work-attention-synthetic';
import { createSyntheticWorkClient, WORK_DEMO_REVISION } from './work-synthetic';

/**
 * The request a declared-outcomes read is for, as the page and the server compare it: a browser failure
 * and a server failure are both shown only while the request they name is the one observed.
 */
export const workAttentionRequestKey = (read: WorkContextSearchRead): string | null =>
  read.ok ? JSON.stringify(read.input) : null;

export interface WorkPageData {
  /**
   * The declared-outcome dataset could not be prefetched for `request` (`workAttentionRequestKey`); the
   * page renders the typed reason and a retry while that request is observed and the browser has not read it.
   */
  readonly attentionFailure: (WorkLoadFailure & { readonly request: string | null }) | null;
  readonly mode: RuntimeMode;
  readonly queryState: WebQueryHydrationState;
  /**
   * The served session roots could not be prefetched for `request` (`workSessionsRequestKey`); the bottom
   * list renders the typed reason and a retry while that request is observed and the browser has not read it.
   */
  readonly sessionsFailure: WorkSessionsLoadFailure | null;
}

export const deferredWorkPageData = (mode: RuntimeMode): WorkPageData => ({
  attentionFailure: null,
  sessionsFailure: null,
  mode,
  queryState: { dehydratedState: { mutations: [], queries: [] } },
});

/**
 * Demo reads nothing real. The e2e runtime keeps the synthetic session roots but reads the
 * attention dataset through the served read model, which is what its browser suites exercise.
 */
export const workPrefetchSourcesFor = (mode: RuntimeMode): WorkPrefetchSources => {
  if (mode === 'live') {
    return LIVE_WORK_SOURCES;
  }
  const sessions = { client: createSyntheticWorkClient(), revision: WORK_DEMO_REVISION };
  return { attention: mode === 'demo' ? createSyntheticWorkAttentionClient() : null, sessions };
};

export const loadWorkPageData = async (options: RouteQueryLoadOptions, mode: RuntimeMode): Promise<WorkPageData> => {
  let failures: WorkPrefetchFailures = { attention: null, sessions: null };
  const queryState = await createAwaitedRouteQueryState(options, async (runtime) => {
    failures = await prefetchWorkRoute(runtime, options.url, mode);
  });
  const request = workAttentionRequestKey(workAttentionRequestFromSearch(options.url.searchParams));
  return {
    attentionFailure: failures.attention && { ...failures.attention, request },
    sessionsFailure: failures.sessions,
    mode,
    queryState,
  };
};

export const prefetchWorkRoute = (
  runtime: WebQueryRuntime,
  url: URL,
  mode: RuntimeMode,
): Promise<WorkPrefetchFailures> =>
  prefetchWorkQueries(runtime, workPrefetchSourcesFor(mode), workAttentionRequestFromSearch(url.searchParams));
