import { sessionOrigins } from '@ai-usage/report-core/session-query';
import type { ReportActivityRange, ReportActivitySelection } from '@ai-usage/web-contract/report';
import { keepPreviousData, type QueryClient, queryOptions } from '@tanstack/svelte-query';
import { ReportBootstrapUnavailableError } from '../../features/report/core/report-errors';
import { type DashboardSearch, serializeDashboardDateRange } from '../../foundation/dashboard/dashboard-search';
import type { ReportClient } from '../../rpc/report-client';
import { webQueryPolicies } from '../policies';
import { reportActivityRangeSelectionKey } from '../publication';

export { reportActivityRangeKey, reportActivityRangeSelectionKey } from '../publication';

export interface ActivityRangeQueryExecution {
  readonly browser: boolean;
}

export type ActivityRangeQueryClient = Pick<ReportClient, 'getReportActivityRange'>;

const sorted = (values: readonly string[]): string[] => [...new Set(values)].sort();

/**
 * The app-wide selection an address carries, as the activity range reads it: the period in its URL
 * form and the harness, machine and origin filters. Lists are ordered, so two addresses that select
 * the same sessions name the same selection.
 */
export const activitySelectionForSearch = (
  search: Pick<DashboardSearch, 'harness' | 'machine' | 'origin' | 'range'>,
): ReportActivitySelection => ({
  harness: sorted(search.harness),
  machine: sorted(search.machine),
  origin: sessionOrigins.filter((origin) => search.origin.includes(origin)),
  range: serializeDashboardDateRange(search.range),
});

/** One string per selection: the identity of its query. */
export const activitySelectionIdentity = (selection: ReportActivitySelection): string =>
  JSON.stringify([selection.range, selection.harness, selection.machine, selection.origin]);

/**
 * The shell's activity range of one selection, on the current-alias policy of the report it is read
 * from: a publication invalidates every selection's range (`publicationInvalidatedKeys`), focus and
 * reconnect revalidate a stale answer, and a mount refetches only once the server-rendered answer is
 * stale. While a new selection is being read the previous selection's range stays the answer, so the
 * scene moves from one relief to the next instead of going flat in between. Only an available range
 * is cached; an unavailable report rejects with its closed reason (an expected failure, never reported
 * as a defect), and the decoration is simply absent.
 */
export const activityRangeQueryOptions = (
  client: ActivityRangeQueryClient,
  selection: ReportActivitySelection,
  execution: ActivityRangeQueryExecution,
) =>
  queryOptions({
    ...webQueryPolicies.currentAliasSwr,
    enabled: execution.browser,
    placeholderData: keepPreviousData,
    retryOnMount: false,
    queryFn: async ({ signal }): Promise<ReportActivityRange> => {
      const result = await client.getReportActivityRange(selection, { signal });
      if (!result.ok) {
        throw new ReportBootstrapUnavailableError(result.error.reason);
      }
      return result.range;
    },
    queryKey: reportActivityRangeSelectionKey(activitySelectionIdentity(selection)),
  });

export const prefetchActivityRange = async (
  queryClient: QueryClient,
  client: ActivityRangeQueryClient,
  selection: ReportActivitySelection,
): Promise<void> => {
  await queryClient.query(activityRangeQueryOptions(client, selection, { browser: false }));
};
