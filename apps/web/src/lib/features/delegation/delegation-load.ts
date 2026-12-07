import type { WebQueryHydrationState } from '../../query/client';
import type { WebQueryRuntime } from '../../query/composition';
import { type DelegationSettingsQueryClient, delegationSettingsQueryOptions } from '../../query/options/delegation';
import {
  createDelegationClient,
  DELEGATION_SETTINGS_UNAVAILABLE,
  type DelegationErrorTag,
  DelegationSettingsReadError,
} from '../../rpc/delegation-client';
import { createAwaitedRouteQueryState, type RouteQueryLoadOptions } from '../shell/query-load';
import { type DelegationSection, delegationSectionFor } from './delegation-model';

/** The server's settings read failed: the tag and the message the page shows until a browser read answers. */
export interface DelegationSettingsLoadFailure {
  readonly message: string;
  readonly tag: DelegationErrorTag;
}

export interface DelegationPageData {
  readonly queryState: WebQueryHydrationState;
  /** The section the URL names (`?section=`), `routes` by default. */
  readonly section: DelegationSection;
  /**
   * The document load's settings read failed (`null` when it answered, and on a client-side entry, which
   * reads in the browser). A failed read is never dehydrated: the browser asks it again on mount.
   */
  readonly settingsFailure: DelegationSettingsLoadFailure | null;
}

export interface DelegationPageLoadDependencies {
  readonly createClient?: (runtime: WebQueryRuntime) => DelegationSettingsQueryClient;
}

export const delegationSectionFromUrl = (url: URL): DelegationSection =>
  delegationSectionFor(url.searchParams.get('section'));

export const deferredDelegationPageData = (url: URL): DelegationPageData => ({
  queryState: { dehydratedState: { mutations: [], queries: [] } },
  section: delegationSectionFromUrl(url),
  settingsFailure: null,
});

const isAbortError = (cause: unknown): boolean => cause instanceof Error && cause.name === 'AbortError';

/** What the page shows of a failed read: the typed error's tag and message, fixed text for anything else. */
const settingsLoadFailure = (cause: unknown): DelegationSettingsLoadFailure =>
  cause instanceof DelegationSettingsReadError
    ? { message: cause.message, tag: cause.tag }
    : { message: DELEGATION_SETTINGS_UNAVAILABLE, tag: 'Unavailable' };

/** The document load: a failed settings read is page data, so the page renders it with its Retry. Aborts propagate. */
export const loadDelegationPageData = async (
  options: RouteQueryLoadOptions,
  dependencies: DelegationPageLoadDependencies = {},
): Promise<DelegationPageData> => {
  let settingsFailure: DelegationSettingsLoadFailure | null = null;
  const queryState = await createAwaitedRouteQueryState(options, async (runtime) => {
    try {
      await prefetchDelegationRoute(runtime, dependencies);
    } catch (cause) {
      if (isAbortError(cause)) {
        throw cause;
      }
      settingsFailure = settingsLoadFailure(cause);
    }
  });
  return { queryState, section: delegationSectionFromUrl(options.url), settingsFailure };
};

/**
 * Reads the settings into the runtime's cache and rejects when the read fails. The browser's navigation
 * prefetch leaves that failure to Query, which the page observes; the document load carries it.
 */
export const prefetchDelegationRoute = async (
  runtime: WebQueryRuntime,
  dependencies: DelegationPageLoadDependencies = {},
): Promise<void> => {
  const client = dependencies.createClient?.(runtime) ?? createDelegationClient(runtime.rpc.delegation);
  await runtime.queryClient.query(delegationSettingsQueryOptions(client, { browser: false, enabled: true }));
};
