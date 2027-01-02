import { parseSessionQueryRequest, type SessionQueryRequest } from '@ai-usage/report-core/session-query';
import type { Locator, Page, Request } from '@playwright/test';
import { pathOf, textsOf } from './api';
import { expect, test, waitForHydratedNavigation } from './browser-test';
import { PRIVATE_DIAGNOSTIC } from './clients/said';
import { freezeSessionScrollCollectionSources } from './collection-sources';
import { DANGEROUS_URL, PRIVATE_CREDENTIAL, PRIVATE_PROMPT } from './histories';
import { keepAnswers, traceRequests } from './request-trace';

test.use({ profile: 'many-sessions' });

const OPEN_SESSION_PATTERN = /^Open session/;
const ROUNDS_TAB_PATTERN = /^Rounds/;
const EXPAND_CAMPAIGN_PATTERN = /^Expand sessions for/;
/** What Campaigns may read of the report: its bootstrap, and the activity of the shell. */
const CAMPAIGNS_REPORT_READS: ReadonlySet<string> = new Set(['report/activityRange', 'report/revisionBootstrap']);

const scrollThroughBoundary = async (page: Page, surface: Locator): Promise<void> => {
  const box = await surface.boundingBox();
  if (!box) {
    throw new Error('The campaign viewport must be visible');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(150, box.height / 2));
  await page.mouse.wheel(0, 10_000);
};

const SECRET_SENTINELS = [PRIVATE_CREDENTIAL, DANGEROUS_URL, PRIVATE_PROMPT, PRIVATE_DIAGNOSTIC];

