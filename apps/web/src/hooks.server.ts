import {
  resolveWideEventLogDirectory,
  selectConsoleLogFormat,
  selectConsoleLogLevel,
} from '@ai-usage/effect-runtime/node';
import {
  isSessionQueryPerformanceCaptureEnabled,
  readSessionQueryPerformanceCapture,
  resetSessionQueryPerformanceCapture,
} from '@ai-usage/usage-store/performance-testing';
import { type Handle, type HandleServerError, type ServerInit, sequence } from '@sveltejs/kit/hooks';
import { demoRouteDecision } from '#lib/features/shell/demo-policy.server.ts';
import { webReadObservabilityLifecycle } from '#lib/server/observability/web-read-lifecycle.server.ts';
import {
  handleSessionQueryPerfSnapshot,
  type SessionQueryPerfCapture,
} from '#lib/server/perf/session-query-perf-route.server.ts';
import {
  observeUnexpectedServerError,
  printServerErrorLikeSvelteKit,
} from '#lib/server/rpc/procedure-observation.server.ts';
import { handleResponseCompression } from '../src/server/response-compression.server';
import { handleResponseSecurityHeaders } from '../src/server/response-security-headers.server';
import { getServerRuntimeMode, privateE2eOverridesEnabled } from '../src/server/runtime-mode.server';
import { handleTrustedLocalRequest } from '../src/server/trusted-local-hook.server';

let observabilityInitialization: Promise<void> | undefined;
const initializeObservability = (): Promise<void> => {
  observabilityInitialization ??= webReadObservabilityLifecycle.initialize().then(() => undefined);
  return observabilityInitialization;
};

// The package boundary lets only this hook import the benchmark instrumentation.
const sessionQueryPerfCapture: SessionQueryPerfCapture = {
  isEnabled: isSessionQueryPerformanceCaptureEnabled,
  read: readSessionQueryPerformanceCapture,
  reset: resetSessionQueryPerformanceCapture,
};

/**
 * Reads `AI_USAGE_PERF` and the log settings (`LOG_LEVEL`, `LOG_FORMAT`, `AI_USAGE_LOG_DIR`) once
 * before the first request: under the production adapter a value outside its vocabulary stops the
 * server with the typed `PerfFlagError` or `LogEnvironmentError`, instead of failing every request
 * when the observability layer is first built. The Vite dev server catches an `init` failure itself
 * and answers every request with it instead.
 */
export const init: ServerInit = async () => {
  isSessionQueryPerformanceCaptureEnabled();
  selectConsoleLogLevel();
  selectConsoleLogFormat();
  await resolveWideEventLogDirectory();
};

process.once('sveltekit:shutdown', async () => {
  await webReadObservabilityLifecycle.dispose();
  process.exit(0);
});

const handleApplicationRequest: Handle = async ({ event, resolve }) => {
  const perfSnapshot = handleSessionQueryPerfSnapshot(event.request, sessionQueryPerfCapture);
  if (perfSnapshot) {
    return perfSnapshot;
  }
  const e2eOverridesEnabled = privateE2eOverridesEnabled();
  const runtimeMode =
    e2eOverridesEnabled && event.request.headers.get('x-ai-usage-sveltekit-mode') === 'demo'
      ? 'demo'
      : getServerRuntimeMode();
  event.locals.runtimeMode = runtimeMode;
  event.locals.quotaE2eFailure =
    e2eOverridesEnabled &&
    runtimeMode === 'e2e' &&
    event.request.headers.get('x-ai-usage-sveltekit-quota-error') === 'once';
  const decision = demoRouteDecision(event.url.pathname, runtimeMode);
  if (decision === 'not-found') {
    return new Response(null, {
      headers: {
        'cache-control': 'no-store',
        'x-ai-usage-sveltekit': 'active',
      },
      status: 404,
    });
  }
  if (decision === 'redirect-report') {
    return new Response(null, {
      headers: {
        location: '/',
        'x-ai-usage-sveltekit': 'active',
      },
      status: 307,
    });
  }
  if (e2eOverridesEnabled && event.request.headers.get('x-ai-usage-sveltekit-acquisition-tripwire') === 'armed') {
    throw new Error('Synthetic acquisition tripwire reached resolve');
  }
  await initializeObservability();
  const errorFixtureRequested =
    e2eOverridesEnabled &&
    event.url.pathname === '/' &&
    (event.request.headers.get('x-ai-usage-sveltekit-error') === 'always' ||
      (event.request.headers.get('x-ai-usage-sveltekit-error') === 'once' &&
        !event.cookies.get('ai-usage-sveltekit-error-seen')));
  if (errorFixtureRequested) {
    event.locals.shellE2eError = true;
    event.cookies.set('ai-usage-sveltekit-error-seen', '1', {
      httpOnly: true,
      path: '/',
      sameSite: 'strict',
    });
  }
  const response = await resolve(event, {
    filterSerializedResponseHeaders: (name) => name === 'content-type',
  });
  response.headers.set('x-ai-usage-sveltekit', 'active');
  if (errorFixtureRequested && response.status === 503) {
    response.headers.set('x-ai-usage-expected-error', 'shell-route');
  } else if (e2eOverridesEnabled && event.url.pathname === '/definitely-missing' && response.status === 404) {
    response.headers.set('x-ai-usage-expected-error', 'not-found-fixture');
  }
  return response;
};

// Keeps SvelteKit's default output and its 500 answer; an unknown error also gets one wide event.
export const handleError: HandleServerError = async (input) => {
  printServerErrorLikeSvelteKit(input);
  await observeUnexpectedServerError(input);
};

// Compression is outermost so it also covers the trust-rejection and demo-policy short circuits.
// Security headers sit just inside it, outside the trust check, so those short circuits carry them too.
export const handle: Handle = sequence(
  handleResponseCompression,
  handleResponseSecurityHeaders,
  handleTrustedLocalRequest,
  handleApplicationRequest,
);
