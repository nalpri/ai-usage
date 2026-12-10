import type { WebContractClient } from '@ai-usage/web-contract';
import type { QueryClient } from '@tanstack/svelte-query';
import { createWebRpcQueryUtils, type WebRpcQueryUtils } from '../rpc/client';
import { createWebQueryClient, hydrateWebQueryClient, type WebQueryHydrationState } from './client';
import { invalidateCurrentReportAliases } from './options/report';
import type { WebQueryPolicyName } from './policies';

export interface WebQueryRuntime {
  readonly orpc: WebRpcQueryUtils;
  readonly queryClient: QueryClient;
  readonly rpc: WebContractClient;
}

export interface WebQueryRuntimeOptions {
  readonly hydrationState?: WebQueryHydrationState;
  /**
   * The typed transport. A server load passes the in-process router client
   * (`createInProcessWebRpcClient`), so SSR acquisition makes no HTTP request (ADR 0076).
   */
  readonly rpc: WebContractClient;
}

/**
 * What a completed publication cycle does to one query family.
 *
 * `invalidate-current-alias` sweeps the two current report aliases. `invalidate-collection-identity`
 * sweeps a family whose only producer is the collection cycle itself, and which therefore has no
 * other freshness path — its policy revalidates on nothing a browser does. `none` means the cycle
 * cannot have changed it: an immutable revision, or data the operator owns.
 */
export type PublicationQueryEffect = 'invalidate-collection-identity' | 'invalidate-current-alias' | 'none';

export interface WebQueryOwnership {
  readonly family:
    | 'delegation-jobs'
    | 'delegation-settings'
    | 'quota-history'
    | 'quota-rail'
    | 'report-activity-range'
    | 'report-current'
    | 'report-exact'
    | 'session'
    | 'session-analysis'
    | 'session-analysis-evidence'
    | 'session-analysis-status'
    | 'skill-observations'
    | 'skills'
    | 'sources'
    | 'sync'
    | 'work-attempts'
    | 'work-attention'
    | 'work-routing'
    | 'work-threads';
  readonly policy: WebQueryPolicyName;
  readonly publication: PublicationQueryEffect;
  readonly rendering: 'browser-only' | 'ssr-awaited';
}

export const webQueryOwnership = [
  {
    family: 'session-analysis',
    policy: 'immutable-revision',
    publication: 'none',
    rendering: 'browser-only',
  },
  {
    family: 'session-analysis-evidence',
    policy: 'finite-swr',
    publication: 'none',
    rendering: 'browser-only',
  },
  {
    family: 'session-analysis-status',
    policy: 'finite-swr',
    publication: 'none',
    rendering: 'browser-only',
  },
  {
    family: 'report-current',
    policy: 'current-alias-swr',
    publication: 'invalidate-current-alias',
    rendering: 'ssr-awaited',
  },
  {
    // The shell's activity range is read from the current served revision, like the report aliases:
    // it shares their policy and the publication sweep (a new revision moves its `generatedAt` anchor).
    // Optional decoration, prefetched by the root layout and absent when the read fails.
    family: 'report-activity-range',
    policy: 'current-alias-swr',
    publication: 'invalidate-current-alias',
    rendering: 'ssr-awaited',
  },
  {
    family: 'report-exact',
    policy: 'immutable-revision',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    family: 'session',
    policy: 'immutable-revision',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    // The rail is a current readout of the collection-written quota heads, polled on the collection
    // cadence; the history drawer is opened on demand. One family each, so each declares its own policy.
    family: 'quota-rail',
    policy: 'collection-facts-swr',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    family: 'quota-history',
    policy: 'finite-swr',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    family: 'skills',
    policy: 'finite-swr',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    // Its own identity, and therefore its own policy: the skills snapshot is a filesystem scan that
    // changes when the operator edits skills, while observations change only when the engine
    // collects. Folding them together would put one cadence on the other's refetch rules.
    //
    // And therefore its own publication behaviour. This is the one family besides the report aliases
    // that a completed cycle invalidates, because the cycle is its only producer. Interval/focus
    // revalidation expires producer completeness safely; publication remains the prompt path for
    // newly written observations in an open tab.
    family: 'skill-observations',
    policy: 'collection-swr',
    publication: 'invalidate-collection-identity',
    rendering: 'ssr-awaited',
  },
  {
    // Declared outcomes, pull-request and checkout facts are written by the engine's collection
    // sources, so the family lives on the collection cadence. Its identity carries the request's
    // limit and machine, and publication invalidation is exact-key only, so the cycle does not sweep
    // it: interval and focus revalidation are its freshness path. It carries no proof with a
    // lifetime, so its own policy refetches on mount only when stale: the SSR read is the page
    // load's one read.
    family: 'work-attention',
    policy: 'collection-facts-swr',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    // Routing declarations are read from the home config and executor observations from the store;
    // the panel reads them in the browser when a root is selected.
    family: 'work-routing',
    policy: 'finite-swr',
    publication: 'none',
    rendering: 'browser-only',
  },
  {
    // Work threads are written by operator commands through the engine and enriched by the
    // collection sources' facts; a command invalidates its list and detail keys, interval and focus
    // revalidation carry the facts. Server-rendered so the task list is the page's first paint.
    family: 'work-threads',
    policy: 'collection-facts-swr',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    // Review attempts are written by the engine when the operator launches one; the list polls
    // every five seconds exactly while an attempt is live (requested, starting, running), and stops.
    family: 'work-attempts',
    policy: 'finite-swr',
    publication: 'none',
    rendering: 'browser-only',
  },
  {
    // The delegation policy is read from the home config and written only through the engine on
    // the operator's save; the save invalidates exactly this identity. The Delegation page awaits it
    // in its server load (`delegation-load.ts`).
    family: 'delegation-settings',
    policy: 'bounded-control-plane',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    // Delegation jobs are written by the engine when an MCP client or the CLI starts one, never by
    // this page: the list polls every five seconds while a job is live and every thirty seconds
    // otherwise, so work started elsewhere appears; a detail polls while its job is live and stops.
    family: 'delegation-jobs',
    policy: 'finite-swr',
    publication: 'none',
    rendering: 'browser-only',
  },
  {
    family: 'sync',
    policy: 'bounded-control-plane',
    publication: 'none',
    rendering: 'ssr-awaited',
  },
  {
    family: 'sources',
    policy: 'bounded-control-plane',
    publication: 'none',
    rendering: 'browser-only',
  },
] as const satisfies readonly WebQueryOwnership[];

/** An isolated request runtime: its own QueryClient over the given RPC client. */
export const createWebQueryRuntime = ({ hydrationState, rpc }: WebQueryRuntimeOptions): WebQueryRuntime => {
  const queryClient = createWebQueryClient();
  if (hydrationState) {
    hydrateWebQueryClient(queryClient, hydrationState);
  }
  return { orpc: createWebRpcQueryUtils(rpc), queryClient, rpc };
};

export const createPublicationQueryInvalidator = (queryClient: QueryClient) => {
  let observedRevision: string | undefined;
  return async (revision: string): Promise<boolean> => {
    if (revision === observedRevision) {
      return false;
    }
    observedRevision = revision;
    await invalidateCurrentReportAliases(queryClient);
    return true;
  };
};
