import { readFile } from 'node:fs/promises';
import { isRecord } from '@ai-usage/report-core/datasets';
import { parseSourceControlCommandResponse } from '@ai-usage/report-core/source-control';
import type { ReportRevisionBootstrapResult, ReportUnavailableReason } from '@ai-usage/web-contract/report';
import type { APIRequestContext, Locator, Page, Request } from '@playwright/test';
import { expect, test, waitForHydratedNavigation } from './browser-test';
import {
  addUnrelatedRevisionSession,
  CONTINUITY_HOME_RECORD_ENV,
  CONTINUITY_ROOT_TITLE,
} from './campaign-continuity-fixture';
import {
  campaignLabelsFailureFulfillment,
  decodeRpcResponseBody,
  encodeRpcResponseBody,
  rpcStringFieldValues,
} from './rpc-test-transport';
import { enableOnlyCollectionSource, freezeSessionScrollCollectionSources } from './session-scroll-source-control';

const CAMPAIGN_LABELS_GLOB = '**/rpc/campaign/labelOverrides**';
const CAMPAIGN_LABELS_UNAVAILABLE = 'Saved campaign labels are unavailable. Showing derived titles.';
const BOOTSTRAP_PATH = '/rpc/report/revisionBootstrap';
const BOOTSTRAP_GLOB = '**/rpc/report/revisionBootstrap**';
const PAGE_PATH = '/rpc/session/page';
const CHILDREN_PATH = '/rpc/session/campaignChildren';
// The page shows the fixed sentence of the closed reason, never the transported message.
const FIXTURE_MESSAGE = 'Report data is unavailable.';
const INITIAL_FAILURE = 'The usage store is busy. Retry in a moment.';
const REPEATED_FAILURE = 'The usage engine has not published a report yet.';

const installBootstrapFailure = async (page: Page, failedAttempts = 1) => {
  const released = Promise.withResolvers<void>();
  const completed = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route(BOOTSTRAP_GLOB, async (route) => {
    const attempt = ++attempts;
    try {
      const response = attempt > failedAttempts ? await route.fetch() : null;
      if (attempt === 2) {
        await released.promise;
      }
      if (attempt <= failedAttempts) {
        const result: ReportRevisionBootstrapResult = {
          error: {
            message: FIXTURE_MESSAGE,
            reason: attempt === 1 ? 'store-busy' : 'no-publication',
            tag: 'RevisionUnavailable',
          },
          ok: false,
          requestFingerprint: 'report-bootstrap:v1:{}',
        };
        await route.fulfill({ body: encodeRpcResponseBody(result), contentType: 'application/json', status: 200 });
      } else {
        if (!response) {
          throw new Error('Recovered bootstrap must come from the isolated production server');
        }
        await route.fulfill({ response });
      }
    } finally {
      if (attempt === 2) {
        completed.resolve();
      }
    }
  });
  return {
    attempts: () => attempts,
    completed: completed.promise,
    release: () => released.resolve(),
  };
};

const captureRequests = (page: Page) => {
  const documents: string[] = [];
  const campaigns: string[] = [];
  const ordered: string[] = [];
  page.on('request', (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.resourceType() === 'document') {
      documents.push(request.url());
    }
    if ([PAGE_PATH, CHILDREN_PATH].includes(pathname)) {
      campaigns.push(`${request.url()} ${request.postData() ?? ''}`);
    }
    if ([BOOTSTRAP_PATH, PAGE_PATH, CHILDREN_PATH].includes(pathname)) {
      ordered.push(pathname);
    }
  });
  return { campaigns, documents, ordered };
};

