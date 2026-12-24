import {
  type CampaignsPageData,
  deferredCampaignsPageData,
  prefetchCampaignsRoute,
} from '#lib/features/campaigns/campaigns-load.ts';
import { reportUnexpectedPrefetchFailure } from '#lib/features/shell/prefetch-errors.ts';
import { createAwaitedRouteQueryState } from '#lib/features/shell/query-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import type { WebQueryRuntime } from '#lib/query/composition.ts';
import { createBrowserWebRpcClient } from '#lib/rpc/client.ts';
import { load as currentLoad } from '../../../src/routes/campaigns/+page.ts';
import type { PageLoad } from '../../../src/routes/campaigns/$types';

/** Asks once more for what failed while something else was answered. An answer that came is not asked for again. */
const prefetchOpenedPage = async (runtime: WebQueryRuntime, url: URL): Promise<void> => {
  try {
    await prefetchCampaignsRoute(runtime, url, 'live');
  } catch (cause) {
    const queries = runtime.queryClient.getQueryCache().getAll();
    if (!queries.some((query) => query.state.status === 'success')) {
      throw cause;
    }
    await prefetchCampaignsRoute(runtime, url, 'live');
  }
};

/**
 * What the server of the application in use writes into the document: the first page of the list and of the campaign
 * that is open. The page restores a list that was read far with a limit for what comes after those, which leaves no
 * room for one of them. A failure is left to the page, which asks again and says why it has no answer.
 */
const openedPageData = async (url: URL): Promise<CampaignsPageData> => ({
  mode: 'live',
  queryState: await createAwaitedRouteQueryState({ rpc: createBrowserWebRpcClient() }, (runtime) =>
    prefetchOpenedPage(runtime, url).catch(reportUnexpectedPrefetchFailure),
  ),
  tellsUnanswered: true,
});

export const load: PageLoad = async (event) => {
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  if (browserQueryRuntime() === undefined) {
    return await openedPageData(event.untrack(() => new URL(event.url.href)));
  }
  return await currentLoad({ ...event, data: { ...deferredCampaignsPageData('live'), tellsUnanswered: true } });
};
