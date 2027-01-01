import {
  type CampaignsPageData,
  deferredCampaignsPageData,
  prefetchCampaignsRoute,
} from '#lib/features/campaigns/campaigns-load.ts';
import { reportUnexpectedPrefetchFailure } from '#lib/features/shell/prefetch-errors.ts';
import { createAwaitedRouteQueryState } from '#lib/features/shell/query-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import type { WebQueryRuntime } from '#lib/query/composition.ts';
import { load as currentLoad } from '../../../src/routes/campaigns/+page.ts';
import type { PageLoad } from '../../../src/routes/campaigns/$types';
import { openedWith } from '../../opening.ts';

/** Asks once more after a failure, for what is not there yet. A failure that nobody expects is told, also when it heals. */
const prefetchOpenedPage = async (runtime: WebQueryRuntime, url: URL): Promise<void> => {
  const isWhole = (): Promise<boolean> =>
    prefetchCampaignsRoute(runtime, url, import.meta.env.RUNTIME_MODE).then(
      () => true,
      (cause: unknown) => {
        reportUnexpectedPrefetchFailure(cause);
        return false;
      },
    );
  if (!(await isWhole())) {
    await isWhole();
  }
};

/**
 * What the server of the application in use writes into the document: the first page of the list and of the campaign
 * that is open. The page restores a list that was read far with a limit for what comes after those, which leaves no
 * room for one of them. What failed twice is left to the page, which asks again and says why it has no answer.
 */
const openedPageData = async (url: URL): Promise<CampaignsPageData> => ({
  mode: import.meta.env.RUNTIME_MODE,
  queryState: await openedWith((rpc) =>
    createAwaitedRouteQueryState({ rpc }, (runtime) => prefetchOpenedPage(runtime, url)),
  ),
  tellsUnanswered: true,
});

export const load: PageLoad = async (event) => {
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  if (browserQueryRuntime() === undefined) {
    return await openedPageData(event.untrack(() => new URL(event.url.href)));
  }
  return await currentLoad({
    ...event,
    data: { ...deferredCampaignsPageData(import.meta.env.RUNTIME_MODE), tellsUnanswered: true },
  });
};