test('serves and pages bounded campaigns from the production SQLite revision', async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  await freezeSessionScrollCollectionSources(request, baseURL!);
  const trace = traceRequests(page);
  const answers = keepAnswers(page);
  const startedAt = performance.now();
  const response = await page.goto('/campaigns?range=all');
  expect(response?.ok()).toBe(true);
  await waitForHydratedNavigation(page);
  await expect(page.getByRole('heading', { name: 'Campaigns', exact: true })).toBeVisible();
  await expect(page.locator('[data-campaign-list]')).toContainText('40 of');
  expect(await page.locator('[data-campaign-card]').count()).toBeLessThan(40);
  await expect(page.locator('[data-campaign-node]')).toHaveCount(1);
  const initialMs = performance.now() - startedAt;
  await expect(page.locator('[data-campaign-map]')).toBeVisible();
  await expect(page.getByText('Synthetic demonstration')).toHaveCount(0);
  const main = page.locator('main[data-route-shell="campaigns"]');
  const revision = await main.getAttribute('data-report-revision');
  expect(revision).toBeTruthy();
  await expect(page.locator('[data-map-revision]')).toHaveAttribute('data-map-revision', revision!);

  const nextPageResponse = page.waitForResponse(
    (candidate) => new URL(candidate.url()).pathname === pathOf('session/page'),
  );
  await scrollThroughBoundary(page, page.locator('[data-campaign-list]'));
  const body = await (await nextPageResponse).text();
  expect(new Set(textsOf(body, 'revision'))).toEqual(new Set([revision]));
  expect(new TextEncoder().encode(body).byteLength).toBeLessThan(2 * 1024 * 1024);
  await expect(page.locator('[data-campaign-list]')).toContainText('80 of');
  expect(await page.locator('[data-campaign-card]').count()).toBeLessThan(40);
  await expect(page.locator('[data-campaign-node]')).toHaveCount(1);

  const told = [await page.content(), ...(await answers.all())].join('\n');
  for (const secret of SECRET_SENTINELS) {
    expect(told).not.toContain(secret);
  }
  const asked = trace.records().map(({ operation }) => operation);
  const reportCalls = asked.filter((operation) => operation.startsWith('report/'));
  expect(reportCalls.filter((operation) => !CAMPAIGNS_REPORT_READS.has(operation))).toEqual([]);
  const observation = {
    acquiredCampaigns: 80,
    mountedCampaignCards: await page.locator('[data-campaign-card]').count(),
    initialMapNodes: 1,
    initialMs: Math.round(initialMs),
    nextPageBytes: new TextEncoder().encode(body).byteLength,
    requests: trace.counts(),
  };
  await testInfo.attach('campaign-query-measurements', {
    body: JSON.stringify(observation, null, 2),
    contentType: 'application/json',
  });
  process.stdout.write(`${JSON.stringify({ type: 'campaign-query-measurements', ...observation })}\n`);
  await page.setViewportSize({ width: 390, height: 900 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  trace.dispose();
});

test('a search without a match says so, and that nothing follows', async ({ page }) => {
  await page.goto('/campaigns?range=all&q=no-session-has-this');
  await expect(page.getByText('No campaigns match this period and search.')).toBeVisible();
  await expect(page.getByText('End of results')).toBeVisible();
  await expect(page.getByText('Loading campaign')).toHaveCount(0);
});

test('opens the canonical child details from a production campaign without losing its revision', async ({
  page,
  request,
  baseURL,
}) => {
  await freezeSessionScrollCollectionSources(request, baseURL!);
  const answers = keepAnswers(page);
  await page.goto('/campaigns?range=all&q=Implement%20fixture%20root');
  await waitForHydratedNavigation(page);
  await expect(page.locator('[data-campaign-node]')).toHaveCount(2);
  const told = [await page.content(), ...(await answers.all())].join('\n');
  for (const secret of SECRET_SENTINELS) {
    expect(told).not.toContain(secret);
  }
  await expect(page.locator('[data-campaign-node][data-depth="1"]')).toHaveCount(1);
  const revision = await page.locator('[data-map-revision]').getAttribute('data-map-revision');
  const child = page
    .locator('[data-campaign-node][data-depth="1"]')
    .getByRole('button', { name: OPEN_SESSION_PATTERN });
  const detailsResponse = page.waitForResponse(
    (candidate) => new URL(candidate.url()).pathname === pathOf('session/detail'),
  );
  await child.click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('tab', { name: ROUNDS_TAB_PATTERN })).toHaveAttribute('aria-selected', 'true');
  const details = await (await detailsResponse).text();
  expect(new Set(textsOf(details, 'revision'))).toEqual(new Set([revision]));
  await expect(drawer).toContainText('Implement fixture child');
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(child).toBeFocused();
});

test('retains the visible campaign on a mismatched response and recovers through Retry', async ({
  page,
  request,
  baseURL,
}) => {
  await freezeSessionScrollCollectionSources(request, baseURL!);
  await page.goto('/campaigns?range=all');
  await waitForHydratedNavigation(page);
  const revision = await page.locator('[data-map-revision]').getAttribute('data-map-revision');
  await page.route(`**${pathOf('session/page')}`, async (route) => {
    const response = await route.fetch();
    const decoded = JSON.parse(await response.text());
    if (!(typeof decoded === 'object' && decoded !== null && 'revision' in decoded)) {
      throw new Error('The real Session response must expose its exact revision');
    }
    await route.fulfill({ response, body: JSON.stringify({ ...decoded, revision: 'mismatched-revision' }) });
  });
  await page.locator('[data-dashboard-filter-stack] input[role=combobox]').fill('Implement fixture root');
  await page.keyboard.press('Enter');
  await expect(
    page.getByText('session query server result has a mismatched revision or request fingerprint', { exact: false }),
  ).toBeVisible();
  await expect(page.getByText('Showing last loaded campaigns.', { exact: false })).toBeVisible();
  await expect(page.locator('[data-campaign-list]')).toContainText('40 of');
  await expect(page.locator('[data-map-revision]')).toHaveAttribute('data-map-revision', revision!);
  await page.unroute(`**${pathOf('session/page')}`);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('[data-campaign-card]')).toHaveCount(1);
  await expect(page.locator('[data-campaign-node]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-map-revision]')).toHaveAttribute('data-map-revision', revision!);
});

