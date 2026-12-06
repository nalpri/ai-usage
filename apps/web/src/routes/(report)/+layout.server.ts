import { error } from '@sveltejs/kit';
import {
  acquireLiveReportQueryState,
  deferredLiveReportQueryState,
  ReportBootstrapUnavailableError,
} from '#lib/features/report/core/report-bootstrap.ts';
import { recordReportHydrationBytes } from '#lib/server/perf/report-hydration-perf.ts';
import { createInProcessWebRpcClient } from '#lib/server/rpc/in-process-client.server.ts';
import type { LayoutServerLoad } from './$types';

/**
 * Report acquisition lives on the server so SvelteKit serialises the result into the document.
 * It is a layout load: the session and campaign detail routes below share the mounted report and
 * must not re-acquire it when the detail path changes.
 * SSR acquisition must stay here: the serialised fetch cache cannot replay the Overview, whose
 * request body is a Blob by hydration. Universal intent warming uses only a mounted browser
 * runtime and an empty server delta, so it cannot repeat this document acquisition.
 */
export const load: LayoutServerLoad = async ({ depends, isDataRequest, locals, request, untrack, url }) => {
  depends('ai-usage:report-root');
  if (locals.shellE2eError) {
    error(503, 'Synthetic shell route failure');
  }
  if ((locals.runtimeMode ?? 'live') !== 'live') {
    return {};
  }
  if (isDataRequest) {
    return { reportQueryState: deferredLiveReportQueryState() };
  }
  // A detached copy. Reading a tracked `url` property here would make this load search-scoped, so
  // every filter and range change would refetch __data.json and re-acquire the whole report — work
  // the mounted report already owns, and which delays the refresh it is racing.
  const pageUrl = untrack(() => new URL(url.href));
  try {
    const reportQueryState = await acquireLiveReportQueryState({
      pageUrl,
      rpc: await createInProcessWebRpcClient(request),
    });
    recordReportHydrationBytes(reportQueryState);
    return { reportQueryState };
  } catch (cause) {
    if (cause instanceof ReportBootstrapUnavailableError) {
      error(cause.status, { message: cause.message, reason: cause.reason });
    }
    throw cause;
  }
};