const enterCampaigns = async (page: Page): Promise<void> => {
  // Sources has no report bootstrap. Its ready control proves the initial publication event was
  // consumed before Campaigns acquires a cold Query owner, so that event cannot race the Retry gesture.
  await page.goto('/sources?range=all&q=Continuity');
  await waitForHydratedNavigation(page);
  await expect(page.locator('main[data-route-shell="sources"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Detect all', exact: true })).toBeEnabled();
  await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Campaigns', exact: true }).click();
  await expect(page.locator('main[data-route-shell="campaigns"]')).toBeVisible();
  await expect(page.getByText(INITIAL_FAILURE, { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
};

const expectNoPendingRevision = (requests: ReturnType<typeof captureRequests>): void => {
  expect(requests.campaigns.filter((request) => request.includes('pending-campaigns'))).toEqual([]);
  expect(requests.documents, 'Recovery and navigation stay in the original document').toHaveLength(1);
};

test.beforeEach(async ({ request, baseURL }) => {
  await freezeSessionScrollCollectionSources(request, baseURL!);
});

test('retries an unavailable bootstrap before acquiring campaigns without reloading', async ({ page }, testInfo) => {
  const requests = captureRequests(page);
  const bootstrap = await installBootstrapFailure(page);
  try {
    await enterCampaigns(page);
    expect(bootstrap.attempts()).toBe(1);
    expect(requests.campaigns).toEqual([]);
    // Only the static pages tell campaigns that could not be read from none.
    await expect(page.getByText('No campaigns match this period and search.', { exact: false })).toBeVisible();

    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await retry.click({ timeout: 20_000 });
    await expect.poll(bootstrap.attempts).toBe(2);
    await expect(retry).toBeDisabled();
    expect(requests.campaigns).toEqual([]);
    bootstrap.release();

    await expect(page.locator('[data-campaign-card]').first()).toContainText(CONTINUITY_ROOT_TITLE);
    await expect(page.locator('[data-campaign-scroll="map"] [data-campaign-node]').first()).toBeVisible();
    await expect(retry).toHaveCount(0);
    expect(requests.ordered.slice(0, 3)).toEqual([BOOTSTRAP_PATH, BOOTSTRAP_PATH, PAGE_PATH]);
    expectNoPendingRevision(requests);
  } finally {
    bootstrap.release();
    await testInfo.attach('bootstrap-recovery-requests.json', {
      body: JSON.stringify({ attempts: bootstrap.attempts(), ...requests }, null, 2),
      contentType: 'application/json',
    });
  }
});

test('keeps a second bootstrap failure visible and prevents duplicate retries while busy', async ({ page }) => {
  const requests = captureRequests(page);
  const bootstrap = await installBootstrapFailure(page, 2);
  try {
    await enterCampaigns(page);
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    const box = await retry.boundingBox();
    if (!box) {
      throw new Error('The bootstrap Retry control must be visible');
    }
    await retry.click({ timeout: 20_000 });
    await expect.poll(bootstrap.attempts).toBe(2);
    await expect(retry).toBeDisabled();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 3 });
    // A bounded quiescence interval catches retries started by repeated gestures or automatic policies.
    await page.waitForTimeout(350);
    expect(bootstrap.attempts()).toBe(2);
    expect(requests.campaigns).toEqual([]);
    bootstrap.release();

    await expect(page.getByText(REPEATED_FAILURE, { exact: false })).toBeVisible();
    await expect(retry).toBeEnabled();
    await page.waitForTimeout(350);
    expect(bootstrap.attempts()).toBe(2);
    expect(requests.campaigns).toEqual([]);

    await retry.click({ timeout: 20_000 });
    await expect(page.locator('[data-campaign-card]').first()).toContainText(CONTINUITY_ROOT_TITLE);
    await expect(retry).toHaveCount(0);
    expect(bootstrap.attempts()).toBe(3);
    expectNoPendingRevision(requests);
  } finally {
    bootstrap.release();
  }
});

test('uses the latest filters when a delayed bootstrap retry recovers', async ({ page }) => {
  const requests = captureRequests(page);
  const bootstrap = await installBootstrapFailure(page);
  try {
    await enterCampaigns(page);
    await page.getByRole('button', { name: 'Retry', exact: true }).click({ timeout: 20_000 });
    await expect.poll(bootstrap.attempts).toBe(2);
    const breakdownReads: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/rpc/report/focusedBreakdown') {
        breakdownReads.push(request.url());
      }
    });
    const search = page.locator('[data-dashboard-filter-stack] input[role=combobox]');
    await search.fill('Continuity campaign 0159');
    await expect(page.getByRole('option', { name: 'Continuity campaign 0159' })).toBeVisible();
    // Leave the menu open past the 150 ms suggestion debounce. Enter would cancel that timer.
    await page.waitForTimeout(350);
    expect(breakdownReads).toEqual([]);
    await search.press('Enter');
    await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('Continuity campaign 0159');
    expect(requests.campaigns).toEqual([]);
    expect(breakdownReads).toEqual([]);
    bootstrap.release();

    await expect(page.locator('[data-campaign-card]')).toHaveCount(1);
    await expect(page.locator('[data-campaign-card]')).toContainText('Continuity campaign 0159');
    await expect(page.locator('[data-dashboard-filter-stack] .period summary')).toBeVisible();
    await expect(page.locator('[data-campaign-scroll="map"] [data-campaign-node]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    expect(bootstrap.attempts()).toBe(2);
    expectNoPendingRevision(requests);
  } finally {
    bootstrap.release();
  }
});

test('does not restart campaign acquisition after leaving a delayed bootstrap recovery', async ({ page }) => {
  const requests = captureRequests(page);
  const bootstrap = await installBootstrapFailure(page);
  try {
    await enterCampaigns(page);
    await page.getByRole('button', { name: 'Retry', exact: true }).click({ timeout: 20_000 });
    await expect.poll(bootstrap.attempts).toBe(2);
    await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Sync', exact: true }).click();
    await expect(page.locator('main[data-route-shell="sync"]')).toBeVisible();
    bootstrap.release();
    await bootstrap.completed;
    // Leave time for the released request and any erroneous imperative exploration refetch to settle.
    await page.waitForTimeout(350);
    await expect(page.locator('main[data-route-shell="sync"]')).toBeVisible();
    await expect(page.locator('main[data-route-shell="campaigns"]')).toHaveCount(0);
    expect(requests.campaigns).toEqual([]);
    expectNoPendingRevision(requests);
  } finally {
    bootstrap.release();
  }
});

