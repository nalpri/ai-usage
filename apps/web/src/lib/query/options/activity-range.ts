import type { ReportActivityRange } from '@ai-usage/web-contract/report';
import { type QueryClient, queryOptions } from '@tanstack/svelte-query';
import { ReportBootstrapUnavailableError } from '../../features/report/core/report-errors';
import type { ReportClient } from '../../rpc/report-client';
import { webQueryPolicies } from '../policies';
import { reportActivityRangeKey } from '../publication';

export { reportActivityRangeKey } from '../publication';

export interface ActivityRangeQueryExecution {
  readonly browser: boolean;
}

export type ActivityRangeQueryClient = Pick<ReportClient, 'getReportActivityRange'>;

/**
 * The shell's activity range, on the current-alias policy of the report it is read from: a publication
 * invalidates it (`publicationInvalidatedKeys`), focus and reconnect revalidate a stale answer, and a
 * mount refetches only once the server-rendered answer is stale. Only an available range is cached; an
 * unavailable report rejects with its closed reason (an expected failure, never reported as a defect),
 * and the decoration is simply absent.
 */
export const activityRangeQueryOptions = (client: ActivityRangeQueryClient, execution: ActivityRangeQueryExecution) =>
  queryOptions({
    ...webQueryPolicies.currentAliasSwr,
    enabled: execution.browser,
    retryOnMount: false,
    queryFn: async ({ signal }): Promise<ReportActivityRange> => {
      const result = await client.getReportActivityRange({ signal });
      if (!result.ok) {
        throw new ReportBootstrapUnavailableError(result.error.reason);
      }
      return result.range;
    },
    queryKey: reportActivityRangeKey(),
  });

export const prefetchActivityRange = async (
  queryClient: QueryClient,
  client: ActivityRangeQueryClient,
): Promise<void> => {
  await queryClient.query(activityRangeQueryOptions(client, { browser: false }));
};
