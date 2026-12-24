import { activitySelectionForPage, loadOptionalActivityRange } from '#lib/features/shell/activity-range-load.ts';
import { loadOptionalQuotaRail } from '#lib/features/shell/quota-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import type { WebQueryHydrationState } from '#lib/query/client.ts';
import type { LayoutLoad } from '../../src/routes/$types';
import { openingRpcClient } from '../opening.ts';

export const ssr = false;
export const trailingSlash = 'never';

const emptyQueryState: WebQueryHydrationState = { dehydratedState: { mutations: [], queries: [] } };

/** As the server load of the application in use: an opening brings what the shell shows, a navigation brings nothing. */
export const load: LayoutLoad = async ({ route, untrack, url }) => {
  const runtimeMode = 'live' as const;
  if (browserQueryRuntime() !== undefined) {
    return { activityRangeQueryState: emptyQueryState, quotaQueryState: emptyQueryState, runtimeMode };
  }
  const selection = untrack(() => activitySelectionForPage(route.id, new URL(url.href)));
  const createRpc = () => Promise.resolve(openingRpcClient());
  // Neither read fails, and neither waits for long: without its answer, the shell asks again for that part.
  const [quotaQueryState, activityRangeQueryState] = await Promise.all([
    loadOptionalQuotaRail({ createRpc }),
    loadOptionalActivityRange({ createRpc, selection }),
  ]);
  return { activityRangeQueryState, quotaQueryState, runtimeMode };
};