test('serves bounded project chronology without fetching every campaign hierarchy', async ({
  page,
  request,
  baseURL,
}) => {
  await freezeSessionScrollCollectionSources(request, baseURL!);
  const trace = traceRequests(page);
  await page.goto('/campaigns?range=all&campaignView=timeline');
  await waitForHydratedNavigation(page);
  await expect(page.getByText('40 of', { exact: false })).toBeVisible();
  expect(await page.locator('[data-timeline-campaign]').count()).toBeLessThan(40);
  await expect(page.locator('[data-timeline-session]')).toHaveCount(1);
  // Only the campaign that is open from the start is asked for its hierarchy.
  expect(trace.counts().operations['session/campaignChildren']).toBe(1);
  const nextCampaign = page.locator('[data-timeline-campaign]').nth(1);
  const key = await nextCampaign.getAttribute('data-campaign-key');
  const response = page.waitForResponse(
    (candidate) => new URL(candidate.url()).pathname === pathOf('session/campaignChildren'),
  );
  await nextCampaign.getByRole('button', { name: EXPAND_CAMPAIGN_PATTERN }).click();
  const body = await (await response).text();
  const revision = await page.locator('main[data-route-shell="campaigns"]').getAttribute('data-report-revision');
  expect(new Set(textsOf(body, 'revision'))).toEqual(new Set([revision]));
  await expect.poll(() => new URL(page.url()).searchParams.get('selectedCampaign')).toBe(key);
  await expect(page.locator('[data-timeline-session]')).toHaveCount(1);
  expect(trace.counts().operations['session/campaignChildren']).toBe(2);
  expect(trace.counts().operations['session/page']).toBe(1);

  const session = page.locator('[data-timeline-session]').getByRole('button', { name: OPEN_SESSION_PATTERN });
  const detailResponse = page.waitForResponse(
    (candidate) => new URL(candidate.url()).pathname === pathOf('session/detail'),
  );
  await session.click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('tab', { name: ROUNDS_TAB_PATTERN })).toHaveAttribute('aria-selected', 'true');
  const detail = await (await detailResponse).text();
  expect(new Set(textsOf(detail, 'revision'))).toEqual(new Set([revision]));
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(session).toBeFocused();
  trace.dispose();
});

