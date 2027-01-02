import { deferredThreadPageData, loadThreadPageData } from '#lib/features/work/work-thread-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import { load as currentLoad } from '../../../src/routes/work/+page.ts';
import type { PageLoad } from '../../../src/routes/work/$types';
import { openedWith } from '../../opening.ts';

/**
 * The list and the task that the address names are read before the page is shown, as the server of the application in
 * use does. What failed is left to the page, which asks again, and says why it has no answer when that fails too.
 */
export const load: PageLoad = async (event) => {
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  if (browserQueryRuntime() === undefined) {
    const url = event.untrack(() => new URL(event.url.href));
    return await openedWith((rpc) => loadThreadPageData({ rpc, url }, import.meta.env.RUNTIME_MODE));
  }
  return await currentLoad({ ...event, data: deferredThreadPageData(import.meta.env.RUNTIME_MODE) });
};
