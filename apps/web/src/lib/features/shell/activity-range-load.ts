import type { WebContractClient } from '@ai-usage/web-contract';
import type { WebQueryHydrationState } from '../../query/client';
import { type ActivityRangeQueryClient, prefetchActivityRange } from '../../query/options/activity-range';
import { createReportClient } from '../../rpc/report-client';
import { reportUnexpectedPrefetchFailure } from './prefetch-errors';
import { createAwaitedRouteQueryState } from './query-load';

/**
 * Optional decoration data (SSR rule 7, like the quota rail): the activity range never replaces a
 * document with a 500. A failed or unavailable read dehydrates nothing; the shell draws no range, and
 * only a defect (not an expected unavailability) is reported on the server.
 */
export const loadOptionalActivityRange = async (input: {
  readonly createRpc: () => Promise<WebContractClient>;
  readonly createClient?: (rpc: WebContractClient) => ActivityRangeQueryClient;
}): Promise<WebQueryHydrationState> => {
  try {
    const rpc = await input.createRpc();
    return await createAwaitedRouteQueryState({ rpc }, async (runtime) => {
      await prefetchActivityRange(runtime.queryClient, input.createClient?.(rpc) ?? createReportClient(rpc));
    });
  } catch (cause) {
    reportUnexpectedPrefetchFailure(cause);
    return { dehydratedState: { mutations: [], queries: [] } };
  }
};