test('keeps the retained timeline on its original period until a failed filter can be retried', async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  await freezeSessionScrollCollectionSources(request, baseURL!);
  const trace = traceRequests(page);
  let phase = 'initial';
  const sourceReleased = Promise.withResolvers<void>();
  const bootstrapReleased = Promise.withResolvers<void>();
  let holdBootstrap = false;
  let bootstrapHeld = false;
  let pointerHeld = false;
  const acquisitions: Array<{ at: number; phase: string; query: SessionQueryRequest }> = [];
  const observePage = (candidate: Request): void => {
    if (new URL(candidate.url()).pathname !== pathOf('session/page')) {
      return;
    }
    const input = candidate.postData();
    if (input === null) {
      throw new Error('A Campaign page request must carry its exact query');
    }
    acquisitions.push({ at: Date.now(), phase, query: parseSessionQueryRequest(JSON.parse(input)) });
  };
  page.on('request', observePage);
  await page.route('**/api/source-control', async (route) => {
    await sourceReleased.promise;
    await route.continue();
  });
  await page.route(`**${pathOf('report/revisionBootstrap')}`, async (route) => {
    const response = await route.fetch();
    if (holdBootstrap) {
      bootstrapHeld = true;
      await bootstrapReleased.promise;
    }
    await route.fulfill({ response });
  });
  try {
    await page.goto('/campaigns?range=all&q=Implement%20fixture%20root&campaignView=timeline');
    await waitForHydratedNavigation(page);
    await expect(page.locator('[data-timeline-session]')).toHaveCount(2);
    const main = page.locator('main[data-route-shell="campaigns"]');
    await expect(main).toHaveAttribute('aria-busy', 'false');
    const revision = await main.getAttribute('data-report-revision');
    const timeline = page.locator('[data-project-timeline]');
    const start = await timeline.getAttribute('data-axis-start');
    const end = await timeline.getAttribute('data-axis-end');
    expect(start).toBeTruthy();
    await page.route(`**${pathOf('session/page')}`, async (route) => {
      const response = await route.fetch();
      const decoded = JSON.parse(await response.text());
      if (!(typeof decoded === 'object' && decoded !== null && 'revision' in decoded)) {
        throw new Error('The real Session response must expose its exact revision');
      }
      await route.fulfill({ response, body: JSON.stringify({ ...decoded, revision: 'mismatched-revision' }) });
    });
    await page.locator('.period summary').click();
    phase = 'filter';
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    expect(new URL(page.url()).searchParams.get('range')).toBe('today');
    // It is July 3 on this machine, and the calendar of the browser is Europe/Paris.
    const expectedQuery = {
      range: { from: '2026-07-02T22:00:00.000Z', to: '2026-07-03T21:59:59.999Z' },
      revision,
    };
    expect(acquisitions.at(-1)?.query).toMatchObject(expectedQuery);
    await expect(page.getByText('Showing last loaded campaigns.', { exact: false })).toBeVisible();
    await expect(timeline).toHaveAttribute('data-axis-start', start!);
    await expect(timeline).toHaveAttribute('data-axis-end', end!);
    await expect(page.locator('[data-timeline-session]')).toHaveCount(2);
    await page.unroute(`**${pathOf('session/page')}`);
    phase = 'retry';
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeEnabled();
    const retryBox = await retry.boundingBox();
    if (!retryBox) {
      throw new Error('The retained timeline must expose its Retry control');
    }
    holdBootstrap = true;
    await page.mouse.move(retryBox.x + retryBox.width / 2, retryBox.y + retryBox.height / 2);
    await page.mouse.down();
    pointerHeld = true;
    // A healthy alias revalidation between press and release must not discard this pinned Retry.
    sourceReleased.resolve();
    await expect.poll(() => bootstrapHeld).toBe(true);
    await expect(main).toHaveAttribute('aria-busy', 'true');
    await expect(retry).toBeEnabled();
    await page.mouse.up();
    pointerHeld = false;
    await expect(page.locator('[data-timeline-campaign]')).toHaveCount(0);
    await expect(page.getByText('No campaigns match this period and search.', { exact: false })).toBeVisible();
    expect(acquisitions.map((acquisition) => acquisition.phase)).toEqual(['initial', 'filter', 'retry']);
    expect(acquisitions.at(-1)?.query).toMatchObject(expectedQuery);
    bootstrapReleased.resolve();
    await expect(main).toHaveAttribute('aria-busy', 'false');
  } finally {
    sourceReleased.resolve();
    bootstrapReleased.resolve();
    if (pointerHeld) {
      await page.mouse.up();
    }
    const finalState = await page.evaluate(() => {
      const main = document.querySelector('main[data-route-shell="campaigns"]');
      const timeline = document.querySelector('[data-project-timeline]');
      return {
        axisEnd: timeline?.getAttribute('data-axis-end'),
        axisStart: timeline?.getAttribute('data-axis-start'),
        busy: main?.getAttribute('aria-busy'),
        campaigns: document.querySelectorAll('[data-timeline-campaign]').length,
        notices: [...document.querySelectorAll('[role="status"]')].map((node) => node.textContent?.trim()),
        period: document.querySelector<HTMLSelectElement>('select[name="range"]')?.value,
        revision: main?.getAttribute('data-report-revision'),
        url: window.location.href,
      };
    });
    await testInfo.attach('campaign-filter-retry-context.json', {
      body: JSON.stringify({ acquisitions, finalState, phase, requests: trace.records() }, null, 2),
      contentType: 'application/json',
    });
    page.off('request', observePage);
    trace.dispose();
  }
});
