import {
  test as base,
  type ConsoleMessage,
  type Locator,
  type Page,
  expect as playwrightExpect,
  type Request,
  type Response,
} from '@playwright/test';
import { REPORT_FAILURES_KEY } from '../static-app/report-failure';
import {
  type BrowserRequestAbortExpectation,
  createBrowserRequestAbortAllowance,
  isCancelledSvelteKitRouteDataRequest,
} from './browser-request-abort-allowance';
import { createBrowserScriptResponseAllowance } from './browser-script-response-allowance';
import {
  isExpectedCampaignLabelsFailureResponse,
  isExpectedSkillsSaveFailureResponse,
  RPC_PATH_PREFIX,
} from './rpc-test-transport';
import { API_PATH_PREFIX } from './web-api';

const CRITICAL_RESOURCE_TYPES = new Set(['document', 'fetch', 'xhr']);
const SOURCE_CONTROL_EVENTS_PATH = '/api/source-control';
const SOURCE_CONTROL_COMMAND_PATH = '/api/source-control/command';
const INTENTIONAL_EVENT_SOURCE_ABORT = 'net::ERR_ABORTED';
const REPORT_REQUEST_OWNER_HEADER = 'x-ai-usage-request-owner';
const INTENTIONAL_REPORT_REQUEST_OWNERS = new Set([
  'focused-report',
  'session-query',
  'svelte-report-root',
  'web-query-browser',
]);
const ROOT_ROUTE_MATCH_WARNING = 'Warning: Error in route match: __root__';
const EXPECTED_SHELL_ERROR_HEADER = 'x-ai-usage-expected-error';
const EXPECTED_SHELL_ERROR_VALUES = new Set(['not-found-fixture', 'shell-route']);

const requestPath = (request: Request): string => new URL(request.url()).pathname;

/** The pages of the application in use ask `/rpc/`, and the static ones the web API. */
const asksAnOperation = (pathname: string): boolean =>
  pathname.startsWith(RPC_PATH_PREFIX) || pathname.startsWith(API_PATH_PREFIX);

const isCriticalRequest = (request: Request): boolean => {
  if (CRITICAL_RESOURCE_TYPES.has(request.resourceType())) {
    return true;
  }
  const pathname = requestPath(request);
  return (
    asksAnOperation(pathname) || pathname === SOURCE_CONTROL_EVENTS_PATH || pathname === SOURCE_CONTROL_COMMAND_PATH
  );
};

const isIntentionalSourceControlCancellation = (request: Request, errorText: string): boolean =>
  request.resourceType() === 'eventsource' &&
  requestPath(request) === SOURCE_CONTROL_EVENTS_PATH &&
  errorText === INTENTIONAL_EVENT_SOURCE_ABORT;

const isIntentionalReportRequestCancellation = (request: Request, errorText: string): boolean =>
  (request.resourceType() === 'fetch' || request.resourceType() === 'xhr') &&
  asksAnOperation(requestPath(request)) &&
  INTENTIONAL_REPORT_REQUEST_OWNERS.has(request.headers()[REPORT_REQUEST_OWNER_HEADER] ?? '') &&
  errorText === INTENTIONAL_EVENT_SOURCE_ABORT;

interface PageListeners {
  console: (message: ConsoleMessage) => void;
  finalize: () => void;
  pageError: (error: Error) => void;
  requestFailed: (request: Request) => void;
  response: (response: Response) => void;
}

export interface BrowserFailureGate {
  allowRequestAbortOnce: (expectation: BrowserRequestAbortExpectation) => () => void;
  allowScriptResponseOnce: (expectation: { url: string; status: number }) => () => void;
  allowScriptResponses: (expectation: { url: string; status: number; maximum: number }) => () => void;
}

export const reportViewsFor = (page: Page): Locator => page.getByRole('navigation', { name: 'Report views' });

/** A cold Vite dev server needs over 5 s; no suite's expect timeout exceeds 20 s, so none waits under its default. */
const FIRST_HYDRATION_TIMEOUT_MS = 20_000;

export const waitForHydratedReport = async (page: Page): Promise<void> => {
  await playwrightExpect(page.locator('main[data-hydrated="true"][data-route-shell="report"]')).toBeVisible({
    timeout: FIRST_HYDRATION_TIMEOUT_MS,
  });
};

/**
 * The navigation rail is server-rendered, so its links are clickable before the router exists —
 * a click landing that early is a full document navigation, which discards any browser state the
 * test installed. Await this before any click that must stay a client-side navigation.
 */
export const waitForHydratedNavigation = async (page: Page): Promise<void> => {
  await playwrightExpect(page.locator('[data-app-navigation="desktop"][data-hydrated="true"]')).toBeVisible({
    timeout: FIRST_HYDRATION_TIMEOUT_MS,
  });
};

export const openHydratedReport = async (page: Page, url = '/'): Promise<Awaited<ReturnType<Page['goto']>>> => {
  const response = await page.goto(url);
  await waitForHydratedReport(page);
  return response;
};

/** Opens the error page in the place of the report, as often as it is said. Only the static pages of the tests do. */
export const failReportOpenings = async (page: Page, times: number): Promise<void> => {
  await page.addInitScript(({ key, left }) => Reflect.set(globalThis, key, left), {
    key: REPORT_FAILURES_KEY,
    left: times,
  });
};

