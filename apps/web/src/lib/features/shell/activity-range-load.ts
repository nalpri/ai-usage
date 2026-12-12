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
import { dashboardSearchCodec } from './navigation';
import { reportUnexpectedPrefetchFailure } from './prefetch-errors';
import { createAwaitedRouteQueryState } from './query-load';

const SESSION_INTAKE_ROUTE = '/work/sessions';
const SESSION_INTAKE_OWN_KEYS = ['harness', 'machine'] as const;

/** Whether a raw parameter is a list as the dashboard codec writes it: a JSON array. */
const isCodecList = (value: string): boolean => {
  if (!value.startsWith('[')) {
    return false;
  }
  try {
    return Array.isArray(JSON.parse(value));
  } catch {
    return false;
  }
};

/**
 * The app-wide selection carried by the address of the page the router matched, read through the
 * dashboard codec. The session intake filters on `harness` and `machine` parameters of its own
 * (registry keys and machine ids in a comma-separated list): they are that page's filter, not the
 * selection, so there only a list in the codec's own form is read.
 */
export const activitySelectionForPage = (routeId: string | null, address: URL): ReportActivitySelection => {
  const url = new URL(address);
  if (routeId === SESSION_INTAKE_ROUTE) {
    for (const key of SESSION_INTAKE_OWN_KEYS) {
      const carried = url.searchParams.getAll(key).find(isCodecList);
      url.searchParams.delete(key);
      if (carried !== undefined) {
        url.searchParams.set(key, carried);
      }
    }
  }
  return activitySelectionForSearch(parseDashboardSearchUrl(url, dashboardSearchCodec));
};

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