test('shows derived campaign titles with a notice when the saved labels cannot be read', async ({ page }) => {
  // Saved labels are optional: when the server render cannot read them it hydrates none
  // (campaigns-load.test.ts) and the page requests them itself. A route cannot reach the server
  // render, so the page is entered by client navigation, where that browser request is the only one.
  let labelReads = 0;
  await page.route(CAMPAIGN_LABELS_GLOB, async (route) => {
    labelReads += 1;
    const failure = campaignLabelsFailureFulfillment();
    await route.fulfill({
      body: failure.body,
      contentType: 'application/json',
      headers: failure.headers,
      status: failure.status,
    });
  });
  await page.goto('/sources?range=all&q=Continuity');
  await waitForHydratedNavigation(page);
  await expect(page.locator('main[data-route-shell="sources"]')).toBeVisible();
  await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Campaigns', exact: true }).click();
  await expect(page.locator('main[data-route-shell="campaigns"]')).toBeVisible();

  await expect(page.getByRole('status').filter({ hasText: CAMPAIGN_LABELS_UNAVAILABLE })).toBeVisible();
  await expect(page.locator('[data-campaign-card]').first()).toContainText(CONTINUITY_ROOT_TITLE);
  expect(labelReads).toBeGreaterThan(0);
});

test('keeps a refused report bootstrap and a busy Retry on the Overview while it is asked again', async ({ page }) => {
  const bootstrap = await installBootstrapFailure(page, 2);
  try {
    await page.goto('/sources?range=all&q=Continuity');
    await waitForHydratedNavigation(page);
    await expect(page.getByRole('button', { name: 'Detect all', exact: true })).toBeEnabled();
    await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(page.locator('main[data-route-shell="report"]')).toBeVisible();
    const failure = page.locator('[data-report-refresh-error]');
    await expect(failure).toContainText(INITIAL_FAILURE);
    const retry = failure.getByRole('button', { name: 'Retry', exact: true });

    await retry.click({ timeout: 20_000 });
    await expect.poll(bootstrap.attempts).toBe(2);
    // No report is kept, yet the refusal and its Retry stay, busy, instead of "Updating report…".
    await expect(failure).toContainText(INITIAL_FAILURE);
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
    await retry.click({ force: true });
    await retry.click({ force: true });
    // A bounded quiescence interval catches retries started by repeated gestures.
    await page.waitForTimeout(350);
    expect(bootstrap.attempts()).toBe(2);
    bootstrap.release();

    await expect(failure).toContainText(REPEATED_FAILURE);
    await expect(retry).not.toHaveAttribute('aria-disabled', 'true');
    await retry.click();
    await expect(page.getByRole('heading', { level: 2, name: 'Executive overview', exact: true })).toBeVisible();
    await expect(failure).toHaveCount(0);
    expect(bootstrap.attempts()).toBe(3);
  } finally {
    bootstrap.release();
  }
});

const installSwitchableBootstrap = async (page: Page) => {
  let mode: 'fail' | 'hold' | 'pass' = 'pass';
  let heldRequests = 0;
  const released = Promise.withResolvers<void>();
  await page.route(BOOTSTRAP_GLOB, async (route) => {
    if (mode === 'fail') {
      const result: ReportRevisionBootstrapResult = {
        error: { message: FIXTURE_MESSAGE, reason: 'store-busy', tag: 'RevisionUnavailable' },
        ok: false,
        requestFingerprint: 'report-bootstrap:v1:{}',
      };
      await route.fulfill({ body: encodeRpcResponseBody(result), contentType: 'application/json', status: 200 });
      return;
    }
    if (mode === 'hold') {
      heldRequests += 1;
      const response = await route.fetch();
      await released.promise;
      await route.fulfill({ response });
      return;
    }
    await route.fulfill({ response: await route.fetch() });
  });
  return {
    failRequests: () => {
      mode = 'fail';
    },
    heldRequests: () => heldRequests,
    holdRequests: () => {
      mode = 'hold';
    },
    release: () => released.resolve(),
  };
};

test('starts no further request when the Retry of a kept report is activated again', async ({ page }) => {
  const bootstrap = await installSwitchableBootstrap(page);
  const startedAt = Date.now();
  try {
    await page.clock.setFixedTime(new Date(startedAt));
    await page.goto('/sources?range=all&q=Continuity');
    await waitForHydratedNavigation(page);
    await expect(page.getByRole('button', { name: 'Detect all', exact: true })).toBeEnabled();
    await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Overview', exact: true }).click();
    const overview = page.getByRole('heading', { level: 2, name: 'Executive overview', exact: true });
    await expect(overview).toBeVisible();

    // A stale bootstrap asks again when the page regains focus; that refresh fails.
    bootstrap.failRequests();
    await page.clock.setFixedTime(new Date(startedAt + 60_000));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    const failure = page.locator('[data-report-refresh-error]');
    await expect(failure).toContainText(INITIAL_FAILURE);
    await expect(overview).toBeVisible();

    bootstrap.holdRequests();
    const retry = failure.getByRole('button', { name: 'Retry', exact: true });
    await retry.click();
    await expect.poll(bootstrap.heldRequests).toBeGreaterThan(0);
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    // A bounded quiescence interval lets the first activation's requests start.
    await page.waitForTimeout(350);
    const firstRetryRequests = bootstrap.heldRequests();
    await retry.click({ force: true });
    await retry.click({ force: true });
    await retry.click({ force: true });
    // The same interval catches requests started by the repeated activations.
    await page.waitForTimeout(350);
    expect(bootstrap.heldRequests()).toBe(firstRetryRequests);
    bootstrap.release();

    // The held bootstrap answers: the Retry succeeded, so its refusal is gone.
    await expect(failure).toHaveCount(0);
    await expect(overview).toBeVisible();
    expect(bootstrap.heldRequests()).toBe(firstRetryRequests);
  } finally {
    bootstrap.release();
  }
});

