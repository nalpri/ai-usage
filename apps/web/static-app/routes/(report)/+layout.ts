import { error } from '@sveltejs/kit';
import {
  acquireLiveReportQueryState,
  deferredLiveReportQueryState,
} from '#lib/features/report/core/report-bootstrap.ts';
import { routedReportDetail } from '#lib/features/shell/navigation.ts';
import { reportUnexpectedPrefetchFailure } from '#lib/features/shell/prefetch-errors.ts';
import { browserQueryRuntime } from '#lib/query/browser-runtime.ts';
import type { WebQueryHydrationState } from '#lib/query/client.ts';
import { load as currentLoad } from '../../../src/routes/(report)/+layout.ts';
import type { LayoutLoad } from '../../../src/routes/(report)/$types';
import { openedWith } from '../../opening.ts';
import { isReportFailing } from '../../report-failure.ts';

/**
 * What the server of the application in use writes into the document, so that the page has its whole length when the
 * browser gives back the place where the reader was. Without a report, the page asks again and says why there is none.
 */
const openedReport = ({ params, route, untrack, url }: Parameters<LayoutLoad>[0]): Promise<WebQueryHydrationState> => {
  const pageUrl = untrack(() => new URL(url.href));
  const detail = untrack(() => routedReportDetail({ params, route, url: pageUrl }));
  return openedWith(async (rpc) => {
    try {
      return await acquireLiveReportQueryState({ detail, pageUrl, rpc });
    } catch (cause) {
      reportUnexpectedPrefetchFailure(cause);
      return deferredLiveReportQueryState();
    }
  });
};

export const load: LayoutLoad = async (event) => {
  if (import.meta.env.RUNTIME_MODE === 'e2e' && isReportFailing()) {
    error(503, 'Synthetic shell route failure');
  }
  if (import.meta.env.RUNTIME_MODE !== 'live') {
    // The page makes its report itself, and asks nobody.
    return { mode: import.meta.env.RUNTIME_MODE, queryState: deferredLiveReportQueryState() };
  }
  // Without a page that is shown, there is no document yet: this address is opened, or loaded again.
  const reportQueryState =
    browserQueryRuntime() === undefined ? await openedReport(event) : deferredLiveReportQueryState();
  return await currentLoad({ ...event, data: { reportQueryState } });
};
