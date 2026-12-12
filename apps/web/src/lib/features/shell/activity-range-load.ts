import type { WebContractClient } from '@ai-usage/web-contract';
import type { ReportActivitySelection } from '@ai-usage/web-contract/report';
import { parseDashboardSearchUrl } from '../../foundation/navigation/svelte/dashboard-url';
import type { WebQueryHydrationState } from '../../query/client';
import {
  type ActivityRangeQueryClient,
  activitySelectionForSearch,
  prefetchActivityRange,
} from '../../query/options/activity-range';
import { createReportClient } from '../../rpc/report-client';
import { dashboardSearchCodec, selectionSourceUrl } from './navigation';
import { reportUnexpectedPrefetchFailure } from './prefetch-errors';
import { createAwaitedRouteQueryState } from './query-load';

export const activitySelectionForPage = (routeId: string | null, address: URL): ReportActivitySelection =>
  activitySelectionForSearch(parseDashboardSearchUrl(selectionSourceUrl(routeId, address), dashboardSearchCodec));

/**
 * Optional decoration data (SSR rule 7, like the quota rail): the activity range of the document's
 * selection never replaces a
 * document with a 500. A failed or unavailable read dehydrates nothing; the shell draws no range, and
 * only a defect (not an expected unavailability) is reported on the server.
 */
export const loadOptionalActivityRange = async (input: {
  readonly createRpc: () => Promise<WebContractClient>;
  readonly createClient?: (rpc: WebContractClient) => ActivityRangeQueryClient;
  readonly selection: ReportActivitySelection;
}): Promise<WebQueryHydrationState> => {
  try {
    const rpc = await input.createRpc();
    return await createAwaitedRouteQueryState({ rpc }, async (runtime) => {
      await prefetchActivityRange(
        runtime.queryClient,
        input.createClient?.(rpc) ?? createReportClient(rpc),
        input.selection,
      );
    });
  } catch (cause) {
    reportUnexpectedPrefetchFailure(cause);
    return { dehydratedState: { mutations: [], queries: [] } };
  }
};