const STORE_CORRUPT = 'The usage store could not be read safely.';
// The Work page's link to its sessions list; the arrow after its name is hidden from assistive technology.
const SESSION_INTAKE = /^Session intake/;

const revisionOfServedBootstrap = (body: string): string | null => {
  const served = decodeRpcResponseBody(body);
  if (typeof served !== 'object' || served === null || !('manifest' in served)) {
    return null;
  }
  const { manifest } = served;
  return typeof manifest === 'object' &&
    manifest !== null &&
    'revision' in manifest &&
    typeof manifest.revision === 'string'
    ? manifest.revision
    : null;
};

/**
 * Bootstrap answers the test sets step by step; a held request waits for `release` before it answers.
 * A transport failure ends the request without a response, as a network failure does; the browser
 * failure gate must allow it.
 */
const installSteppedBootstrap = async (page: Page) => {
  let answer:
    | { readonly kind: 'pass' }
    | { readonly kind: 'refuse'; readonly reason: ReportUnavailableReason }
    | { readonly kind: 'transport' } = {
    kind: 'pass',
  };
  let gate: PromiseWithResolvers<void> | null = null;
  let started = 0;
  let servedRevision: string | null = null;
  const aborted: string[] = [];
  const unanswered: string[] = [];
  const failedByTest = new WeakSet<Request>();
  page.on('requestfailed', (request) => {
    if (new URL(request.url()).pathname === BOOTSTRAP_PATH && !failedByTest.has(request)) {
      aborted.push(request.failure()?.errorText ?? 'failed');
    }
  });
  await page.route(BOOTSTRAP_GLOB, async (route) => {
    started += 1;
    await gate?.promise;
    const current = answer;
    try {
      if (current.kind === 'transport') {
        failedByTest.add(route.request());
        await route.abort('aborted');
        return;
      }
      if (current.kind === 'refuse') {
        const result: ReportRevisionBootstrapResult = {
          error: { message: FIXTURE_MESSAGE, reason: current.reason, tag: 'RevisionUnavailable' },
          ok: false,
          requestFingerprint: 'report-bootstrap:v1:{}',
        };
        await route.fulfill({ body: encodeRpcResponseBody(result), contentType: 'application/json', status: 200 });
        return;
      }
      const response = await route.fetch();
      const body = await response.text();
      servedRevision = revisionOfServedBootstrap(body);
      await route.fulfill({ body, contentType: 'application/json', status: response.status() });
    } catch (cause) {
      // A request the page cancelled while it was held can no longer be answered.
      unanswered.push(cause instanceof Error ? cause.message : String(cause));
    }
  });
  return {
    aborted: () => [...aborted, ...unanswered],
    failTransport: () => {
      answer = { kind: 'transport' };
    },
    hold: () => {
      gate = Promise.withResolvers<void>();
    },
    pass: () => {
      answer = { kind: 'pass' };
    },
    refuse: (reason: ReportUnavailableReason) => {
      answer = { kind: 'refuse', reason };
    },
    release: () => {
      gate?.resolve();
      gate = null;
    },
    servedRevision: () => servedRevision,
    started: () => started,
  };
};

const FOCUSED_READ_GLOBS = ['**/rpc/report/focusedOverview**', '**/rpc/report/focusedBreakdown**'] as const;
const DESTINATION_FAILURE = 'The focused report read failed in this test.';
const TRANSPORT_FAILURE = 'Failed to fetch';
const STORE_NEWER = 'The usage store was written by a newer version of ai-usage.';
const FILTER_INPUT = 'Filter sessions by title, project, model, provider, or harness';

/**
 * The focused reads of a report destination (its Overview and its breakdown), answered by the server or
 * refused as a failed query of the exact revision they asked; a held read waits for `release`.
 */
const installSteppedDestinationReads = async (page: Page) => {
  let failing = false;
  let gate: PromiseWithResolvers<void> | null = null;
  let started = 0;
  for (const glob of FOCUSED_READ_GLOBS) {
    await page.route(glob, async (route) => {
      started += 1;
      await gate?.promise;
      const refuse = failing;
      try {
        const response = await route.fetch();
        if (!refuse) {
          await route.fulfill({ response });
          return;
        }
        const body = await response.text();
        const revision = rpcStringFieldValues(body, 'revision')[0];
        const requestFingerprint = rpcStringFieldValues(body, 'requestFingerprint')[0];
        await route.fulfill({
          body: encodeRpcResponseBody({
            error: { message: DESTINATION_FAILURE, revision, tag: 'QueryFailed' },
            ok: false,
            requestFingerprint,
            revision,
          }),
          contentType: 'application/json',
          status: 200,
        });
      } catch {
        // A read the page cancelled while it was held can no longer be answered.
      }
    });
  }
  return {
    fail: () => {
      failing = true;
    },
    hold: () => {
      gate = Promise.withResolvers<void>();
    },
    pass: () => {
      failing = false;
    },
    release: () => {
      gate?.resolve();
      gate = null;
    },
    started: () => started,
  };
};

