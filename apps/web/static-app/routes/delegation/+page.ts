import { deferredDelegationPageData, loadDelegationPageData } from '#lib/features/delegation/delegation-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import { load as currentLoad } from '../../../src/routes/delegation/+page.ts';
import type { PageLoad } from '../../../src/routes/delegation/$types';
import { openedWith } from '../../opening.ts';

/**
 * The settings are read before the page is shown, as the server of the application in use does. The page says why it has
 * none when that fails.
 */
export const load: PageLoad = async (event) => {
  const { url } = event;
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  if (browserQueryRuntime() === undefined) {
    return await openedWith((rpc) => loadDelegationPageData({ rpc, url }));
  }
  return await currentLoad({ ...event, data: deferredDelegationPageData(url) });
};
