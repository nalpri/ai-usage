import { deferredWorkJournalPageData, loadWorkJournalPageData } from '#lib/features/work/journal/work-journal-load.ts';
import { createInProcessWebRpcClient } from '#lib/server/rpc/in-process-client.server.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ isDataRequest, request, untrack, url }) => {
  if (isDataRequest) {
    return deferredWorkJournalPageData();
  }
  return await loadWorkJournalPageData({
    rpc: await createInProcessWebRpcClient(request),
    url: untrack(() => new URL(url.href)),
  });
};