/**
 * Has the engine publish a new revision from one session outside every Continuity scope, so the
 * Continuity journeys of this configuration are unchanged. The page learns of it from its
 * source-control stream and invalidates its current report queries.
 */
const publishUnrelatedRevision = async (request: APIRequestContext, baseURL: string, id: string): Promise<void> => {
  const recordPath = process.env[CONTINUITY_HOME_RECORD_ENV];
  if (!recordPath) {
    throw new Error('The continuity configuration must identify its isolated home');
  }
  const record: unknown = JSON.parse(await readFile(recordPath, 'utf8'));
  if (!(isRecord(record) && typeof record.home === 'string')) {
    throw new Error('Invalid isolated continuity home record');
  }
  await addUnrelatedRevisionSession(record.home, id);
  await enableOnlyCollectionSource(request, baseURL, 'codex.sessions');
  const response = await request.post('/api/source-control/command', {
    data: { command: 'run-now', sourceId: 'codex.sessions' },
    headers: { origin: baseURL },
  });
  expect(parseSourceControlCommandResponse(await response.json()).ok).toBe(true);
};

const FIRST_RETRY_MARK = 'data-test-first-retry';

/** Marks the Retry element now in the page, so later steps can tell it from a newly mounted one. */
const markRetry = async (retry: Locator): Promise<void> => {
  await retry.evaluate((element, mark) => {
    for (const marked of document.querySelectorAll(`[${mark}]`)) {
      marked.removeAttribute(mark);
    }
    element.setAttribute(mark, '');
  }, FIRST_RETRY_MARK);
};

/** The one refusal region holds the marked Retry element, and keyboard focus is on it. */
const expectMarkedRetryFocused = async (page: Page, refusals: Locator): Promise<void> => {
  await expect(refusals.locator(`[${FIRST_RETRY_MARK}]`)).toHaveCount(1);
  expect(await page.evaluate((mark) => document.activeElement?.hasAttribute(mark) === true, FIRST_RETRY_MARK)).toBe(
    true,
  );
};

