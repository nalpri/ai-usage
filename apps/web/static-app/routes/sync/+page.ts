import { deferredSyncPageData, loadSyncPageData } from '#lib/features/sync/sync-load.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import { load as currentLoad } from '../../../src/routes/sync/+page.ts';
import type { PageLoad } from '../../../src/routes/sync/$types';
import { openedWith } from '../../opening.ts';

const TRANSFER = { transferUnavailable: 'This server does not export or import files yet.' } as const;

export const load: PageLoad = async (event) => {
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  if (browserQueryRuntime() === undefined) {
    return { ...(await openedWith((rpc) => loadSyncPageData({ rpc }))), ...TRANSFER };
  }
  return await currentLoad({ ...event, data: { ...deferredSyncPageData(), ...TRANSFER } });
};
