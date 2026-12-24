import {
  type CampaignsPageData,
  deferredCampaignsPageData,
  loadCampaignsPageData,
} from '#lib/features/campaigns/campaigns-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import { createBrowserWebRpcClient } from '#lib/rpc/client.ts';
import { load as currentLoad } from '../../../src/routes/campaigns/+page.ts';
import type { PageLoad } from '../../../src/routes/campaigns/$types';

/**
 * What the server of the application in use writes into the document: the first page of the list and of the campaign
 * that is open. The page restores a list that was read far with a limit for what comes after those. A failure is left to
 * the page, which asks again and says why it has no answer.
 */
const openedPageData = (url: URL): Promise<CampaignsPageData> =>
  loadCampaignsPageData({ rpc: createBrowserWebRpcClient(), url }, 'live').catch(() =>
    deferredCampaignsPageData('live'),
  );

export const load: PageLoad = async (event) => {
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  if (browserQueryRuntime() === undefined) {
    return await openedPageData(event.untrack(() => new URL(event.url.href)));
  }
  return await currentLoad({ ...event, data: deferredCampaignsPageData('live') });
};
