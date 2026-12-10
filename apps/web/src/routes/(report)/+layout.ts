import { error } from '@sveltejs/kit';
import {
  prefetchReportRoute,
  ReportBootstrapUnavailableError,
  reportPageDataFor,
  SyntheticReportUnavailableError,
} from '#lib/features/report/core/report-bootstrap.ts';
import { prefetchNavigationIntent } from '#lib/features/shell/intent-prefetch.ts';
import { routedReportDetail } from '#lib/features/shell/navigation.ts';
import { dev } from '$app/env';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = async ({ data, params, parent, route, untrack, url }) => {
  // Runtime mode is document-scoped; search navigation must not reacquire the report bootstrap.
  const parentData = await untrack(() => parent());
  if (parentData.runtimeMode === 'live') {
    // The page this load renders, read untracked so a filter change or an opened detail never re-runs it.
    const pageUrl = untrack(() => new URL(url.href));
    const detail = untrack(() => routedReportDetail({ params, route, url: pageUrl }));
    await prefetchNavigationIntent(data.reportQueryState, (runtime) =>
      prefetchReportRoute(runtime, { detail, pageUrl }, {}, true),
    );
  }
  try {
    return reportPageDataFor(parentData.runtimeMode, data.reportQueryState, { developmentServer: dev });
  } catch (cause) {
    if (cause instanceof ReportBootstrapUnavailableError || cause instanceof SyntheticReportUnavailableError) {
      error(cause.status, cause.message);
    }
    throw cause;
  }
};
