import { parseSessionQueryRequest } from '@ai-usage/report-core/session-query';
import { parseDashboardSearchUrl } from '../../../foundation/navigation/svelte/dashboard-url';
import { demoReportPayload } from '../../../foundation/report-data';
import type { RuntimeMode } from '../../../foundation/runtime-mode';
import type { WebQueryHydrationState } from '../../../query/client';
import type { WebQueryRuntime, WebQueryRuntimeOptions } from '../../../query/composition';
import type { AvailableReportBootstrap, ReportQueryClient } from '../../../query/options/report';
import { reportBootstrapQueryOptions } from '../../../query/options/report';
import {
  prefetchReportDestinationIntent,
  reportDestinationQueryOptions,
} from '../../../query/options/report-destination';
import { sessionLookupQueryOptions, sessionPageQueryOptions } from '../../../query/options/session';
import { initialSessionWindowIntent, sessionWindowView } from '../../../query/options/session-window';
import { createReportClient } from '../../../rpc/report-client';
import { createSessionClientAdapter, type SessionClientAdapter } from '../../../rpc/session-client';
import { resolveDetailSelection } from '../../sessions/detail/detail-selection';
import type { SessionRoute } from '../../sessions/detail/session-route';
import { dashboardSearchCodec } from '../../shell/navigation';
import { reportUnexpectedPrefetchFailure } from '../../shell/prefetch-errors';
import { createAwaitedRouteQueryState } from '../../shell/query-load';
import { campaignSessionSelectionQuery } from '../actions/campaign-session-controls-binding';
import { toWebReportPayload, type WebReportPayload } from '../web-report-payload';
import { ReportBootstrapUnavailableError, SyntheticReportUnavailableError } from './report-errors';

export { ReportBootstrapUnavailableError, SyntheticReportUnavailableError } from './report-errors';

import { initialReportTimelineFor, reportDestinationForSearch } from '../composition/report-search';

export interface LiveReportPageData {
  readonly mode: 'live';
  readonly queryState: WebQueryHydrationState;
}

export interface SyntheticReportPageData {
  readonly mode: 'demo' | 'e2e';
  readonly payload: WebReportPayload;
  readonly queryState: WebQueryHydrationState;
}

export type ReportPageData = LiveReportPageData | SyntheticReportPageData;

export const deferredLiveReportQueryState = (): WebQueryHydrationState => ({
  dehydratedState: { mutations: [], queries: [] },
});

const syntheticPayload = toWebReportPayload(demoReportPayload);

/**
 * The report page a request renders: its address, read for the dashboard search, and the session or
 * campaign panel the router matched for it (`routedReportDetail`), so the server acquires the same
 * detail the browser opens.
 */
export interface ReportRoutePage {
  readonly detail: SessionRoute | null;
  readonly pageUrl: URL;
}

/**
 * Acquires the report cache for one live request: the current-alias bootstrap plus every exact query
 * needed by the requested destination. The document serializes the same keys used by intent warming.
 */
export const acquireLiveReportQueryState = async (
  options: WebQueryRuntimeOptions & ReportRoutePage,
  dependencies: {
    readonly createClient?: (rpc: Parameters<typeof createReportClient>[0]) => ReportQueryClient;
    readonly createSessionClient?: (rpc: WebQueryRuntime['rpc']) => SessionClientAdapter;
  } = {},
): Promise<WebQueryHydrationState> => {
  const { detail, pageUrl, ...runtimeOptions } = options;
  return await createAwaitedRouteQueryState(runtimeOptions, (runtime) =>
    prefetchReportRoute(runtime, { detail, pageUrl }, dependencies),
  );
};

export const prefetchReportRoute = async (
  runtime: WebQueryRuntime,
  page: ReportRoutePage,
  dependencies: {
    readonly createClient?: (rpc: Parameters<typeof createReportClient>[0]) => ReportQueryClient;
    readonly createSessionClient?: (rpc: WebQueryRuntime['rpc']) => SessionClientAdapter;
  } = {},
  intent = false,
): Promise<void> => {
  const reportClient = dependencies.createClient?.(runtime.rpc) ?? createReportClient(runtime.rpc);
  const sessionClient =
    dependencies.createSessionClient?.(runtime.rpc) ?? createSessionClientAdapter(runtime.rpc.session);
  // Query applies the alias policy (including invalidation); a stale bootstrap is never reused blindly.
  const bootstrap = await runtime.queryClient.query(reportBootstrapQueryOptions(reportClient, { browser: false }));
  await prefetchInitialDestination(runtime, reportClient, sessionClient, bootstrap, page, intent);
};

