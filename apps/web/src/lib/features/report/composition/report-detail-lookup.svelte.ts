import { parseSessionQueryRequest, type SessionPresentationRow } from '@ai-usage/report-core/session-query';
import { createQuery } from '@tanstack/svelte-query';
import { optionalSessionLookupQueryOptions, optionalSessionPageQueryOptions } from '../../../query/options/session';
import type { SessionQueryScope } from '../../../query/options/session-window';
import type { SessionClientAdapter } from '../../../rpc/session-client';
import {
  type DetailSelectionState,
  type DetailSelectionWindow,
  resolveDetailSelection,
} from '../../sessions/detail/detail-selection';
import type { SessionRoute } from '../../sessions/detail/session-route';
import { campaignSessionSelectionQuery } from '../actions/campaign-session-controls-binding';

/**
 * The detail route of a live report destination, resolved from the rows it already acquired and, for an
 * identity they do not hold, from one bounded exact lookup. It must be created during component
 * initialisation (it creates the lookup queries).
 */
export const createReportDetailLookup = (options: {
  /** Rows the reader can open without a lookup: the panel's context rows and the Overview's top sessions. */
  readonly acquiredRows: () => readonly SessionPresentationRow[];
  readonly route: () => SessionRoute | null;
  readonly servedRevision: () => string | undefined;
  readonly sessionClient: () => SessionClientAdapter;
  /** The session scope of the requested destination, for a campaign lookup without a served window. */
  readonly sessionScope: () => SessionQueryScope;
  readonly sessionWindow: () => DetailSelectionWindow | undefined;
}): {
  readonly expired: boolean;
  readonly failed: boolean;
  readonly retry: () => Promise<void>;
  readonly state: DetailSelectionState;
} => {
  // Acquired rows answer the route first. Only unresolved identities need a bounded exact lookup.
  const acquiredDetailSelection = $derived(
    resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: options.acquiredRows(),
      lookupRow: undefined,
      revision: options.servedRevision(),
      route: options.route(),
      window: options.sessionWindow(),
    }),
  );
  const lookupRoute = $derived.by(() => {
    const route = options.route();
    return route?.kind === 'session' && acquiredDetailSelection.kind === 'loading' ? route : null;
  });
  const lookupQuery = createQuery(() => {
    const revision = options.servedRevision();
    return optionalSessionLookupQueryOptions(
      options.sessionClient(),
      lookupRoute && revision !== undefined ? { revision, rowId: lookupRoute.rowId } : undefined,
      { browser: typeof globalThis.location !== 'undefined' },
    );
  });
  // A campaign route resolves from the served revision even when the Overview
  // is the background: the lookup uses the destination's session scope, not a
  // mounted Sessions window.
  const campaignLookupBase = $derived.by(() => {
    const window = options.sessionWindow();
    if (window) {
      return window.query;
    }
    const revision = options.servedRevision();
    return revision === undefined
      ? undefined
      : parseSessionQueryRequest({ ...options.sessionScope(), cursor: null, revision });
  });
  const campaignLookupRoute = $derived.by(() => {
    const route = options.route();
    return route?.kind === 'campaign' && acquiredDetailSelection.kind === 'loading' ? route : null;
  });
  const campaignLookupQuery = createQuery(() =>
    optionalSessionPageQueryOptions(
      options.sessionClient(),
      campaignLookupRoute && campaignLookupBase
        ? { ...campaignSessionSelectionQuery(campaignLookupBase, campaignLookupRoute.campaignKey), pageSize: 1 }
        : undefined,
      { browser: typeof globalThis.location !== 'undefined' },
    ),
  );
  const state = $derived(
    resolveDetailSelection({
      campaignLookup: campaignLookupQuery.data?.ok ? (campaignLookupQuery.data.data.items[0] ?? null) : undefined,
      ...(campaignLookupQuery.data?.ok ? { campaignLookupRevision: campaignLookupQuery.data.revision } : {}),
      contextRows: options.acquiredRows(),
      lookupRow: lookupQuery.data?.ok ? lookupQuery.data.data.row : undefined,
      ...(lookupQuery.data?.ok ? { lookupRevision: lookupQuery.data.revision } : {}),
      revision: options.servedRevision(),
      route: options.route(),
      window: options.sessionWindow(),
    }),
  );
  // A lookup that failed or reported an expired revision must not read as loading forever.
  const failed = $derived(
    state.kind === 'loading' &&
      (state.lookup === 'session'
        ? lookupQuery.isError || lookupQuery.data?.ok === false
        : campaignLookupQuery.isError || campaignLookupQuery.data?.ok === false),
  );
  const result = $derived.by(() => {
    if (state.kind !== 'loading') {
      return;
    }
    return state.lookup === 'campaign' ? campaignLookupQuery.data : lookupQuery.data;
  });
  const expired = $derived(result?.ok === false && result.error.tag === 'RevisionExpired');
  return {
    get expired() {
      return expired;
    },
    get failed() {
      return failed;
    },
    retry: async () => {
      await (state.kind === 'loading' && state.lookup === 'campaign'
        ? campaignLookupQuery.refetch()
        : lookupQuery.refetch());
    },
    get state() {
      return state;
    },
  };
};