test('shows one refusal of a kept report, keeps it through a held Retry and clears it when the Retry succeeds', async ({
  baseURL,
  browserFailureGate,
  page,
  request,
}, testInfo) => {
  const bootstrap = await installSteppedBootstrap(page);
  const destination = await installSteppedDestinationReads(page);
  const startedAt = Date.now();
  let now = startedAt;
  // The bootstrap goes stale and the page asks it again when it becomes visible.
  const refreshStaleBootstrap = async (): Promise<void> => {
    now += 60_000;
    await page.clock.setFixedTime(new Date(now));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  };
  try {
    // 1. A report is shown.
    await page.clock.setFixedTime(new Date(startedAt));
    await page.goto('/sources?range=all&q=Continuity');
    await waitForHydratedNavigation(page);
    await expect(page.getByRole('button', { name: 'Detect all', exact: true })).toBeEnabled();
    await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Overview', exact: true }).click();
    const overview = page.getByRole('heading', { level: 2, name: 'Executive overview', exact: true });
    await expect(overview).toBeVisible();
    const refusals = page.locator('[data-report-refresh-error]');
    const retries = page.getByRole('button', { name: 'Retry', exact: true });
    const refreshPending = page.locator('[data-report-refresh-pending]');
    const overviewTab = page
      .locator('[data-app-navigation="desktop"]')
      .getByRole('link', { name: 'Overview', exact: true });
    await expect(refusals).toHaveCount(0);
    // The pointer leaves the navigation: hovering a report tab prefetches it, which asks the bootstrap.
    await page.locator('[data-overview-headline]').hover();

    // 2. Its refresh is refused: the report stays beside one refusal with one Retry that names the reason.
    bootstrap.refuse('store-busy');
    await refreshStaleBootstrap();
    await expect(refusals).toHaveCount(1);
    await expect(refusals).toContainText(INITIAL_FAILURE);
    await expect(retries).toHaveCount(1);
    await expect(overview).toBeVisible();
    await markRetry(retries);

    // 3. A held Retry keeps the refusal and a busy, focused Retry, with one bootstrap request in flight:
    // the hover prefetch of the Overview tab asks the bootstrap first, and Retry joins that request.
    bootstrap.refuse('store-corrupt');
    bootstrap.hold();
    const requestsBeforeRetry = bootstrap.started();
    await overviewTab.hover();
    await expect.poll(bootstrap.started).toBe(requestsBeforeRetry + 1);
    await retries.click();
    // A bounded quiescence interval lets any request of this activation start.
    await page.waitForTimeout(350);
    expect(bootstrap.started()).toBe(requestsBeforeRetry + 1);
    expect(bootstrap.aborted()).toEqual([]);
    await expect(refusals).toHaveCount(1);
    await expect(refusals).toContainText(INITIAL_FAILURE);
    await expect(retries).toHaveCount(1);
    await expect(retries).toHaveAttribute('aria-busy', 'true');
    await expect(retries).toBeFocused();

    // 4. The retry is refused with another reason: the one refusal names it.
    bootstrap.release();
    await expect(refusals).toContainText(STORE_CORRUPT);
    await expect(refusals).toHaveCount(1);
    await expect(retries).toHaveCount(1);
    await expect(retries).toHaveAttribute('aria-busy', 'false');
    await expect(retries).toBeFocused();
    await expectMarkedRetryFocused(page, refusals);
    await expect(overview).toBeVisible();

    // 4b. The reader opens another report destination, and the bootstrap it asks fails in transport,
    // not as a typed refusal: the destination cannot be read, so no breakdown appears, and the one
    // region now shows that failure. Only the destination's follow-up of the owner's recovery can
    // read it in step 5.
    const analysisTab = page
      .locator('[data-app-navigation="desktop"]')
      .getByRole('link', { name: 'Analysis', exact: true });
    const breakdownPanels = page.locator('[data-breakdown-panel]');
    bootstrap.failTransport();
    bootstrap.hold();
    const requestsBeforeAnalysis = bootstrap.started();
    await analysisTab.click();
    await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('models');
    await expect.poll(bootstrap.started).toBe(requestsBeforeAnalysis + 1);
    // A bounded quiescence interval lets every reader of this navigation join that one request.
    await page.waitForTimeout(350);
    expect(bootstrap.started()).toBe(requestsBeforeAnalysis + 1);
    const releaseTransportAbort = browserFailureGate.allowRequestAbortOnce({
      pathname: BOOTSTRAP_PATH,
      resourceType: 'fetch',
    });
    try {
      bootstrap.release();
      await expect(refusals).not.toContainText(STORE_CORRUPT);
      // The same interval lets the destination's failed read settle into the page.
      await page.waitForTimeout(350);
    } finally {
      releaseTransportAbort();
    }
    await expect(refusals).toHaveCount(1);
    await expect(refusals).not.toContainText(STORE_CORRUPT);
    await expect(refusals).toContainText(TRANSPORT_FAILURE);
    await expect(retries).toHaveCount(1);
    await expect(breakdownPanels).toHaveCount(0);
    // The region that named the earlier refusal names this one: the same element, not a second region.
    await expect(refusals.locator(`[${FIRST_RETRY_MARK}]`)).toHaveCount(1);

    // 5. The Retry succeeds with nothing else asking: it sends exactly one bootstrap request, then no
    // refusal is left anywhere and the destination the reader opened is read at the revision just served.
    await refusals.hover();
    bootstrap.pass();
    bootstrap.hold();
    const requestsBeforeSuccess = bootstrap.started();
    await retries.click();
    // The same interval lets any further request of this activation start.
    await page.waitForTimeout(350);
    expect(bootstrap.started()).toBe(requestsBeforeSuccess + 1);
    await expect(refusals).toHaveCount(1);
    await expect(retries).toHaveAttribute('aria-busy', 'true');
    bootstrap.release();
    await expect(refusals).toHaveCount(0);
    await expect(retries).toHaveCount(0);
    await expect(breakdownPanels.first()).toBeVisible();
    expect(bootstrap.servedRevision()).not.toBeNull();
    await expect(page.getByRole('region', { name: 'Report freshness' })).toHaveAttribute(
      'data-freshness-revision',
      bootstrap.servedRevision() ?? '',
    );
    // The destination follows the answered bootstrap without asking it again.
    expect(bootstrap.started()).toBe(requestsBeforeSuccess + 1);
    expect(bootstrap.aborted()).toEqual([]);

    // a. A filter change makes the destination's own read fail while the bootstrap is fine: one region
    // names that failure, and the reader moves keyboard focus to its Retry.
    await page.locator('main h1').hover();
    destination.fail();
    const filter = page.getByRole('combobox', { name: FILTER_INPUT, exact: true });
    await filter.fill('Continuity campaign 0001');
    await filter.press('Enter');
    await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('Continuity campaign 0001');
    await expect(refusals).toHaveCount(1);
    await expect(refusals).toContainText(DESTINATION_FAILURE);
    await expect(retries).toHaveCount(1);
    await retries.focus();
    await markRetry(retries);
    await expectMarkedRetryFocused(page, refusals);

    for (const bootstrapFailure of ['refused', 'transport'] as const) {
      // b. The destination's Retry is held; the bootstrap then fails. The one region, the same element,
      // names the bootstrap's failure, and its Retry keeps focus.
      destination.hold();
      const readsBeforeRetry = destination.started();
      await page.keyboard.press('Enter');
      await expect.poll(destination.started).toBeGreaterThan(readsBeforeRetry);
      await expect(retries).toHaveAttribute('aria-busy', 'true');
      await expectMarkedRetryFocused(page, refusals);
      // The region speaks for the surface: no status says the report is updating beside the failure.
      await expect(refreshPending).toHaveCount(0);
      const bootstrapFailureText = bootstrapFailure === 'refused' ? STORE_NEWER : TRANSPORT_FAILURE;
      if (bootstrapFailure === 'refused') {
        bootstrap.refuse('store-newer');
        await refreshStaleBootstrap();
        await expect(refusals).toContainText(bootstrapFailureText);
      } else {
        bootstrap.failTransport();
        const releaseBootstrapAbort = browserFailureGate.allowRequestAbortOnce({
          pathname: BOOTSTRAP_PATH,
          resourceType: 'fetch',
        });
        try {
          await refreshStaleBootstrap();
          await expect(refusals).toContainText(bootstrapFailureText);
          // A bounded interval lets the failed request settle into the page.
          await page.waitForTimeout(350);
        } finally {
          releaseBootstrapAbort();
        }
      }
      await expect(refusals).toHaveCount(1);
      await expect(refusals).not.toContainText(DESTINATION_FAILURE);
      await expect(retries).toHaveCount(1);
      await expectMarkedRetryFocused(page, refusals);
      await expect(refreshPending).toHaveCount(0);
      // The destination's held read fails again; the bootstrap's failure stays the one named.
      destination.release();
      await expect(retries).toHaveAttribute('aria-busy', 'false');
      await expect(refusals).toContainText(bootstrapFailureText);
      await expectMarkedRetryFocused(page, refusals);

      // c. The bootstrap's Retry succeeds while the destination's read still fails: the same element now
      // names the destination's failure, and its Retry keeps focus.
      bootstrap.pass();
      await page.keyboard.press('Enter');
      await expect(refusals).toContainText(DESTINATION_FAILURE);
      await expect(refusals).toHaveCount(1);
      await expect(retries).toHaveAttribute('aria-busy', 'false');
      await expectMarkedRetryFocused(page, refusals);
    }

    // d. The destination's Retry succeeds: no region is left, and focus goes to the report results the
    // reader recovered, as a recovered region takes back the focus its Retry held.
    destination.pass();
    await page.keyboard.press('Enter');
    await expect(refusals).toHaveCount(0);
    await expect(retries).toHaveCount(0);
    await expect(breakdownPanels.first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Report results', exact: true })).toBeFocused();

    // e. A refusal is shown and a hover prefetch of the bootstrap is held in flight; Retry joins it. A
    // publication then cancels that request and asks again: Retry stays busy until that second request
    // answers.
    bootstrap.refuse('store-busy');
    await refreshStaleBootstrap();
    await expect(refusals).toContainText(INITIAL_FAILURE);
    bootstrap.refuse('no-publication');
    bootstrap.hold();
    const requestsBeforePrefetch = bootstrap.started();
    const abortedBeforePublication = bootstrap.aborted().length;
    await overviewTab.hover();
    await expect.poll(bootstrap.started).toBe(requestsBeforePrefetch + 1);
    await retries.focus();
    await page.keyboard.press('Enter');
    // A bounded quiescence interval lets any request of this activation start.
    await page.waitForTimeout(350);
    expect(bootstrap.started()).toBe(requestsBeforePrefetch + 1);
    await expect(retries).toHaveAttribute('aria-busy', 'true');
    const releaseCancelledRequest = browserFailureGate.allowRequestAbortOnce({
      pathname: BOOTSTRAP_PATH,
      resourceType: 'fetch',
    });
    try {
      await publishUnrelatedRevision(
        request,
        baseURL!,
        `recovery-publication-${testInfo.repeatEachIndex}-${testInfo.retry}`,
      );
      await expect.poll(bootstrap.started).toBe(requestsBeforePrefetch + 2);
      await expect.poll(() => bootstrap.aborted().length).toBeGreaterThan(abortedBeforePublication);
      // The same interval lets the settled join reach the page.
      await page.waitForTimeout(350);
      await expect(retries).toHaveAttribute('aria-busy', 'true');
      await expect(retries).toHaveAttribute('aria-disabled', 'true');
      await expect(retries).toBeFocused();
      bootstrap.release();
      await expect(refusals).toContainText(REPEATED_FAILURE);
      await expect(retries).toHaveAttribute('aria-busy', 'false');
      await expect(retries).toHaveAttribute('aria-disabled', 'false');
    } finally {
      releaseCancelledRequest();
    }
  } finally {
    bootstrap.release();
    destination.release();
  }
});

test('keeps the latest bootstrap refusal of the Work sessions list through a held Retry and clears it when a Retry succeeds', async ({
  page,
}) => {
  const bootstrap = await installSteppedBootstrap(page);
  try {
    // Entered by client navigation, so the browser's own bootstrap read is the first one: no server
    // render has read it, and the list has nothing to keep while it is refused.
    bootstrap.refuse('store-busy');
    await page.goto('/sources?range=all&q=Continuity');
    await waitForHydratedNavigation(page);
    await expect(page.getByRole('button', { name: 'Detect all', exact: true })).toBeEnabled();
    await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Work', exact: true }).click();
    await page.getByRole('link', { name: SESSION_INTAKE }).first().click();
    const main = page.locator('main[data-route-shell="work"]');
    await expect(main).toBeVisible();
    const served = main.locator('details[data-work-served-roots]');
    await served.locator('> summary').click();
    const alerts = served.getByRole('alert');
    const retry = served.getByRole('button', { name: 'Retry stored observations', exact: true });

    // 1. The bootstrap is refused: the list names the reason beside its Retry.
    await expect(alerts).toHaveCount(1);
    await expect(alerts).toContainText(INITIAL_FAILURE);

    // 2. A held Retry keeps that refusal and its focused Retry while it asks again. It asks the
    // bootstrap once and reads no session page: without a bootstrap there is no revision to read.
    let sessionPageReads = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === PAGE_PATH) {
        sessionPageReads += 1;
      }
    });
    bootstrap.refuse('store-corrupt');
    bootstrap.hold();
    const requestsBeforeRetry = bootstrap.started();
    await retry.click();
    await expect.poll(bootstrap.started).toBe(requestsBeforeRetry + 1);
    // A bounded quiescence interval lets the pending Retry settle into the page.
    await page.waitForTimeout(350);
    expect(bootstrap.started()).toBe(requestsBeforeRetry + 1);
    expect(sessionPageReads).toBe(0);
    await expect(alerts).toHaveCount(1);
    await expect(alerts).toContainText(INITIAL_FAILURE);
    await expect(retry).toBeFocused();

    // 3. The Retry is refused with another reason: the one alert names it, and Retry keeps focus.
    bootstrap.release();
    await expect(alerts).toContainText(STORE_CORRUPT);
    await expect(alerts).toHaveCount(1);
    await expect(retry).toBeFocused();
    expect(bootstrap.started()).toBe(requestsBeforeRetry + 1);
    expect(sessionPageReads).toBe(0);

    // 4. A Retry succeeds: no alert is left, and the served session roots are listed.
    bootstrap.pass();
    await retry.click();
    await expect(alerts).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(served.locator('> summary')).not.toContainText('of unknown loaded');
  } finally {
    bootstrap.release();
  }
});