/**
 * Assembles the page data the report component tree consumes. Live mode adopts the state the server
 * `load` already acquired; synthetic modes keep their payload client-owned so demo and e2e runs are
 * served from the bundle rather than inlined into every document, and acquire nothing. Synthetic
 * modes exist on the development server only: `developmentServer` is SvelteKit's compile-time `dev`,
 * and a production build refuses them rather than render a destination it compiled out.
 */
export const reportPageDataFor = (
  mode: RuntimeMode,
  serverQueryState: WebQueryHydrationState | undefined,
  { developmentServer }: { readonly developmentServer: boolean },
): ReportPageData => {
  if (mode !== 'live') {
    if (!developmentServer) {
      throw new SyntheticReportUnavailableError(mode);
    }
    return { mode, payload: syntheticPayload, queryState: deferredLiveReportQueryState() };
  }
  if (serverQueryState === undefined) {
    throw new ReportBootstrapUnavailableError('read-failed');
  }
  return { mode, queryState: serverQueryState };
};

const prefetchInitialDestination = async (
  runtime: WebQueryRuntime,
  reportClient: ReportQueryClient,
  sessionClient: SessionClientAdapter,
  bootstrap: AvailableReportBootstrap,
  { detail: route, pageUrl }: ReportRoutePage,
  intent: boolean,
): Promise<void> => {
  try {
    const search = parseDashboardSearchUrl(pageUrl, dashboardSearchCodec);
    const destination = reportDestinationForSearch(
      search,
      bootstrap.bootstrap.support.generatedAt,
      initialReportTimelineFor(search.range, bootstrap.bootstrap.support.generatedAt),
    );
    const { focused } = destination;
    if (focused === null) {
      return;
    }
    // Never publish a hovered destination into the visible current alias. Warm its exact entry;
    // the mounted destination's normal refresh adopts it atomically after navigation.
    const commit = await (intent
      ? prefetchReportDestinationIntent(
          { queryClient: runtime.queryClient, reportClient, sessionClient },
          focused,
          { browser: true },
          initialSessionWindowIntent(),
        )
      : runtime.queryClient.query(
          reportDestinationQueryOptions({ queryClient: runtime.queryClient, reportClient, sessionClient }, focused, {
            browser: false,
          }),
        ));
    if (!commit) {
      return;
    }
    if (route === null) {
      return;
    }
    const selection = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: commit.overview.view.topSessions.map((item) => item.row),
      lookupRow: undefined,
      revision: commit.descriptor.revision,
      route,
      window: commit.sessions ? sessionWindowView(commit.sessions, initialSessionWindowIntent(), false) : undefined,
    });
    if (selection.kind !== 'loading') {
      return;
    }
    if (route.kind === 'session') {
      // Hydrate only the missing presentation row at the successfully acquired revision.
      // Native prompts and detail stay behind the browser's dependent detail query.
      await runtime.queryClient.query(
        sessionLookupQueryOptions(
          sessionClient,
          { revision: commit.descriptor.revision, rowId: route.rowId },
          { browser: false },
        ),
      );
    } else {
      const query =
        commit.sessions?.query ??
        parseSessionQueryRequest({
          ...destination.sessions,
          cursor: null,
          revision: commit.descriptor.revision,
        });
      await runtime.queryClient.query(
        sessionPageQueryOptions(
          sessionClient,
          { ...campaignSessionSelectionQuery(query, route.campaignKey), pageSize: 1 },
          { browser: false },
        ),
      );
    }
  } catch (cause) {
    // Preserve best-effort SSR and browser acquisition, but expose defects rather than hiding them.
    reportUnexpectedPrefetchFailure(cause);
  }
};
