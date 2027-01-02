import { redirect } from '@sveltejs/kit';
import { activitySelectionForPage, loadOptionalActivityRange } from '#lib/features/shell/activity-range-load.ts';
import { isManagementPath } from '#lib/features/shell/navigation.ts';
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
  const runtimeMode = import.meta.env.RUNTIME_MODE;
  if (runtimeMode === 'demo' && isManagementPath(url.pathname)) {
    // The server answers so when such an address is opened.
    redirect(307, '/');
  }
  if (runtimeMode === 'demo' || browserQueryRuntime() !== undefined) {
    return { activityRangeQueryState: emptyQueryState, quotaQueryState: emptyQueryState, runtimeMode };
  }
  const selection = untrack(() => activitySelectionForPage(route.id, new URL(url.href)));
  const createRpc = () => Promise.resolve(openingRpcClient());
  // Neither read fails, and neither waits for long: without its answer, the shell asks again for that part.
  const [quotaQueryState, activityRangeQueryState] = await Promise.all([
    loadOptionalQuotaRail({ createRpc }),
    loadOptionalActivityRange({ createRpc, selection }),
  ]);
  if (import.meta.env.RUNTIME_MODE === 'e2e' && quotaQueryState.dehydratedState.queries.length === 0) {
    // The shell asks for the quotas itself only on a server with a history. In a browser test, this is how it is told to.
    return { activityRangeQueryState, quotaE2eFailure: true, quotaQueryState, runtimeMode };
  }
  return { activityRangeQueryState, quotaQueryState, runtimeMode };
};