const SESSION_PAGE_GLOB = '**/rpc/session/page**';
const SESSION_PAGE_FAILURE = 'The session page read failed in this test.';

/**
 * The browser's session page reads, answered by the server or refused as a failed query of the exact
 * revision and request they asked; a held read waits for `release`.
 */
const installSteppedSessionPages = async (page: Page) => {
  let failing = false;
  let gate: PromiseWithResolvers<void> | null = null;
  let started = 0;
  await page.route(SESSION_PAGE_GLOB, async (route) => {
    started += 1;
    await gate?.promise;
    const refuse = failing;
    try {
      const response = await route.fetch();
      if (!refuse) {
        await route.fulfill({ response });
        return;
      }
      const body = await response.text();
      const revision = rpcStringFieldValues(body, 'revision')[0];
      const requestFingerprint = rpcStringFieldValues(body, 'requestFingerprint')[0];
      await route.fulfill({
        body: encodeRpcResponseBody({
          error: { message: SESSION_PAGE_FAILURE, revision, tag: 'QueryFailed' },
          ok: false,
          requestFingerprint,
          revision,
        }),
        contentType: 'application/json',
        status: 200,
      });
    } catch {
      // A read the page cancelled while it was held can no longer be answered.
    }
  });
  return {
    fail: () => {
      failing = true;
    },
    hold: () => {
      gate = Promise.withResolvers<void>();
    },
    pass: () => {
      failing = false;
    },
    release: () => {
      gate?.resolve();
      gate = null;
    },
    started: () => started,
  };
};

