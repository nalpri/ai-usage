import {
  test as base,
  type ConsoleMessage,
  type Locator,
  type Page,
  expect as playwrightExpect,
  type Request,
  type Response,
} from '@playwright/test';
import {
  type BrowserRequestAbortExpectation,
  createBrowserRequestAbortAllowance,
} from '../../../e2e/browser-request-abort-allowance';
import { createBrowserScriptResponseAllowance } from '../../../e2e/browser-script-response-allowance';
import { isOperation, MADE_FAILURE } from './api';
import { CollectedMachine, type Profile } from './machine';

/**
 * A browser over a machine that all tests of a file share. A test fails on an error that the page did not handle, on one
 * that the browser wrote to its console, and on a request of the page that failed, unless the test expects it.
 */

const CRITICAL_RESOURCE_TYPES = new Set(['document', 'fetch', 'xhr']);
const SOURCE_CONTROL_EVENTS_PATH = '/api/source-control';
const SOURCE_CONTROL_COMMAND_PATH = '/api/source-control/command';
const INTENTIONAL_ABORT = 'net::ERR_ABORTED';
const REQUEST_OWNER_HEADER = 'x-ai-usage-request-owner';
/** These parts of a page stop a request of theirs when nobody needs the answer any more. */
const CANCELLING_OWNERS = new Set(['focused-report', 'session-query', 'svelte-report-root', 'web-query-browser']);
const FAILED_RESOURCE = 'Failed to load resource: the server responded with a status of';
const FIRST_HYDRATION_TIMEOUT_MS = 20_000;
/** The home is written and both programs start. */
const START_TIMEOUT_MS = 60_000;

const requestPath = (request: Request): string => new URL(request.url()).pathname;

const isCriticalRequest = (request: Request): boolean => {
  const pathname = requestPath(request);
  return (
    CRITICAL_RESOURCE_TYPES.has(request.resourceType()) ||
    isOperation(pathname) ||
    pathname === SOURCE_CONTROL_EVENTS_PATH ||
    pathname === SOURCE_CONTROL_COMMAND_PATH
  );
};

const isCancellation = (request: Request, errorText: string): boolean => {
  if (errorText !== INTENTIONAL_ABORT) {
    return false;
  }
  if (request.resourceType() === 'eventsource') {
    return requestPath(request) === SOURCE_CONTROL_EVENTS_PATH;
  }
  return (
    (request.resourceType() === 'fetch' || request.resourceType() === 'xhr') &&
    isOperation(requestPath(request)) &&
    CANCELLING_OWNERS.has(request.headers()[REQUEST_OWNER_HEADER] ?? '')
  );
};

interface PageListeners {
  console: (message: ConsoleMessage) => void;
  finalize: () => void;
  pageError: (error: Error) => void;
  requestFailed: (request: Request) => void;
  response: (response: Response) => void;
}

interface BrowserFailureGate {
  allowRequestAbortOnce: (expectation: BrowserRequestAbortExpectation) => () => void;
  allowScriptResponses: (expectation: { url: string; status: number; maximum: number }) => () => void;
}

export const reportViewsFor = (page: Page): Locator => page.getByRole('navigation', { name: 'Report views' });

/** A link of the navigation that is clicked before the page answers loads a document, and what the test put there is gone. */
export const waitForHydratedNavigation = async (page: Page): Promise<void> => {
  await playwrightExpect(page.locator('[data-app-navigation="desktop"][data-hydrated="true"]')).toBeVisible({
    timeout: FIRST_HYDRATION_TIMEOUT_MS,
  });
};

export const openHydratedReport = async (page: Page, url: string): Promise<void> => {
  await page.goto(url);
  await playwrightExpect(page.locator('main[data-hydrated="true"][data-route-shell="report"]')).toBeVisible({
    timeout: FIRST_HYDRATION_TIMEOUT_MS,
  });
};

export const waitForFocusedReportSettled = async (page: Page): Promise<void> => {
  await playwrightExpect(page.locator('main[data-hydrated="true"][data-route-shell="report"]')).toBeVisible({
    timeout: FIRST_HYDRATION_TIMEOUT_MS,
  });
  await playwrightExpect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  await playwrightExpect(page.locator('[data-report-complete-output]')).toBeVisible();
};

export const test = base.extend<
  { browserFailureGate: BrowserFailureGate },
  { machine: CollectedMachine; profile: Profile }
>({
  profile: ['histories', { option: true, scope: 'worker' }],
  machine: [
    async ({ profile }, use) => {
      const machine = await CollectedMachine.start(profile);
      try {
        await use(machine);
      } finally {
        await machine.dispose();
      }
    },
    { scope: 'worker', timeout: START_TIMEOUT_MS },
  ],
  baseURL: async ({ machine }, use) => {
    await use(machine.origin);
  },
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
        const madeFailureUrls = new Set<string>();
        const failedResources: Array<{ readonly message: string; readonly source: string; readonly url: string }> = [];
        const listeners: PageListeners = {
          console: (message) => {
            if (message.type() !== 'error') {
              return;
            }
            const location = message.location();
            const source = location.url ? ` at ${location.url}:${location.lineNumber}:${location.columnNumber}` : '';
            if (message.text().startsWith(FAILED_RESOURCE)) {
              failedResources.push({ message: message.text(), source, url: location.url });
              return;
            }
            failures.push(`console error${source}: ${message.text()}`);
          },
          finalize: () => {
            for (const error of failedResources) {
              if (!(madeFailureUrls.has(error.url) || scriptResponseAllowance.consumeConsole(error))) {
                failures.push(`console error${error.source}: ${error.message}`);
              }
            }
          },
          pageError: (error) => failures.push(`uncaught page error: ${error.stack ?? error.message}`),
          requestFailed: (request) => {
            if (!isCriticalRequest(request)) {
              return;
            }
            const errorText = request.failure()?.errorText ?? 'unknown transport failure';
            const observed = { errorText, pathname: requestPath(request), resourceType: request.resourceType() };
            if (!(isCancellation(request, errorText) || requestAbortAllowance.consume(observed))) {
              failures.push(`${observed.resourceType} request failed for ${observed.pathname}: ${errorText}`);
            }
          },
          response: (response) => {
            const request = response.request();
            const observed = { resourceType: request.resourceType(), status: response.status(), url: response.url() };
            if (scriptResponseAllowance.consumeResponse(observed)) {
              return;
            }
            if (observed.status < 400 || !isCriticalRequest(request)) {
              return;
            }
            if (response.headers()[MADE_FAILURE] !== undefined) {
              madeFailureUrls.add(observed.url);
              return;
            }
            failures.push(`${observed.resourceType} request returned ${observed.status} for ${requestPath(request)}`);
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
