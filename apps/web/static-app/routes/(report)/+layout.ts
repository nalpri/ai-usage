import {
  acquireLiveReportQueryState,
  deferredLiveReportQueryState,
} from '#lib/features/report/core/report-bootstrap.ts';
import { routedReportDetail } from '#lib/features/shell/navigation.ts';
import { reportUnexpectedPrefetchFailure } from '#lib/features/shell/prefetch-errors.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import type { WebQueryHydrationState } from '#lib/query/client.ts';
import { createBrowserWebRpcClient } from '#lib/rpc/client.ts';
import { load as currentLoad } from '../../../src/routes/(report)/+layout.ts';
import type { LayoutLoad } from '../../../src/routes/(report)/$types';

/**
 * What the server of the application in use writes into the document, so that the page has its whole length when the
 * browser gives back the place where the reader was. Without a report, the page asks again and says why there is none.
 */
const openedReport = async ({
  params,
  route,
  untrack,
  url,
}: Parameters<LayoutLoad>[0]): Promise<WebQueryHydrationState> => {
  const pageUrl = untrack(() => new URL(url.href));
  const detail = untrack(() => routedReportDetail({ params, route, url: pageUrl }));
  try {
    return await acquireLiveReportQueryState({ detail, pageUrl, rpc: createBrowserWebRpcClient() });
  } catch (cause) {
    reportUnexpectedPrefetchFailure(cause);
    return deferredLiveReportQueryState();
  }
};

export const load: LayoutLoad = async (event) => {
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  const reportQueryState =
    browserQueryRuntime() === undefined ? await openedReport(event) : deferredLiveReportQueryState();
  return await currentLoad({ ...event, data: { reportQueryState } });
};
