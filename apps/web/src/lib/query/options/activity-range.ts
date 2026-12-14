import { sessionOrigins } from '@ai-usage/report-core/session-query';
import type { ReportActivityRange, ReportActivitySelection } from '@ai-usage/web-contract/report';
import { keepPreviousData, type QueryClient, queryOptions } from '@tanstack/svelte-query';
import { ReportBootstrapUnavailableError } from '../../features/report/core/report-errors';
import {
  type DashboardSearch,
  parseDashboardTimeCell,
  serializeDashboardDateRange,
} from '../../foundation/dashboard/dashboard-search';
import type { ReportClient } from '../../rpc/report-client';
import { immutableRevisionKey } from '../keys';
import { webQueryPolicies } from '../policies';
import { reportActivityRangeSelectionKey } from '../publication';

export { reportActivityRangeKey, reportActivityRangeSelectionKey } from '../publication';

export interface ActivityRangeQueryExecution {
  readonly browser: boolean;
  readonly campaignFixture?: boolean;
}

export type ActivityRangeQueryClient = Pick<ReportClient, 'getReportActivityRange'>;

const sorted = (values: readonly string[]): string[] => [...new Set(values)].sort();

/**
 * The app-wide selection an address carries, as the activity range reads it: the period in its URL
 * form and the harness, machine and origin filters. Lists are ordered, so two addresses that select
 * the same sessions name the same selection.
 */
export const activitySelectionForSearch = (search: DashboardSearch): ReportActivitySelection => {
  const localTimeCell = parseDashboardTimeCell(search.timeCell);
  return {
    ...(localTimeCell ? { localTimeCell } : {}),
    ...(search.q ? { query: search.q } : {}),
    ...(Object.keys(search.filters).length ? { fields: search.filters } : {}),
    harness: sorted(search.harness),
    machine: sorted(search.machine),
    origin: sessionOrigins.filter((origin) => search.origin.includes(origin)),
    range: serializeDashboardDateRange(search.range),
  };
};

/** One string per selection: the identity of its query. */
export const activitySelectionIdentity = (selection: ReportActivitySelection): string =>
  JSON.stringify([
    selection.range,
    selection.harness,
    selection.machine,
    selection.origin,
    selection.query?.trim().toLowerCase(),
    selection.fields,
    selection.localTimeCell,
  ]);

/**
 * Most views follow the latest publication. Campaigns pins its inspected revision until the
 * operator applies new data, so its range uses an immutable key. A previous selection can
 * keep the scene visible while the next range loads but never accepts interaction.
 */
export const activityRangeQueryOptions = (
  client: ActivityRangeQueryClient,
  input: ReportActivitySelection,
  execution: ActivityRangeQueryExecution,
) => {
  const { harness, machine, origin, fields, localTimeCell, ...rest } = input;
  const selection: ReportActivitySelection = {
    ...rest,
    harness: [...harness],
    machine: [...machine],
    origin: [...origin],
    ...(localTimeCell ? { localTimeCell: { ...localTimeCell } } : {}),
    ...(fields
      ? {
          fields: Object.fromEntries(
            Object.entries(fields).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]),
          ),
        }
      : {}),
  };
  return queryOptions({
    ...(selection.revision ? webQueryPolicies.immutableRevision : webQueryPolicies.currentAliasSwr),
    enabled: execution.browser,
    placeholderData: keepPreviousData,
    retryOnMount: false,
    queryFn: async ({ signal }): Promise<ReportActivityRange> => {
      const result = await client.getReportActivityRange(selection, { signal });
      if (!result.ok) {
        throw new ReportBootstrapUnavailableError(result.error.reason);
      }
      if (selection.revision && result.range.revision !== selection.revision) {
        throw new ReportBootstrapUnavailableError('read-failed');
      }
      return result.range;
    },
    queryKey: selection.revision
      ? immutableRevisionKey(
          'report-activity-range',
          selection.revision,
          activitySelectionIdentity(selection),
          'activity',
        )
      : reportActivityRangeSelectionKey(
          execution.campaignFixture
            ? `campaign-demo:${activitySelectionIdentity(selection)}`
            : activitySelectionIdentity(selection),
        ),
  });
};

export const prefetchActivityRange = async (
  queryClient: QueryClient,
  client: ActivityRangeQueryClient,
  selection: ReportActivitySelection,
): Promise<void> => {
  await queryClient.query(activityRangeQueryOptions(client, selection, { browser: false }));
};
