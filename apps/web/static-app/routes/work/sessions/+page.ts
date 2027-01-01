import { deferredWorkPageData, loadWorkPageData } from '#lib/features/work/work-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import { load as currentLoad } from '../../../../src/routes/work/sessions/+page.ts';
import type { PageLoad } from '../../../../src/routes/work/sessions/$types';
import { openedWith } from '../../../opening.ts';

/**
 * What waits for somebody and the Sessions below it are read before the page is shown, as the server of the application in
 * use does. The page says why it has none of either when that fails.
 */
export const load: PageLoad = async (event) => {
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  if (browserQueryRuntime() === undefined) {
    const url = event.untrack(() => new URL(event.url.href));
    return await openedWith((rpc) => loadWorkPageData({ rpc, url }, import.meta.env.RUNTIME_MODE));
  }
  return await currentLoad({ ...event, data: deferredWorkPageData(import.meta.env.RUNTIME_MODE) });
};
