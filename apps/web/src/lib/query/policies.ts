import { SKILL_OBSERVATION_PRODUCER_REVALIDATION_MS } from '@ai-usage/report-core/skill-observation-evidence';

export const MILLISECONDS_PER_SECOND = 1000;
export const SECONDS_PER_MINUTE = 60;

export const SHORT_CONTROL_STALE_TIME_MS = 5 * MILLISECONDS_PER_SECOND;
export const FINITE_SWR_STALE_TIME_MS = 30 * MILLISECONDS_PER_SECOND;
/**
 * The producer proof has a five-minute end-to-end lifetime. Server reads reserve its last minute
 * for this cache, so an answer accepted near the read cutoff is revalidated before the underlying
 * proof expires instead of receiving a second full freshness window.
 */
export const COLLECTION_SWR_STALE_TIME_MS = SKILL_OBSERVATION_PRODUCER_REVALIDATION_MS;
/**
 * Collection-written facts that carry no time-bounded proof: revalidated on the collection
 * cadence class (one minute), never because a surface mounted while its answer was still fresh.
 */
export const COLLECTION_FACTS_STALE_TIME_MS = 60 * MILLISECONDS_PER_SECOND;
/**
 * A read the server answers from local files on every request, with nothing stored behind it (the
 * Work Journal, ADR 0120): what it shows ages by the second, so an open tab re-reads on this
 * interval while it is visible.
 */
export const LIVE_LOCAL_READ_INTERVAL_MS = 10 * MILLISECONDS_PER_SECOND;
export const SHORT_CONTROL_GC_TIME_MS = 2 * SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND;
export const DEFAULT_BOUNDED_GC_TIME_MS = 10 * SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND;

export type WebQueryPolicyName =
  | 'bounded-control-plane'
  | 'collection-facts-swr'
  | 'collection-swr'
  | 'current-alias-swr'
  | 'finite-swr'
  | 'immutable-revision'
  | 'live-local-read';

export interface WebQueryPolicy {
  readonly gcTime: number;
  readonly refetchInterval?: number;
  readonly refetchOnMount: boolean | 'always';
  readonly refetchOnReconnect: boolean;
  readonly refetchOnWindowFocus: boolean;
  readonly retry: false;
  readonly staleTime: number;
}

/**
 * Local-only: the server and engine are on loopback, so neither a read nor a write of the web client
 * waits for the browser to report a network (`networkMode: 'always'` in both halves). No read is
 * ever paused; no policy, options builder or mutation sets a network mode of its own.
 */
export const webQueryClientDefaultOptions = Object.freeze({
  mutations: Object.freeze({
    networkMode: 'always',
    retry: false,
  }),
  queries: Object.freeze({
    gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
    networkMode: 'always',
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  }),
});

const policy = (options: WebQueryPolicy): WebQueryPolicy => Object.freeze(options);

export const webQueryPolicies = {
  boundedControlPlane: policy({
    gcTime: SHORT_CONTROL_GC_TIME_MS,
    refetchOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: SHORT_CONTROL_STALE_TIME_MS,
  }),
  /**
   * For data whose only producer is a background collection cycle. A finished collection is
   * announced through explicit invalidation, while the completeness proof inside the response also
   * expires with time. The interval and focus revalidation cover that temporal transition even when
   * no producer event can arrive (disabled, stopped, or suspended collection).
   *
   * Mount is different, and the difference is not cosmetic. Each observer starts a new interval,
   * so leaving and returning just before the cached answer becomes stale could restart the timer
   * beyond the proof's remaining lifetime. Always refetching on mount gives the returned surface a
   * new server-qualified answer instead of extending the previous interval. It also honours an
   * invalidation that arrived while nothing was subscribed.
   */
  collectionSwr: policy({
    gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
    refetchInterval: COLLECTION_SWR_STALE_TIME_MS,
    refetchOnMount: 'always',
    refetchOnReconnect: false,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: COLLECTION_SWR_STALE_TIME_MS,
  }),
  /**
   * For data the collection cycle writes that carries no producer proof with a lifetime, and that
   * no publication invalidates: the Work attention dataset (declared outcomes, pull-request,
   * checkout and Jira facts) and the provider quota rail (the current quota heads). The interval and focus keep an open tab on the collection cadence;
   * a mount refetches only a stale answer, so the server-rendered answer is the page load's one
   * read instead of being read again at hydration. A reader returning after the stale time, or
   * after garbage collection, still gets a new answer.
   */
  collectionFactsSwr: policy({
    gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
    refetchInterval: COLLECTION_FACTS_STALE_TIME_MS,
    refetchOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: COLLECTION_FACTS_STALE_TIME_MS,
  }),
  currentAliasSwr: policy({
    gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
    refetchOnMount: true,
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: FINITE_SWR_STALE_TIME_MS,
  }),
  finiteSwr: policy({
    gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
    refetchOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: FINITE_SWR_STALE_TIME_MS,
  }),
  /**
   * Re-read every ten seconds while the tab is visible (TanStack pauses the interval in a hidden tab)
   * and on focus, so a returning reader sees the present at once. A mount refetches only a stale
   * answer, so the server-rendered answer is not read a second time at hydration.
   */
  liveLocalRead: policy({
    gcTime: SHORT_CONTROL_GC_TIME_MS,
    refetchInterval: LIVE_LOCAL_READ_INTERVAL_MS,
    refetchOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: LIVE_LOCAL_READ_INTERVAL_MS,
  }),
  immutableRevision: policy({
    gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  }),
} as const satisfies Record<string, WebQueryPolicy>;

export type PolicyQueryOptions = WebQueryPolicy;

const policiesByName = {
  'bounded-control-plane': webQueryPolicies.boundedControlPlane,
  'collection-facts-swr': webQueryPolicies.collectionFactsSwr,
  'collection-swr': webQueryPolicies.collectionSwr,
  'current-alias-swr': webQueryPolicies.currentAliasSwr,
  'finite-swr': webQueryPolicies.finiteSwr,
  'immutable-revision': webQueryPolicies.immutableRevision,
  'live-local-read': webQueryPolicies.liveLocalRead,
} as const satisfies Record<WebQueryPolicyName, PolicyQueryOptions>;

export const queryPolicy = (name: WebQueryPolicyName): PolicyQueryOptions => policiesByName[name];
