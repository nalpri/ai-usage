import {
  isSessionQueryPerformanceCaptureEnabled,
  readSessionQueryPerformanceCapture,
  resetSessionQueryPerformanceCapture,
} from '@ai-usage/usage-store/performance-testing';
import { csrfRequestIsAllowed } from '../rpc/request-policy-handler.ts';
import { resetReportHydrationBytes, snapshotReportHydrationBytes } from './report-hydration-perf.ts';

// A benchmark-only route, open only when `AI_USAGE_PERF` is enabled. It stays outside the
// request-policy matrix (one method per target, frozen history) and checks CSRF on DELETE itself.
const SESSION_QUERY_PERF_PATH = '/__ai-usage/perf/session-query';

export const handleSessionQueryPerfSnapshot = (request: Request): Response | undefined => {
  if (!isSessionQueryPerformanceCaptureEnabled()) {
    return;
  }
  const { pathname } = new URL(request.url);
  if (pathname !== SESSION_QUERY_PERF_PATH) {
    return;
  }
  if (request.method === 'DELETE') {
    if (!csrfRequestIsAllowed(request)) {
      return Response.json(
        { ok: false, error: { tag: 'CsrfRejected', message: 'The request origin could not be verified.' } },
        { status: 403, headers: { 'cache-control': 'no-store', 'x-ai-usage-sveltekit': 'active' } },
      );
    }
    resetSessionQueryPerformanceCapture();
    resetReportHydrationBytes();
    return new Response(null, {
      headers: { 'cache-control': 'no-store', 'x-ai-usage-sveltekit': 'active' },
      status: 204,
    });
  }
  if (request.method !== 'GET') {
    return new Response(null, {
      headers: { 'cache-control': 'no-store', 'x-ai-usage-sveltekit': 'active' },
      status: 405,
    });
  }
  return new Response(
    JSON.stringify({
      hydration: snapshotReportHydrationBytes(),
      sqlite: readSessionQueryPerformanceCapture(),
    }),
    {
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8',
        'x-ai-usage-sveltekit': 'active',
      },
      status: 200,
    },
  );
};
