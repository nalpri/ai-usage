import { csrfRequestIsAllowed } from '../rpc/request-policy-handler.ts';
import { resetReportHydrationBytes, snapshotReportHydrationBytes } from './report-hydration-perf.ts';

// A benchmark-only route, open only when `AI_USAGE_PERF` is enabled. It stays outside the
// request-policy matrix (one method per target, frozen history) and checks CSRF on DELETE itself.
const SESSION_QUERY_PERF_PATH = '/__ai-usage/perf/session-query';

/**
 * The usage-store benchmark instrumentation, which only the server hook may import (package
 * boundary rule), so the hook hands it to the route.
 */
export interface SessionQueryPerfCapture {
  readonly isEnabled: () => boolean;
  readonly read: () => unknown;
  readonly reset: () => void;
}

const PERF_ROUTE_HEADERS = { 'cache-control': 'no-store', 'x-ai-usage-sveltekit': 'active' } as const;

export const handleSessionQueryPerfSnapshot = (
  request: Request,
  capture: SessionQueryPerfCapture,
): Response | undefined => {
  // The path comes first: every request passes here, and only this route reads the flag.
  const { pathname } = new URL(request.url);
  if (pathname !== SESSION_QUERY_PERF_PATH) {
    return;
  }
  if (!capture.isEnabled()) {
    return;
  }
  if (request.method === 'DELETE') {
    if (!csrfRequestIsAllowed(request)) {
      return Response.json(
        { ok: false, error: { tag: 'CsrfRejected', message: 'The request origin could not be verified.' } },
        { status: 403, headers: PERF_ROUTE_HEADERS },
      );
    }
    capture.reset();
    resetReportHydrationBytes();
    return new Response(null, { headers: PERF_ROUTE_HEADERS, status: 204 });
  }
  if (request.method !== 'GET') {
    return new Response(null, { headers: PERF_ROUTE_HEADERS, status: 405 });
  }
  return new Response(
    JSON.stringify({
      hydration: snapshotReportHydrationBytes(),
      sqlite: capture.read(),
    }),
    {
      headers: { ...PERF_ROUTE_HEADERS, 'content-type': 'application/json; charset=utf-8' },
      status: 200,
    },
  );
};
