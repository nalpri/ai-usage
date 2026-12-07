import { parseSessionQueryRequest, type SessionPresentationRow } from '@ai-usage/report-core/session-query';
import { createQuery } from '@tanstack/svelte-query';
import { optionalSessionLookupQueryOptions, optionalSessionPageQueryOptions } from '../../../query/options/session';
import type { SessionQueryScope } from '../../../query/options/session-window';
import type { SessionClientAdapter } from '../../../rpc/session-client';
import {
  type DetailSelectionState,
  type DetailSelectionWindow,
  type OpenedSession,
  rememberOpenedSession,
  resolveDetailSelection,
  sessionLookupRowWithReresolve,
  sessionReresolveRequest,
} from '../../sessions/detail/detail-selection';
import type { SessionRoute } from '../../sessions/detail/session-route';
import { campaignSessionSelectionQuery } from '../actions/campaign-session-controls-binding';

/**
 * The detail route of a live report destination, resolved from the rows it already acquired and, for an
 * identity they do not hold, from one bounded exact lookup. A session the route showed is found again by
 * its source identity when a newer revision moved its row identity, and the route then follows the new
 * one. It must be created during component initialisation (it creates the lookup queries and the effect
 * that replaces the route).
 */
export const createReportDetailLookup = (options: {
  /** Rows the reader can open without a lookup: the panel's context rows and the Overview's top sessions. */
  readonly acquiredRows: () => readonly SessionPresentationRow[];
  /** Replaces the open route with the identity a newer revision gave its session. */
  readonly replaceRoute: (route: SessionRoute) => void;
  readonly route: () => SessionRoute | null;
  readonly servedRevision: () => string | undefined;
  readonly sessionClient: () => SessionClientAdapter;
  /** The session scope of the requested destination, for a campaign lookup without a served window. */
  readonly sessionScope: () => SessionQueryScope;
  readonly sessionWindow: () => DetailSelectionWindow | undefined;
}): {
  readonly expired: boolean;
  readonly failed: boolean;
  /** True when the missing session was shown before and its source identity was asked: it is gone. */
  readonly identityKnown: boolean;
  readonly retry: () => Promise<void>;
  readonly state: DetailSelectionState;
} => {
  const browser = { browser: typeof globalThis.location !== 'undefined' };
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
      browser,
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
      browser,
    ),
  );
  const exactRow = $derived(lookupQuery.data?.ok ? lookupQuery.data.data.row : undefined);
  const resolveWith = (
    extraRows: readonly SessionPresentationRow[],
    lookupRow: SessionPresentationRow | null | undefined,
    lookupRevision: string | undefined,
  ): DetailSelectionState =>
    resolveDetailSelection({
      campaignLookup: campaignLookupQuery.data?.ok ? (campaignLookupQuery.data.data.items[0] ?? null) : undefined,
      ...(campaignLookupQuery.data?.ok ? { campaignLookupRevision: campaignLookupQuery.data.revision } : {}),
      contextRows: [...options.acquiredRows(), ...extraRows],
      lookupRow,
      ...(lookupRevision === undefined ? {} : { lookupRevision }),
      revision: options.servedRevision(),
      route: options.route(),
      window: options.sessionWindow(),
    });
  // The re-resolution's answer is read through this reference, set once its query exists: that query's
  // request depends on the memories below.
  let reresolveAnswers = $state.raw<{
    readonly data?: Awaited<ReturnType<SessionClientAdapter['lookup']>> | undefined;
  }>();
  // The last row a re-resolution found, read from that lookup's own answer. It stays acquired at its
  // revision after the route follows it, so the detail stays open across the replacement instead of
  // waiting for the exact lookup of its new identity.
  let reresolvedMemory: { readonly revision: string; readonly row: SessionPresentationRow } | null = null;
  const reresolved = $derived.by(() => {
    const answer = reresolveAnswers?.data;
    if (answer?.ok && answer.data.row) {
      reresolvedMemory = { revision: answer.revision, row: answer.data.row };
    }
    return reresolvedMemory;
  });
  const reresolvedRows = $derived(
    reresolved && reresolved.revision === options.servedRevision() ? [reresolved.row] : [],
  );
  // What the acquired rows, the exact lookup and a re-resolved row answer: the session this route shows is
  // remembered from it, also when the route shows a row a re-resolution found. The memory is the derived's
  // own previous answer, never an effect's write.
  const exactRevision = $derived(lookupQuery.data?.ok ? lookupQuery.data.revision : undefined);
  const exactState = $derived(resolveWith(reresolvedRows, exactRow, exactRevision));
  let openedMemory: OpenedSession | null = null;
  const opened = $derived.by(() => {
    openedMemory = rememberOpenedSession(openedMemory, {
      revision: options.servedRevision(),
      route: options.route(),
      state: exactState,
    });
    return openedMemory;
  });
  const reresolveRequest = $derived(
    sessionReresolveRequest({ exactRow, opened, revision: options.servedRevision(), route: options.route() }),
  );
  const reresolveQuery = createQuery(() =>
    optionalSessionLookupQueryOptions(options.sessionClient(), reresolveRequest, browser),
  );
  reresolveAnswers = reresolveQuery;
  const reresolvedRow = $derived(
    reresolveRequest !== undefined && reresolveQuery.data?.ok ? reresolveQuery.data.data.row : undefined,
  );
  const answeredRevision = $derived(
    reresolveRequest !== undefined && reresolveQuery.data?.ok ? reresolveQuery.data.revision : exactRevision,
  );
  const state = $derived(
    resolveWith(
      reresolvedRows,
      sessionLookupRowWithReresolve(exactRow, { asked: reresolveRequest !== undefined, row: reresolvedRow }),
      answeredRevision,
    ),
  );
  // The route follows the session to its new identity, replacing the history entry as j/k does.
  $effect(() => {
    const route = options.route();
    if (route?.kind === 'session' && reresolvedRow && reresolvedRow.rowId !== route.rowId) {
      options.replaceRoute({ kind: 'session', rowId: reresolvedRow.rowId });
    }
  });
  const activeQuery = $derived.by(() => {
    if (state.kind !== 'loading') {
      return;
    }
    if (state.lookup === 'campaign') {
      return campaignLookupQuery;
    }
    return reresolveRequest === undefined ? lookupQuery : reresolveQuery;
  });
  // A lookup that failed or reported an expired revision must not read as loading forever.
  const failed = $derived(activeQuery !== undefined && (activeQuery.isError || activeQuery.data?.ok === false));
  const result = $derived(activeQuery?.data);
  const expired = $derived(result?.ok === false && result.error.tag === 'RevisionExpired');
  return {
    get expired() {
      return expired;
    },
    get failed() {
      return failed;
    },
    get identityKnown() {
      return reresolveRequest !== undefined;
    },
    retry: async () => {
      await activeQuery?.refetch();
    },
    get state() {
      return state;
    },
  };
};