test('keeps a refused Work sessions read and its focused Retry through a held Retry, then lists the sessions', async ({
  page,
}) => {
  const sessionPages = await installSteppedSessionPages(page);
  try {
    // Entered by client navigation, so the browser's own sessions read is the first one: no server
    // render has read it, and the list has nothing to keep while it is refused.
    sessionPages.fail();
    await page.goto('/sources?range=all&q=Continuity');
    await waitForHydratedNavigation(page);
    await expect(page.getByRole('button', { name: 'Detect all', exact: true })).toBeEnabled();
    await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Work', exact: true }).click();
    await page.getByRole('link', { name: SESSION_INTAKE }).first().click();
    const main = page.locator('main[data-route-shell="work"]');
    await expect(main).toBeVisible();
    const served = main.locator('details[data-work-served-roots]');
    await served.locator('> summary').click();
    const alerts = served.getByRole('alert');
    const retry = served.getByRole('button', { name: 'Retry stored observations', exact: true });

    // 1. The sessions read is refused: the list is unavailable beside its Retry.
    await expect(alerts).toHaveCount(1);
    await expect(alerts).toContainText('Session observations are unavailable');

    // 2. A held Retry that will answer: the refusal, its region and its focused Retry stay while it asks.
    sessionPages.pass();
    sessionPages.hold();
    const readsBeforeRetry = sessionPages.started();
    await markRetry(retry);
    await retry.click();
    await expect.poll(sessionPages.started).toBeGreaterThan(readsBeforeRetry);
    // A bounded quiescence interval lets the pending Retry settle into the page.
    await page.waitForTimeout(350);
    await expect(alerts).toHaveCount(1);
    await expectMarkedRetryFocused(page, served);

    // 3. The Retry answers: no alert is left, and the served session roots are listed.
    sessionPages.release();
    await expect(alerts).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(served.locator('> summary')).not.toContainText('of unknown loaded');
  } finally {
    sessionPages.release();
  }
});