export const waitForFocusedReportSettled = async (page: Page): Promise<void> => {
  await waitForHydratedReport(page);
  await playwrightExpect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  await playwrightExpect(page.locator('[data-report-complete-output]')).toBeVisible();
};

export const waitForHydratedSkills = async (page: Page): Promise<void> => {
  await playwrightExpect(page.locator('[data-skills-workspace][data-skills-hydrated="true"]')).toBeVisible({
    timeout: FIRST_HYDRATION_TIMEOUT_MS,
  });
};

export const openHydratedSkills = async (page: Page, url: string): Promise<Awaited<ReturnType<Page['goto']>>> => {
  const response = await page.goto(url);
  await waitForHydratedSkills(page);
  return response;
};

export const test = base.extend<{ browserFailureGate: BrowserFailureGate }>({
  browserFailureGate: [
    async ({ context }, use) => {
      const failures: string[] = [];
      const requestAbortAllowance = createBrowserRequestAbortAllowance();
      const scriptResponseAllowance = createBrowserScriptResponseAllowance();
      const listenersByPage = new Map<Page, PageListeners>();

      const attach = (page: Page): void => {
        if (listenersByPage.has(page)) {
          return;
        }
        const expectedShellErrorUrls = new Set<string>();
        const pendingResourceErrors: Array<{
          readonly message: string;
          readonly source: string;
          readonly url: string;
        }> = [];
        const listeners: PageListeners = {
          console: (message) => {
            const messageType = message.type();
            const isRouteMatchWarning = messageType === 'warning' && message.text() === ROOT_ROUTE_MATCH_WARNING;
            const location = message.location();
            const isExpectedShellResourceError =
              messageType === 'error' &&
              message.text().startsWith('Failed to load resource: the server responded with a status of') &&
              expectedShellErrorUrls.has(location.url);
            if ((messageType !== 'error' && !isRouteMatchWarning) || isExpectedShellResourceError) {
              return;
            }
            const source = location.url ? ` at ${location.url}:${location.lineNumber}:${location.columnNumber}` : '';
            if (
              messageType === 'error' &&
              message.text().startsWith('Failed to load resource: the server responded with a status of')
            ) {
              pendingResourceErrors.push({ message: message.text(), source, url: location.url });
              return;
            }
            failures.push(`console ${messageType}${source}: ${message.text()}`);
          },
          finalize: () => {
            for (const error of pendingResourceErrors) {
              if (expectedShellErrorUrls.has(error.url)) {
                continue;
              }
              if (scriptResponseAllowance.consumeConsole(error)) {
                continue;
              }
              failures.push(`console error${error.source}: ${error.message}`);
            }
          },
          pageError: (error) => failures.push(`uncaught page error: ${error.stack ?? error.message}`),
          requestFailed: (request) => {
            if (!isCriticalRequest(request)) {
              return;
            }
            const errorText = request.failure()?.errorText ?? 'unknown transport failure';
            if (
              isIntentionalSourceControlCancellation(request, errorText) ||
              isIntentionalReportRequestCancellation(request, errorText) ||
              isCancelledSvelteKitRouteDataRequest({
                errorText,
                pathname: requestPath(request),
                resourceType: request.resourceType(),
              }) ||
              requestAbortAllowance.consume({
                errorText,
                pathname: requestPath(request),
                resourceType: request.resourceType(),
              })
            ) {
              return;
            }
            failures.push(`${request.resourceType()} request failed for ${requestPath(request)}: ${errorText}`);
          },
          response: (response) => {
            if (
              scriptResponseAllowance.consumeResponse({
                resourceType: response.request().resourceType(),
                status: response.status(),
                url: response.url(),
              })
            ) {
              return;
            }
            if (response.status() < 400 || !isCriticalRequest(response.request())) {
              return;
            }
            if (EXPECTED_SHELL_ERROR_VALUES.has(response.headers()[EXPECTED_SHELL_ERROR_HEADER] ?? '')) {
              expectedShellErrorUrls.add(response.url());
              return;
            }
            const identity = {
              headers: response.headers(),
              pathname: requestPath(response.request()),
              status: response.status(),
            };
            if (isExpectedSkillsSaveFailureResponse(identity) || isExpectedCampaignLabelsFailureResponse(identity)) {
              expectedShellErrorUrls.add(response.url());
              return;
            }
            failures.push(
              `${response.request().resourceType()} request returned ${response.status()} for ${requestPath(response.request())}`,
            );
          },
        };
        listenersByPage.set(page, listeners);
        page.on('console', listeners.console);
        page.on('pageerror', listeners.pageError);
        page.on('requestfailed', listeners.requestFailed);
        page.on('response', listeners.response);
      };

      for (const page of context.pages()) {
        attach(page);
      }
      context.on('page', attach);

      await use({
        allowRequestAbortOnce: requestAbortAllowance.allowOnce,
        allowScriptResponseOnce: scriptResponseAllowance.allowOnce,
        allowScriptResponses: scriptResponseAllowance.allowResponses,
      });

      context.off('page', attach);
      for (const [page, listeners] of listenersByPage) {
        listeners.finalize();
        page.off('console', listeners.console);
        page.off('pageerror', listeners.pageError);
        page.off('requestfailed', listeners.requestFailed);
        page.off('response', listeners.response);
      }

      playwrightExpect(failures, `Unexpected browser failures:\n${failures.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect } from '@playwright/test';
