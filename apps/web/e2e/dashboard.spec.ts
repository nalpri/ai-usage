import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  FOCUSED_REPORT_E2E_CONTROL_KEY,
  FOCUSED_REPORT_E2E_ENABLED_KEY,
  FOCUSED_REPORT_E2E_FAILURE_KEY,
} from '../src/lib/features/report/composition/focused-report-e2e-fixture';
import { REPORT_LAZY_MODULE_E2E_FAILURE_KEY } from '../src/lib/features/report/composition/lazy-module-e2e-fixture';
import { expect, reportViewsFor, test, waitForFocusedReportSettled, waitForHydratedNavigation } from './browser-test';
import { encodeRpcResponseBody } from './rpc-test-transport';

const ADVANCED_COLUMNS_PATTERN = /Advanced columns/;
const CALENDAR_NAME_PATTERN = /Daily activity calendar/;
const COLUMN_URL_PATTERN = /cols=/;
const DATE_HEADER_PATTERN = /Date/;
const OPEN_BUILD_REPORT_UI_ACCESSIBLE_NAME_PATTERN = /^Open details for Build report UI\..*Campaign.*\$4\.21/;
const OPEN_BUILD_REPORT_UI_PATTERN = /^Open details for Build report UI\./;
const TOKEN_SESSION_HEADERS = [DATE_HEADER_PATTERN, /Session\s*↑/, /Input/, /Output/, /Cache/, /Fresh/];
const HYDRATION_TIMEOUT_MS = 15_000;
const INSPECT_SESSION_PATTERN = /Inspect session/;
const LEGACY_PROJECT_TAB_URL_PATTERN = /tab=projects/;
const MODELS_TAB_URL_PATTERN = /tab=models/;
const PROVIDER_DETAILS_PATTERN = /^Provider details \(/;
const PUNCHCARD_FILTER_PATTERN = /^Filter report to /;
const PROVIDER_SUMMARY_PATTERN =
  /^(\d+) providers? · (\d+) reporting a usage limit · (\d+) with no limit reading(?: \([^)]*\))?(?: · (\d+) critical)?(?: · \d+ with warnings)?$/;
const PROVIDER_LINE_PATTERN = / — (?:partial|unsupported|ok|stale|auth required|error)/;
const SEPARATOR_SPACING_PATTERN = /\S·|·\S/;
const QUERY_URL_PATTERN = /q=ai-usage/;
const RANGE_URL_PATTERN = /range=/;
const DETAIL_URL_PATTERN = /\/(sessions|campaigns)\/[^/?]+\?.*tab=sessions/;
const LIST_URL_PATTERN = /^[^?]*\/\?.*tab=sessions/;
const RESET_COUNT_PATTERN = /1 reset/;
const GAP_COUNT_PATTERN = /1 collection gap/;
const CLAUDE_SERIES_PATTERN = /^Claude · /;
const OLDER_PROVIDER_SERIES_PATTERN = /^Older provider ·/;
const SORT_URL_PATTERN = /sort=/;
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i;
const HIDDEN_FILTERS_PATTERN = /hidden by filters/;
/** The quota chart's authored viewBox is 600x200; the drawer must present it at that ratio. */
const QUOTA_CHART_ASPECT_RATIO = 3;
const NO_SESSIONS_PATTERN = /No sessions/;
const SESSION_COUNTER_PATTERN = /^\d+ \/ \d+ sessions$/;
const NON_EMPTY_ATTRIBUTE_PATTERN = /.+/;
const SESSION_QUERY_FINGERPRINT_PATTERN = /^session-query-v1:[0-9a-f]{16}$/;
type FocusedResponseControlAction = 'arm' | 'release' | 'waitUntilBlocked';
const openHydratedReport = async (page: Page, url = '/'): Promise<Awaited<ReturnType<Page['goto']>>> => {
  const response = await page.goto(url);
  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
    timeout: HYDRATION_TIMEOUT_MS,
  });
  return response;
};
const overviewTopSessionTrigger = (page: Page) =>
  page
    .getByRole('heading', { level: 3, name: 'Top sessions' })
    .locator('xpath=ancestor::section[1]')
    .getByRole('button')
    .first();

const controlFocusedResponse = async (page: Page, action: FocusedResponseControlAction): Promise<void> => {
  await page.evaluate(
    async ({ action: requestedAction, controlKey }) => {
      const control = Reflect.get(globalThis, controlKey);
      if (!(control && typeof control === 'object')) {
        throw new Error('Focused E2E response control is unavailable');
      }
      const command = Reflect.get(control, requestedAction);
      if (typeof command !== 'function') {
        throw new Error(`Focused E2E response control cannot ${requestedAction}`);
      }
      await Promise.resolve(Reflect.apply(command, control, []));
    },
    { action, controlKey: FOCUSED_REPORT_E2E_CONTROL_KEY },
  );
};

test('loads a deterministic report overview', async ({ page }) => {
  const response = await page.goto('/');
  expect(response).not.toBeNull();
  const initialHtml = await response?.text();
  expect(initialHtml).not.toContain('Loading report data…');
  // The development report reads its fixture in the browser. No report rows are inlined in HTML.
  expect(initialHtml).not.toContain('Daily activity calendar');
  expect(initialHtml).not.toContain('Build report UI');
  await expect(page.locator('[aria-label^="Daily activity calendar"]')).toBeVisible();
  expect(initialHtml).not.toContain('Generated ');

  await expect(page.getByRole('heading', { level: 1, name: 'Usage overview' })).toBeVisible();
  await expect(page.locator('[data-report-freshness]')).toHaveText('Data as of Jun 11, 12:00');
  await expect(page.locator('[data-report-freshness] time')).toHaveAttribute('datetime', '2026-06-11T12:00:00.000Z');
  await expect(page.locator('.period summary')).toBeVisible();
  await expect(page.getByText('5 / 6 sessions', { exact: true })).toBeVisible();
  await expect(reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('locks definitive output while a focused filter response is pending', async ({ browserFailureGate, page }) => {
  await page.goto('/skills');
  await waitForHydratedNavigation(page);
  await page.evaluate((enabledKey) => {
    Reflect.set(globalThis, enabledKey, true);
  }, FOCUSED_REPORT_E2E_ENABLED_KEY);
  const releaseOverviewDataAbort = browserFailureGate.allowRequestAbortOnce({
    pathname: '/__data.json',
    resourceType: 'fetch',
  });
  try {
    await reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' }).click();
    await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
      timeout: HYDRATION_TIMEOUT_MS,
    });
  } finally {
    releaseOverviewDataAbort();
  }
  await expect(page.getByText('5 / 6 sessions', { exact: true })).toBeVisible();
  const pendingSurface = page.locator('[data-report-pending]');
  const completeOutput = page.locator('[data-report-complete-output]');
  const changedRegion = page.locator('[data-report-region="overview"]');
  const overview = page.locator('[data-report-overview]');
  const kpi = page.locator('[data-executive-kpi]');
  const chart = page.locator('[data-executive-chart]');
  const metrics = page.locator('[data-executive-metrics]');
  await expect(pendingSurface).toHaveCount(0);
  const retainedRevision = await overview.getAttribute('data-report-revision');
  const retainedKpi = await kpi.textContent();
  const topbarHeight = await page
    .locator('[data-workspace-topbar]')
    .evaluate((element) => element.getBoundingClientRect().height);

  const query = 'pending-filter';
  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  await controlFocusedResponse(page, 'arm');
  try {
    await search.fill(query);
    await search.press('Enter');
    await controlFocusedResponse(page, 'waitUntilBlocked');

    await expect(pendingSurface).toHaveCount(0);
    await expect(changedRegion).toHaveAttribute('aria-busy', 'true');
    await expect(changedRegion).toHaveAttribute('data-report-stale', 'true');
    await expect(completeOutput).not.toHaveAttribute('aria-busy');
    await expect(completeOutput).toHaveCSS('opacity', '1');
    await expect(page.locator('[data-report-progress]')).toBeVisible();
    expect(
      await page.locator('[data-workspace-topbar]').evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(topbarHeight);
    await expect(changedRegion).toHaveCSS('transition-delay', '0.18s');
    // The section animates nothing itself: the frame its ::after paints is what waits.
    expect(await changedRegion.evaluate((element) => getComputedStyle(element, '::after').transitionDelay)).toBe(
      '0.18s',
    );
    // The bar waits the same 180 ms as the stale frame before it shows, and keeps the wait under
    // reduced motion: a delay is not motion.
    await expect(page.locator('[data-report-progress]')).toHaveCSS('animation-delay', '0.18s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('[data-report-progress]')).toHaveCSS('animation-delay', '0.18s');
    expect(
      await page
        .locator('[data-report-progress]')
        .evaluate((element) => getComputedStyle(element, '::after').animationName),
    ).toBe('none');
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
    expect(
      await page
        .locator('[data-report-progress]')
        .evaluate((element) => getComputedStyle(element, '::after').backgroundColor),
    ).not.toBe('rgba(0, 0, 0, 0)');
    await page.emulateMedia({ forcedColors: 'none' });
    await expect(overview).toHaveAttribute('data-report-revision', retainedRevision ?? '');
    await expect(kpi).toHaveText(retainedKpi ?? '');
    await expect(chart).toBeVisible();
    await expect(metrics).toBeVisible();
    await expect(page.getByRole('button', { name: `Query: ${query} ×` })).toBeVisible();
    await expect(page.getByText(SESSION_COUNTER_PATTERN)).toHaveCount(0);
    await expect(page.getByText(HIDDEN_FILTERS_PATTERN)).toHaveCount(0);
    await expect(page.getByText(NO_SESSIONS_PATTERN)).toHaveCount(0);
    await expect(page.locator('.period summary')).toBeVisible();
    // Withholding the counts must not collapse their slot: dropping the boxes threw "Clear all"
    // ~300px sideways for the length of the request. The pills stay, emptied and marked busy.
    const counterSlot = page.locator('[data-active-filters] > span').first();
    await expect(counterSlot).toHaveAttribute('aria-busy', 'true');
    expect((await counterSlot.boundingBox())?.width ?? 0).toBeGreaterThan(0);
  } finally {
    await controlFocusedResponse(page, 'release');
  }

  await expect(pendingSurface).toHaveCount(0);
  await expect(completeOutput).not.toHaveAttribute('aria-busy');
  await expect(changedRegion).not.toHaveAttribute('aria-busy');
  await expect(page.locator('[data-report-progress]')).toHaveCount(0);
  await expect(page.locator('.period summary')).toBeVisible();
  await expect(page.getByText('0 / 6 sessions', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No sessions match these filters' })).toBeVisible();
  await page.locator('[data-active-filters]').getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByText('5 / 6 sessions', { exact: true })).toBeVisible();
  await expect(kpi).toBeVisible();
});

test('a failed filter request keeps retained figures stale until a successful retry', async ({ page }) => {
  await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
  await openHydratedReport(page);
  const region = page.locator('[data-report-region="overview"]');
  const retained = await page.locator('[data-executive-kpi]').textContent();
  await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
  await page
    .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
    .fill('failure-filter');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-report-refresh-error]')).toContainText(
    'The report request is temporarily unavailable.',
  );
  await expect(region).toHaveAttribute('data-report-stale', 'true');
  await expect(region).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('[data-active-filters] > span').first()).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('[data-executive-kpi]')).toHaveText(retained ?? '');
  await expect(page.locator('[data-report-progress]')).toHaveCount(0);
  await page.locator('[data-report-refresh-error]').getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('[data-report-refresh-error]')).toHaveCount(0);
  await expect(region).not.toHaveAttribute('data-report-stale');
});

test('retries a failed report through the Router loading lifecycle', async ({ context, page }) => {
  await context.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-error': 'once' });
  const failed = await page.goto('/');

  expect(failed?.status()).toBe(503);
  await waitForHydratedNavigation(page);
  await expect(page.locator('[data-error-route][data-hydrated="true"]')).toBeVisible();
  await page.evaluate(() => Reflect.set(globalThis, '__routeRetryDocument', 'retained'));
  await expect(page.getByRole('heading', { level: 2, name: 'Report unavailable' })).toBeVisible();
  await expect(page.getByText('Synthetic shell route failure')).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();

  await context.setExtraHTTPHeaders({});
  await expect(page.getByRole('heading', { level: 1, name: 'Usage overview' })).toBeVisible();
  await expect(reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(await page.evaluate(() => Reflect.get(globalThis, '__routeRetryDocument'))).toBe('retained');
});

test('retries a failed lazy Analysis module without reloading the page', async ({ page }) => {
  await openHydratedReport(page);
  await page.evaluate(
    ({ documentKey, failureKey }) => {
      Reflect.set(globalThis, documentKey, 'retained');
      Reflect.set(globalThis, failureKey, 'breakdown');
    },
    {
      documentKey: '__aiUsageLazyRetryDocument',
      failureKey: REPORT_LAZY_MODULE_E2E_FAILURE_KEY,
    },
  );

  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Analysis' }).click();
  await expect(page.getByText('Report view is unavailable.', { exact: true })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Retry' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Models' })).toBeVisible();
  await expect(page.getByText('Report view is unavailable.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { exact: true, name: 'Retry' })).toHaveCount(0);
  await expect(page).toHaveURL(MODELS_TAB_URL_PATTERN);
  expect(await page.evaluate(() => Reflect.get(globalThis, '__aiUsageLazyRetryDocument'))).toBe('retained');
});

test('keeps the period control on every report destination and activity exploration on Overview only', async ({
  page,
}) => {
  await openHydratedReport(page);
  const period = page.locator('.period summary');
  const activity = page.getByRole('region', { name: 'Activity' });

  await expect(period).toBeVisible();
  await expect(activity.locator('details[aria-label="Explore activity"]')).toHaveCount(1);
  for (const destination of ['Sessions', 'Analysis', 'Overview'] as const) {
    await reportViewsFor(page).getByRole('link', { exact: true, name: destination }).click();
    await expect(reportViewsFor(page).getByRole('link', { exact: true, name: destination })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(period).toBeVisible();
    await expect(page.locator('details[aria-label="Explore activity"]')).toHaveCount(
      destination === 'Overview' ? 1 : 0,
    );
  }
});

test('publishes the accepted Sessions query identity on the report and follows a new query', async ({ page }) => {
  await openHydratedReport(page, '/?tab=sessions');
  const report = page.locator('main[data-hydrated="true"]');
  await expect(report).toHaveAttribute('data-report-revision', NON_EMPTY_ATTRIBUTE_PATTERN);
  await expect(report).toHaveAttribute('data-request-fingerprint', SESSION_QUERY_FINGERPRINT_PATTERN);
  const fingerprint = await report.getAttribute('data-request-fingerprint');

  await page
    .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
    .fill('codex');
  await page.keyboard.press('Enter');
  await waitForFocusedReportSettled(page);
  await expect(report).toHaveAttribute('data-request-fingerprint', SESSION_QUERY_FINGERPRINT_PATTERN);
  await expect(report).not.toHaveAttribute('data-request-fingerprint', fingerprint ?? '');
});

test('clears every filter from the Overview of a filtered empty result', async ({ page }) => {
  await openHydratedReport(page);
  const search = page.getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' });
  await search.fill('no session is named like this');
  await search.press('Enter');
  await waitForFocusedReportSettled(page);
  await expect(page.locator('[data-executive-kpi]')).toHaveCount(0);

  await page.locator('[data-active-filters]').getByRole('button', { exact: true, name: 'Clear filters' }).click();
  await waitForFocusedReportSettled(page);
  await expect(search).toHaveValue('');
  await expect(page.locator('[data-executive-kpi]')).toBeVisible();
});

test('opens the existing Models deep state from the executive link and preserves history', async ({ page }) => {
  await openHydratedReport(page);
  const modelsLink = page.getByRole('link', { name: 'Open Analysis → Models' });
  await expect(modelsLink).toHaveAttribute('href', MODELS_TAB_URL_PATTERN);
  await modelsLink.click();
  await expect(page).toHaveURL(MODELS_TAB_URL_PATTERN);
  await expect(page.getByRole('tabpanel', { name: 'Models' })).toBeVisible();

  await page.goBack();
  await expect(reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.goForward();
  await expect(page.getByRole('tabpanel', { name: 'Models' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tabpanel', { name: 'Models' })).toBeVisible();
});

test('uses one primary navigation while preserving Breakdown deep links behind the Analysis label', async ({
  page,
}) => {
  await openHydratedReport(page, '/?tab=sessions');

  const reportViews = reportViewsFor(page);
  await expect(reportViews).toHaveCount(1);
  await expect(reportViews.getByRole('link')).toHaveText([
    'Overview',
    'Sessions',
    'Analysis',
    'Campaigns',
    'Observatory',
  ]);
  await expect(page.getByRole('tablist', { name: 'Dashboard sections' })).toHaveCount(0);
  await expect(reportViews.getByRole('link', { exact: true, name: 'Sessions' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.locator('.period summary')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Activity' })).toHaveCount(0);

  await openHydratedReport(page, '/?tab=models');
  await expect(reportViews.getByRole('link', { exact: true, name: 'Analysis' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const breakdownTabs = page.getByRole('tablist', { name: 'Analysis dimension' });
  await expect(breakdownTabs.getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { exact: true, name: 'Models' })).toBeVisible();
  await expect(page.locator('.period summary')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Activity' })).toHaveCount(0);

  await breakdownTabs.getByRole('tab', { name: 'Projects' }).click();
  await expect(page.getByRole('columnheader', { name: 'Project' })).toBeVisible();
  await expect(page.getByText('Manage project groups', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(LEGACY_PROJECT_TAB_URL_PATTERN);
});

test('falls back from retired Cursor AI bookmarks to the default breakdown', async ({ page }) => {
  await openHydratedReport(page, '/?tab=cursor-ai');
  const breakdownTabs = page.getByRole('tablist', { name: 'Analysis dimension' });
  await expect(breakdownTabs.getByRole('tab', { name: 'Models', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(breakdownTabs.getByRole('tab')).toHaveText(['Models', 'Harnesses & providers', 'Projects']);
  await expect(page.getByRole('heading', { name: 'Models', exact: true })).toBeVisible();
});

test('copies the exact breakdown URL and exports only visible sorted model rows', async ({ page }) => {
  await openHydratedReport(page, '/?tab=models&breakdownSort=sessions');
  await expect(page.getByRole('heading', { exact: true, name: 'Models' })).toBeVisible();

  await page.locator('summary').filter({ hasText: 'Find in models' }).click();
  const localSearch = page.getByRole('searchbox', { name: 'Find in models' });
  await localSearch.fill('cod');
  const visibleRows = page.getByRole('table', { name: 'Model API-value analysis' }).locator('[data-price-state]');
  await expect(visibleRows).toHaveCount(2);
  await expect(visibleRows.getByRole('button')).toHaveText(['gpt-5.3-codex', 'qwen3-coder']);

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: new URL(page.url()).origin,
  });
  const expectedUrl = page.url();
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(async () => await navigator.clipboard.readText())).toBe(expectedUrl);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('ai-usage-models-2026-06-11.csv');
  const downloadPath = await download.path();
  if (!downloadPath) {
    throw new Error('The model CSV download has no local path');
  }
  const csv = await readFile(downloadPath, 'utf8');
  expect(csv).toBe(
    [
      'label,sessions,fresh_tokens,cache_read_tokens,cache_hit_percent,api_value_known,api_value_display,api_value_measurement,fully_priced_sessions,total_sessions,unpriced_fresh_tokens,turns,tools,sessions_without_token_counters',
      'gpt-5.3-codex,1,73500,130000,67.70833333333334,3.2,$3.20,complete,1,1,0,0,0,0',
      'qwen3-coder,1,48800,72000,63.716814159292035,0.84,$0.84,complete,1,1,0,0,0,0',
      '',
    ].join('\r\n'),
  );
});

test('shows the executive answer, evidence, four metrics, and investigation in order', async ({ page }) => {
  await page.setViewportSize({ height: 1000, width: 1440 });
  await openHydratedReport(page);
  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({ timeout: HYDRATION_TIMEOUT_MS });

  const kpi = page.locator('[data-executive-kpi]');
  const chart = page.locator('[data-executive-chart]');
  const metrics = page.locator('[data-executive-metrics]');
  const investigation = page.getByRole('heading', { level: 2, name: 'Investigate' });
  await expect(kpi).toBeVisible();
  await expect(kpi).toContainText('Estimated API-equivalent value');
  await expect(page.getByRole('heading', { level: 3, name: 'API value by harness' })).toBeVisible();
  await expect(chart).toBeVisible();
  await expect(metrics.locator(':scope > div')).toHaveCount(4);
  await expect(metrics.locator('dt')).toHaveText([
    'Processed tokens',
    'Cache volume',
    'Output tokens',
    'Pricing coverage',
  ]);
  await expect(investigation).toBeVisible();
  for (const forbiddenCopy of ['Value bases', 'Actual recorded cost', 'Subscription value', 'More report metrics']) {
    await expect(page.getByText(forbiddenCopy, { exact: true })).toHaveCount(0);
  }

  const readingOrder = await page.locator('[data-report-overview]').evaluate((element) => {
    const markers = [
      element.querySelector('[data-executive-kpi]'),
      element.querySelector('[data-executive-metrics]'),
      element.querySelector('[data-executive-chart]'),
      [...element.querySelectorAll('h2')].find((heading) => heading.textContent?.trim() === 'Investigate') ?? null,
      [...element.querySelectorAll('h2')].find((heading) => heading.textContent?.trim() === 'Provider status') ?? null,
    ];
    return markers.map((marker) => marker?.getBoundingClientRect().top ?? -1);
  });
  expect(readingOrder.every((position) => position >= 0)).toBe(true);
  expect(readingOrder).toEqual([...readingOrder].sort((left, right) => left - right));

  const advancedSummary = page.locator('summary').filter({ hasText: 'Advanced analysis' });
  const punchcard = page.getByRole('heading', { level: 4, name: 'Punchcard' });
  await expect(page.getByRole('heading', { level: 3, name: 'Advanced analysis' })).toBeVisible();
  await expect(advancedSummary).toHaveCount(0);
  await expect(punchcard).toBeVisible();
  await expect(page.getByText('Punchcard data', { exact: true })).toHaveCount(0);
  const punchcardTable = page.getByRole('table', { name: 'Punchcard' });
  await expect(punchcardTable).toBeAttached();
  await expect(punchcardTable.getByRole('columnheader')).toHaveText([
    'Weekday',
    'Hour',
    'Sessions',
    'Estimated API-equivalent value',
  ]);
  expect(await punchcardTable.getByRole('row').count()).toBeGreaterThan(1);
  await expect(punchcardTable.getByRole('row', { name: 'Sunday 14:00 1 $0.00' })).toBeAttached();
  const punchcardVisual = page.locator('[data-punchcard-visual]');
  await expect(punchcardVisual).not.toHaveAttribute('aria-hidden', 'true');
  expect(await punchcardVisual.getByRole('button', { name: PUNCHCARD_FILTER_PATTERN }).count()).toBeGreaterThan(0);

  expect(await metrics.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(2);

  await page.setViewportSize({ height: 844, width: 390 });
  expect(await metrics.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('prioritizes the selected dashboard view before secondary status on mobile', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 390 });
  await openHydratedReport(page);

  const kpi = page.locator('[data-executive-kpi]');
  const providerStatus = page.getByRole('heading', { level: 2, name: 'Provider status' });
  const [kpiBox, providerBox] = await Promise.all([kpi.boundingBox(), providerStatus.boundingBox()]);

  expect(kpiBox?.y).toBeLessThan(providerBox?.y ?? 0);
  await expect(page.locator('[data-executive-metrics]')).toBeVisible();
  await expect(kpi).toContainText('Estimated API-equivalent value');
});

test('keeps the selected dashboard view ahead of secondary provider status on desktop', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await openHydratedReport(page);

  const kpi = page.locator('[data-executive-kpi]');
  const providerStatus = page.getByRole('heading', { level: 2, name: 'Provider status' });
  const [kpiBox, providerBox] = await Promise.all([kpi.boundingBox(), providerStatus.boundingBox()]);

  await expect(kpi).toBeVisible();
  expect(kpiBox?.y).toBeLessThan(providerBox?.y ?? 0);
});

test('summarizes providers with no limit reading per machine and shows details only when they exist', async ({
  page,
}) => {
  await page.setViewportSize({ height: 1000, width: 1440 });
  await openHydratedReport(page);

  const providerPanel = page
    .getByRole('heading', { level: 2, name: 'Provider status' })
    .locator('xpath=ancestor::section[1]');
  const dateRange = page.locator('.period summary');
  const activeFilters = page.locator('[data-active-filters]');
  const overviewHero = page.getByRole('region', { name: 'Estimated API-equivalent value' });
  const executiveMetrics = page.locator('[data-executive-metrics]');

  await expect(providerPanel).toContainText('Quota usage and operational issues at a glance.');
  expect(await providerPanel.evaluate((element) => element.closest('[data-report-overview]') !== null)).toBe(true);
  expect(await executiveMetrics.evaluate((element) => element.closest('[data-dashboard-panel]') !== null)).toBe(true);
  expect(await dateRange.evaluate((element) => element.closest('[data-dashboard-panel]') === null)).toBe(true);
  expect(await activeFilters.evaluate((element) => element.closest('[data-dashboard-panel]') === null)).toBe(true);
  const [providerBox, heroBox] = await Promise.all([providerPanel.boundingBox(), overviewHero.boundingBox()]);
  expect(heroBox?.y).toBeLessThan(providerBox?.y ?? 0);

  const summary = providerPanel.locator('[data-provider-status-summary]');
  const lines = providerPanel.getByRole('list', { name: 'Providers with no limit reading' }).getByRole('listitem');
  const glossary = providerPanel.locator('[data-provider-state-glossary]');
  // Pinned to the fixture, not only to its own internal arithmetic: the e2e report infers Codex,
  // Claude and OpenCode on Fixture Machine, Cursor on Fixture Machine Secondary, and a second
  // OpenCode from the row that carries no source at all — which is why the last line has no machine
  // prefix, and why the same label legitimately appears on two lines. Checking the identity alone
  // lets a wrong count agree with itself.
  await expect(summary).toHaveText(
    '5 providers · 0 reporting a usage limit · 5 with no limit reading (4 partial, 1 unsupported)',
  );
  const [, total, withQuota, withoutSource, critical] =
    (await summary.textContent())?.match(PROVIDER_SUMMARY_PATTERN) ?? [];
  expect(Number(withQuota) + Number(withoutSource) + Number(critical ?? 0)).toBe(Number(total));
  const lineTexts = await lines.allTextContents();
  expect(lineTexts).toEqual([
    'Fixture Machine · Codex, OpenCode — partial · Claude — unsupported',
    'Fixture Machine Secondary · Cursor — partial',
    'OpenCode — partial',
  ]);
  // Every provider the sentence counts is named on exactly one machine line.
  const namedProviders = lineTexts.flatMap((line) =>
    ['Codex', 'Claude', 'Cursor', 'OpenCode'].filter((label) => line.includes(label)),
  );
  expect(namedProviders).toHaveLength(Number(withoutSource));
  for (const line of lineTexts) {
    expect(line).toMatch(PROVIDER_LINE_PATTERN);
    expect(line).not.toMatch(SEPARATOR_SPACING_PATTERN);
  }
  await expect(glossary).toContainText('Partial =');
  await expect(glossary).toContainText('Unsupported =');
  // Plan 086's copy rule, over everything the panel renders — not just the glossary.
  expect((await providerPanel.innerText()).toLowerCase()).not.toContain('quota window');
  await expect(page.getByText(PROVIDER_DETAILS_PATTERN)).toHaveCount(0);
  await expect(page.getByText('No usage limit was read for this provider.')).toHaveCount(0);

  await page.setViewportSize({ height: 844, width: 390 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await providerPanel.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    await providerPanel.evaluate((element) => element.clientWidth),
  );
});

test('Provider quota history shows reset and gap-aware ranges on desktop and mobile', async ({ page }) => {
  await openHydratedReport(page);

  const historyButton = page.getByRole('button', { name: 'View quota history' });
  await expect(historyButton).toHaveCount(1);
  await historyButton.click();
  const history = page.getByRole('dialog', { name: 'Provider quota history' });
  await expect(history.getByRole('heading', { name: 'Provider quota history' })).toBeVisible();
  await expect(history.getByText('5h', { exact: true }).first()).toBeVisible();
  await expect(history.getByText('Weekly', { exact: true }).first()).toBeVisible();
  await expect(history.getByText(RESET_COUNT_PATTERN).first()).toBeVisible();
  await expect(history.getByText(GAP_COUNT_PATTERN).first()).toBeVisible();

  const historyRoot = history.locator('[data-quota-history]');
  await expect(historyRoot).toHaveAttribute('data-quota-window-from', '2026-07-14T10:40:00.000Z');
  await expect(historyRoot).toHaveAttribute('data-quota-window-to', '2026-07-15T10:40:00.000Z');
  const carriedIn = history.locator('[data-quota-carried-in]');
  await expect(carriedIn).toHaveCount(1);
  await expect(carriedIn).toHaveAttribute('cx', '20');

  const chart = history.locator('article', { hasText: RESET_COUNT_PATTERN }).first().locator('[data-quota-chart]');
  await expect(chart.locator('css=text')).toHaveCount(0);
  const geometry = await chart.evaluate((svg) => {
    // `querySelectorAll('*')` is document order, so painting order is index order: a guide drawn
    // before every series path can never be painted over the data it annotates.
    const ordered = [...svg.querySelectorAll('*')];
    const indexesOf = (selector: string) =>
      ordered.flatMap((element, index) => (element.matches(selector) ? [index] : []));
    const rects = (selector: string) => [...svg.querySelectorAll(selector)].map((el) => el.getBoundingClientRect());
    const guideIndexes = indexesOf('[data-quota-break-guide]');
    const pathIndexes = indexesOf('[data-quota-series-path]');
    const markerRects = rects('[data-quota-break-marker]');
    const pointRects = rects('[data-quota-point]');
    const svgRect = svg.getBoundingClientRect();
    const firstPoint = pointRects[0];
    return {
      guideCount: guideIndexes.length,
      lastGuideIndex: guideIndexes.at(-1) ?? -1,
      firstPathIndex: pathIndexes[0] ?? -1,
      markerBottom: markerRects.length > 0 ? Math.max(...markerRects.map((r) => r.bottom)) : -1,
      markerCount: markerRects.length,
      pathCount: pathIndexes.length,
      pointAspectRatio: firstPoint && firstPoint.height > 0 ? firstPoint.width / firstPoint.height : 0,
      pointCount: pointRects.length,
      pointTop: pointRects.length > 0 ? Math.min(...pointRects.map((r) => r.top)) : -1,
      svgAspectRatio: svgRect.height > 0 ? svgRect.width / svgRect.height : 0,
    };
  });
  // Counts first: without them `Math.min(...[])`/`Math.max(...[])` are ±Infinity and every ordering
  // and separation assertion below would pass by an element vanishing from the chart entirely.
  expect(geometry.guideCount).toBeGreaterThan(0);
  expect(geometry.pathCount).toBeGreaterThan(0);
  expect(geometry.markerCount).toBeGreaterThan(0);
  expect(geometry.pointCount).toBeGreaterThan(0);
  expect(geometry.lastGuideIndex).toBeLessThan(geometry.firstPathIndex);
  expect(geometry.markerBottom).toBeLessThanOrEqual(geometry.pointTop);
  // A stretched viewBox renders an r=3 circle as an ellipse (~0.63 wide) and squashes the chart out
  // of the ratio its geometry is drawn in. Uniform scaling keeps both at their authored proportions.
  expect(Math.abs(geometry.pointAspectRatio - 1)).toBeLessThanOrEqual(0.05);
  expect(Math.abs(geometry.svgAspectRatio - QUOTA_CHART_ASPECT_RATIO)).toBeLessThanOrEqual(0.05);

  const controlWidths = await Promise.all(
    ['Provider', 'Machine', 'Account scope'].map(
      async (name) => (await history.getByRole('combobox', { name }).boundingBox())?.width ?? 0,
    ),
  );
  expect(Math.max(...controlWidths) - Math.min(...controlWidths)).toBeLessThanOrEqual(1);
  expect(Math.min(...controlWidths)).toBeGreaterThanOrEqual(120);

  const rangeBox = await history.getByRole('button', { name: '24h' }).boundingBox();
  const selectBox = await history.getByRole('combobox', { name: 'Provider' }).boundingBox();
  expect(rangeBox?.width ?? 0).toBeGreaterThanOrEqual(56);
  expect(Math.abs((rangeBox?.height ?? 0) - (selectBox?.height ?? 0))).toBeLessThanOrEqual(1);

  // The words the SVG no longer carries have to exist somewhere a reader can read them: the legend,
  // the HTML axis under each chart, and the per-series footer. Deleting any of them must fail here.
  const legend = history.locator('[data-quota-legend]');
  await expect(legend).toHaveCount(1);
  await expect(legend).toHaveText('▼ reset boundary · ▽ collection gap · ○ held from before the window');

  const carriedInArticle = history.locator('article', { hasText: RESET_COUNT_PATTERN }).first();
  const axisLabels = carriedInArticle.locator('[data-quota-axis] span');
  await expect(axisLabels).toHaveCount(3);
  const axisAt24h = await axisLabels.allTextContents();
  for (const label of axisAt24h) {
    expect(label.trim()).not.toBe('');
  }
  expect(axisAt24h[0]).not.toBe(axisAt24h[2]);

  const footer = carriedInArticle.locator('[data-quota-series-footer]');
  await expect(footer).toContainText('Latest observation');
  await expect(footer).toContainText('held at 48% since');
  await expect(footer).toContainText('Next reset');
  await expect(history.locator('[data-quota-hold-line]')).toHaveCount(1);
  const carriedInRow = carriedInArticle.locator('[data-quota-carried-in-row]');
  await expect(carriedInRow).toHaveCount(1);
  await expect(carriedInRow).toContainText('held since');
  await expect(carriedInRow).toContainText('48%');

  const providerSelect = history.getByRole('combobox', { name: 'Provider' });
  await expect(providerSelect.locator('option[value="codex"]')).toHaveCount(1);
  await expect(providerSelect.locator('option[value="claude"]')).toHaveCount(1);
  const claudeSeries = history.getByText(CLAUDE_SERIES_PATTERN);
  await expect(claudeSeries.first()).toBeVisible();
  await providerSelect.selectOption('codex');
  await expect(claudeSeries).toHaveCount(0);
  await providerSelect.selectOption('');
  await expect(claudeSeries.first()).toBeVisible();

  await history.getByRole('button', { name: '7d' }).click();
  await expect(history.getByRole('button', { name: '7d' })).toHaveAttribute('aria-pressed', 'true');
  await expect(historyRoot).toHaveAttribute('data-quota-window-from', '2026-07-08T10:40:00.000Z');
  await expect(carriedIn).toHaveCount(0);
  // The held value is in range at 7d, so every trace of carrying it in must be gone with it.
  await expect(history.locator('[data-quota-hold-line]')).toHaveCount(0);
  await expect(history.locator('[data-quota-carried-in-row]')).toHaveCount(0);
  await expect(history.locator('[data-quota-series-footer]').first()).not.toContainText('held at');
  // The axis is bound to the window, not to a fixed caption: a wider range must relabel it.
  await expect
    .poll(async () => (await history.locator('[data-quota-axis]').first().locator('span').allTextContents())[0])
    .not.toBe(axisAt24h[0]);

  await providerSelect.selectOption('older-provider');
  await expect(history.getByText(OLDER_PROVIDER_SERIES_PATTERN)).toBeVisible();
  await history.getByRole('button', { name: '24h' }).click();
  await expect(history.getByRole('button', { name: '24h' })).toHaveAttribute('aria-pressed', 'true');
  await expect(providerSelect).toHaveValue('');
  await expect(providerSelect.locator('option[value="older-provider"]')).toHaveCount(0);
  await expect(history.locator('article').first()).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(history).not.toBeVisible();

  await page.setViewportSize({ height: 800, width: 390 });
  await historyButton.click();
  await expect(page.getByRole('dialog', { name: 'Provider quota history' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Provider quota history' })).not.toBeVisible();
});

test('keeps the collection source pill independent of the report filter', async ({ page }) => {
  await openHydratedReport(page);
  const summary = page.locator('[data-source-summary]');
  const status = summary.locator('[data-source-summary-status]');
  await expect(status).toHaveText('Up to date');
  const generation = await summary.getAttribute('data-source-summary-generation');
  expect(generation).not.toBeNull();
  expect(generation).not.toBe('');

  // The filter is applied and then removed through the search box and its active-filter chip rather
  // than through the harness dropdown: what this guards is that *a report filter transition* leaves
  // the engine-owned pill untouched, and plan 092 replaces the dropdown's mechanic. Both controls
  // used here are already pinned by sibling tests in this file, so the guard survives that change.
  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await search.fill('ai-usage');
  await search.press('Enter');
  await expect(page).toHaveURL(QUERY_URL_PATTERN);
  await waitForFocusedReportSettled(page);

  await expect(status).toHaveText('Up to date');
  expect(await summary.getAttribute('data-source-summary-generation')).toBe(generation);

  await page.getByRole('button', { name: 'Query: ai-usage ×' }).click();
  await expect(page).not.toHaveURL(QUERY_URL_PATTERN);
  await waitForFocusedReportSettled(page);

  await expect(status).toHaveText('Up to date');
  expect(await summary.getAttribute('data-source-summary-generation')).toBe(generation);
});

test('persists exploration state in the URL', async ({ page }) => {
  await openHydratedReport(page);
  await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, '__aiUsageE2EReportOwnerLoads'))).toBeUndefined();
  await page.keyboard.press('/');

  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  await search.fill('ai-usage');
  await search.press('Enter');

  await expect(page).toHaveURL(QUERY_URL_PATTERN);
  await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, '__aiUsageE2EReportOwnerLoads'))).toBeUndefined();
  await page.reload();
  await expect(page.getByTitle('Clear Query filter')).toContainText('ai-usage');
});

test('shows the text query as a directly removable active filter', async ({ page }) => {
  await openHydratedReport(page);

  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  await search.fill('ai-usage');
  await search.press('Enter');
  await expect(page).toHaveURL(QUERY_URL_PATTERN);

  const queryFilter = page.getByRole('button', { name: 'Query: ai-usage ×' });
  await expect(queryFilter).toBeVisible();
  await queryFilter.click();
  await expect(search).toHaveValue('');
  await expect(page).not.toHaveURL(QUERY_URL_PATTERN);
});

test('updates the date range and opens a session drawer', async ({ page }) => {
  await openHydratedReport(page, '/?origin=%5B%5D');
  await page.locator('.period summary').click();
  const range = page.getByRole('region', { name: 'Report period' });

  await range.getByRole('button', { exact: true, name: 'All time' }).click();
  await expect(page).toHaveURL(RANGE_URL_PATTERN);
  await expect(
    page.locator('[data-analysis-period]').getByText('Apr 12 → Jun 11, 2026 · 61 days', { exact: true }),
  ).toBeVisible();

  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).click();
  await page.locator('tbody tr').first().locator('td').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('selecting a session title does not open the detail', async ({ page }) => {
  await openHydratedReport(page, '/?tab=sessions');
  // `evaluateAll` does not wait: the table must be rendered before its headers are read.
  await expect(page.locator('tbody tr').first()).toBeVisible();
  const sessionColumn = await page
    .locator('thead th')
    .evaluateAll((headers) => headers.findIndex((header) => header.textContent?.trim().startsWith('Session')));
  expect(sessionColumn).toBeGreaterThanOrEqual(0);
  const titleCell = page.locator('tbody tr').first().locator('td').nth(sessionColumn);
  await expect(titleCell).toBeVisible();
  // The box of the title's first text run, so the drag starts and ends on text.
  const textBox = await titleCell.evaluate((cell) => {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        (node.textContent ?? '').trim().length > 3 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    });
    const text = walker.nextNode();
    if (!text) {
      return null;
    }
    const range = document.createRange();
    range.selectNodeContents(text);
    const { bottom, left, right, top } = range.getClientRects()[0] ?? range.getBoundingClientRect();
    return { bottom, left, right, top };
  });
  if (!textBox) {
    throw new Error('The first session row must render a title');
  }
  const y = (textBox.top + textBox.bottom) / 2;
  await page.mouse.move(textBox.left + 1, y);
  await page.mouse.down();
  await page.mouse.move(textBox.right - 1, y, { steps: 6 });
  await page.mouse.up();

  expect((await page.evaluate(() => window.getSelection()?.toString() ?? '')).trim()).not.toBe('');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(LIST_URL_PATTERN);

  // A plain click, which collapses the selection first, still opens the detail.
  await titleCell.click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('opens a session from Overview without leaving the current analysis', async ({ page }) => {
  await openHydratedReport(page);

  const sessionTrigger = overviewTopSessionTrigger(page);
  await expect(sessionTrigger).toHaveAccessibleName(OPEN_BUILD_REPORT_UI_ACCESSIBLE_NAME_PATTERN);
  await expect(page.getByRole('button', { name: OPEN_BUILD_REPORT_UI_PATTERN })).toHaveCount(1);
  await expect(sessionTrigger.locator('span[aria-hidden="true"]', { hasText: '→' })).toHaveCount(1);
  await sessionTrigger.click();

  await expect(page.getByRole('dialog')).toBeVisible();
  // The Overview row describes the campaign, so the drawer it opens must describe the
  // same campaign — the same total the trigger's accessible name already pins.
  const drawer = page.getByRole('dialog', { name: 'Session details' });
  await expect(drawer.locator('[data-session-drawer-campaign-scope]')).toHaveText('Campaign · 3 sessions');
  await expect(drawer.locator('[data-detail-item="API value"]')).toContainText('$4.21');
  await expect(reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('a session row pressed before the typed filter landed keeps the filter', async ({ page }) => {
  await openHydratedReport(page);
  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  const sessionTrigger = page.getByRole('button', { name: OPEN_BUILD_REPORT_UI_PATTERN });
  await expect(sessionTrigger).toHaveCount(1);
  // One task: the typed query is committed with Enter, and the row opens its detail before
  // that query can land.
  await search.evaluate(
    (input: HTMLInputElement, trigger) => {
      input.focus();
      input.value = 'Build';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      (trigger as HTMLElement).click();
    },
    await sessionTrigger.elementHandle(),
  );
  await expect(page.getByRole('dialog', { name: 'Session details' })).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).not.toBe('/');
  expect(new URL(page.url()).searchParams.get('q')).toBe('Build');
  await expect(page.getByTitle('Clear Query filter')).toContainText('Build');
});

test('a Report views link clicked before the typed filter landed keeps the filter', async ({ page }) => {
  await openHydratedReport(page);
  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  const sessionsLink = reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' });
  await expect(sessionsLink).toBeVisible();
  // The typed query is committed with Enter; the link is clicked once the page has rendered
  // again (one microtask), long before that query can land.
  await search.evaluate(
    async (input: HTMLInputElement, link) => {
      input.focus();
      input.value = 'Build';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
      (link as HTMLElement).click();
    },
    await sessionsLink.elementHandle(),
  );
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('sessions');
  expect(new URL(page.url()).searchParams.get('q')).toBe('Build');
  await expect(page.getByTitle('Clear Query filter')).toContainText('Build');
});

test('navigates and closes the selected session with drawer keyboard commands', async ({ page }) => {
  await openHydratedReport(page);
  const sessionTrigger = overviewTopSessionTrigger(page);
  await sessionTrigger.click();

  const drawer = page.getByRole('dialog', { name: 'Session details' });
  await expect(drawer.getByText('Build report UI', { exact: true }).first()).toBeVisible();
  const headerActions = [
    drawer.getByRole('button', { name: 'Previous session (k)' }),
    drawer.getByRole('button', { name: 'Next session (j)' }),
    drawer.getByRole('button', { name: 'Close session details' }),
  ];
  for (const action of headerActions) {
    const actionBox = await action.boundingBox();
    expect(actionBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(actionBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  }
  // Moving between neighbouring sessions keeps the one mounted Drawer rather than remounting it.
  await drawer.evaluate((element) => element.setAttribute('data-e2e-drawer-instance', 'first'));
  const campaignUrl = page.url();
  const tokens = drawer.locator('[data-detail-item="Total tokens"]');
  await expect(tokens).toContainText('401k');
  // Overview navigation follows Top sessions. The campaign's own children belong to Members.
  await expect(drawer.getByRole('button', { name: 'Next session (j)' })).toBeEnabled();
  await page.keyboard.press('j');
  await expect(drawer.getByText('Recover Claude history', { exact: true }).first()).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Previous session (k)' })).toBeEnabled();
  await page.keyboard.press('k');
  await expect(drawer.getByText('Build report UI', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(campaignUrl);
  await expect(tokens).toContainText('401k');
  await expect(drawer.getByRole('tab', { name: 'Members · 3' })).toBeVisible();
  await expect(drawer).toHaveAttribute('data-e2e-drawer-instance', 'first');
  await page.keyboard.press('Escape');
  await expect(drawer).not.toBeVisible();
  await expect(sessionTrigger).toBeFocused();
});

test('keeps the selected session in the URL, closes with Back, and reopens from a deep link', async ({ page }) => {
  await openHydratedReport(page, '/?tab=sessions');
  const firstRow = page.locator('tbody tr').first();
  await firstRow.locator('td').first().click();
  const dialog = page.getByRole('dialog', { name: 'Session details' });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(DETAIL_URL_PATTERN);
  const detailUrl = page.url();

  // Escape travels back to the list entry the panel was opened from; the search survives.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(LIST_URL_PATTERN);
  await expect(firstRow).toBeFocused();

  // Forward reopens the same detail without touching the table.
  await page.goForward();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(detailUrl);

  // A direct load renders the table with the panel open; closing then navigates to the list.
  await page.goto(detailUrl);
  await expect(page.getByRole('dialog', { name: 'Session details' })).toBeVisible();
  await expect(page.locator('tbody tr').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Session details' })).toHaveCount(0);
  await expect(page).toHaveURL(LIST_URL_PATTERN);
  await expect(reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('starts sessions with focused work columns and switches metric presets', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1024 });
  await openHydratedReport(page);
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).click();

  const columnHeaders = page.getByRole('columnheader');
  const workPreset = page.getByRole('button', { exact: true, name: 'Work' });
  await expect(workPreset).toHaveAttribute('aria-pressed', 'true');
  await expect(columnHeaders).toHaveText([
    DATE_HEADER_PATTERN,
    'Session',
    'Harness',
    'Project',
    'Model',
    'API value',
    'Time',
  ]);
  const presetGroup = page.getByRole('group', { name: 'Session column presets' });
  await expect(presetGroup).toHaveCSS('gap', '2px');
  expect(Math.round((await workPreset.boundingBox())?.height ?? 0)).toBe(26);
  const advancedColumns = page.getByRole('button', { name: ADVANCED_COLUMNS_PATTERN });
  expect(Math.round((await advancedColumns.boundingBox())?.height ?? 0)).toBe(30);
  await advancedColumns.click();
  await expect(page.getByText('7 of 25 columns shown', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'RTK token savings' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.setViewportSize({ height: 1000, width: 1440 });
  const campaignRow = page.getByRole('row').filter({ hasText: 'Build report UI' }).first();
  await expect(campaignRow).not.toContainText('root-session time');
  expect(await campaignRow.evaluate((row) => row.tabIndex === 0 && row.getBoundingClientRect().height >= 44)).toBe(
    true,
  );
  const rowColumnEdges = await page.locator('tbody tr[data-session-row-id]').evaluateAll((rows) =>
    rows.slice(0, 3).map((row) =>
      [...row.children].map((cell) => {
        const { left, right } = cell.getBoundingClientRect();
        return [Math.round(left), Math.round(right)];
      }),
    ),
  );
  expect(rowColumnEdges).toHaveLength(3);
  expect(rowColumnEdges[1]).toEqual(rowColumnEdges[0]);
  expect(rowColumnEdges[2]).toEqual(rowColumnEdges[0]);
  await page.setViewportSize({ height: 900, width: 1024 });

  const sessionHeader = page.getByRole('columnheader', { name: 'Session' });
  await sessionHeader.getByRole('button').click();
  const sessionSortArrow = sessionHeader.locator('[aria-hidden="true"]');
  await expect(sessionSortArrow).toHaveCSS('color', 'rgb(115, 80, 149)');
  await expect(sessionSortArrow).toHaveCSS('font-size', '10px');
  await expect(sessionSortArrow).toHaveCSS('line-height', '10px');
  expect(
    await page.getByRole('table').evaluate((table) => table.scrollWidth <= (table.parentElement?.clientWidth ?? 0)),
  ).toBe(true);

  await page.getByRole('table').evaluate((table) => table.setAttribute('data-stability-marker', 'session-table'));
  await page.getByRole('button', { exact: true, name: 'Tokens' }).click();
  await expect(page.getByRole('button', { exact: true, name: 'Tokens' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('table')).toHaveAttribute('data-stability-marker', 'session-table');
  await expect(page.getByText('Preparing sessions…', { exact: true })).toHaveCount(0);
  await expect(columnHeaders).toHaveText(TOKEN_SESSION_HEADERS);
});

test('renders a human campaign root as not a subagent', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1024 });
  await openHydratedReport(page, '/?tab=sessions');

  const advancedColumns = page.getByRole('button', { name: ADVANCED_COLUMNS_PATTERN });
  await advancedColumns.click();
  await page.getByText('Subagent', { exact: true }).click();
  await expect(page).toHaveURL(COLUMN_URL_PATTERN);
  await advancedColumns.click();
  await expect(page.getByRole('checkbox', { name: 'Subagent' })).toBeChecked();

  const humanCampaignRoot = page.getByRole('row').filter({ hasText: 'Build report UI' }).first();
  await expect(humanCampaignRoot.getByRole('cell').last()).toHaveText('No');
});

test('uses the report range as the only graph viewport', async ({ page }) => {
  await openHydratedReport(page);

  const activity = page.getByRole('region', { name: 'Activity' });
  await expect(activity.getByRole('button', { name: 'Zoom chart' })).toHaveCount(0);
  await expect(activity.getByRole('slider', { name: 'Graph view start' })).toHaveCount(0);
  await expect(activity.getByText('Custom chart view', { exact: true })).toHaveCount(0);
  await expect(activity.getByText('Explore activity', { exact: true })).toBeVisible();
});

test('offers keyboard-safe charts and mobile summaries at a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 361 });
  await openHydratedReport(page);

  const calendar = page.getByRole('toolbar', { name: CALENDAR_NAME_PATTERN });
  const focusedCalendarDay = calendar.locator('button[tabindex="0"]');
  await expect(focusedCalendarDay).toHaveCount(1);
  const initialDayLabel = await focusedCalendarDay.getAttribute('aria-label');
  await focusedCalendarDay.focus();
  await focusedCalendarDay.press('ArrowLeft');
  await expect(calendar.locator('button:focus')).not.toHaveAttribute('aria-label', initialDayLabel ?? '');
  await expect(calendar.locator('button[tabindex="0"]')).toHaveCount(1);

  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).click();
  const sessionSummaries = page.getByRole('list', { name: 'Session summaries' });
  await expect(sessionSummaries).toBeVisible();
  await expect(page.locator('[data-session-surface="mobile"]')).toHaveCount(1);
  await expect(page.locator('[data-session-surface="desktop"]')).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
  const sessionControlGeometry = await page
    .locator('[data-session-surface="mobile"]')
    .locator('button, input, a, select')
    .visible()
    .evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        return {
          clipped: element.scrollWidth > element.clientWidth + 1,
          height: Math.floor(box.height),
          name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName,
          width: Math.floor(box.width),
        };
      }),
    );
  expect(sessionControlGeometry.length).toBeGreaterThan(0);
  expect(sessionControlGeometry.filter(({ clipped, height, width }) => clipped || height < 44 || width < 44)).toEqual(
    [],
  );
  expect(
    await page
      .locator('[data-session-card-height]')
      .evaluateAll((cards) => cards.every((card) => card.scrollHeight <= card.clientHeight)),
  ).toBe(true);
  const mobileSort = page.getByRole('combobox', { name: 'Sort mobile session summaries' });
  expect(Math.round((await mobileSort.boundingBox())?.height ?? 0)).toBe(44);
  const sortDirection = page.getByRole('button', { name: 'Sort ascending' });
  expect(Math.round((await sortDirection.boundingBox())?.height ?? 0)).toBe(48);
  await expect(sessionSummaries).toHaveCSS('border-top-width', '0px');
  await expect(sessionSummaries).toHaveCSS('box-shadow', 'none');
  const firstSummary = sessionSummaries.locator('article').first();
  const firstSummaryWidthDelta = await firstSummary.evaluate(
    (article) =>
      article.parentElement!.parentElement!.getBoundingClientRect().width - article.getBoundingClientRect().width,
  );
  expect(firstSummaryWidthDelta).toBe(0);
  const inspectSession = sessionSummaries.getByRole('button', { name: INSPECT_SESSION_PATTERN }).first();
  expect(Math.round((await inspectSession.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(44);
  await mobileSort.selectOption('fresh');
  await expect(mobileSort).toHaveValue('fresh');
  await expect(page).toHaveURL(SORT_URL_PATTERN);
  await inspectSession.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');

  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Analysis' }).click();
  const breakdownTabs = page.getByRole('tablist', { name: 'Analysis dimension' });
  await expect(breakdownTabs.getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true');
  await breakdownTabs.getByRole('tab', { name: 'Projects' }).click();
  await expect(page.getByRole('list', { name: 'Project summaries' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('keeps every mobile session card inside its reserved height at 320px', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 320 });
  await openHydratedReport(page);
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).click();
  await expect(page.getByRole('list', { name: 'Session summaries' })).toBeVisible();
  const cards = page.locator('article[data-session-card-height]');
  await expect(cards.first()).toBeVisible();
  const violations = await cards.evaluateAll((articles) =>
    articles.flatMap((article) => {
      const reserved = Number(article.getAttribute('data-session-card-height'));
      const card = article.getBoundingClientRect();
      const open = article.querySelector(':scope > button')?.getBoundingClientRect();
      const footer = article.querySelector(':scope > footer')?.getBoundingClientRect();
      const filterTops = [...article.querySelectorAll(':scope > footer button')].map((filter) =>
        Math.round(filter.getBoundingClientRect().top),
      );
      const problems: string[] = [];
      if (Math.round(card.height) !== reserved) {
        problems.push(`height ${card.height} != ${reserved}`);
      }
      if (open === undefined || footer === undefined) {
        problems.push('missing open button or footer');
      } else {
        if (open.bottom > footer.top + 0.5) {
          problems.push('footer overlaps the open button');
        }
        if (footer.bottom > card.bottom + 0.5) {
          problems.push('footer overflows the card');
        }
      }
      if (new Set(filterTops).size > 1) {
        problems.push('filters wrap to a second row');
      }
      return problems.length === 0
        ? []
        : [`${article.closest('[data-index]')?.getAttribute('data-index')}: ${problems.join('; ')}`];
    }),
  );
  expect(violations).toEqual([]);
});

test('keeps compact heatmap geometry at narrow and desktop viewports', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 361 });
  await openHydratedReport(page);

  const calendar = page.getByRole('toolbar', { name: CALENDAR_NAME_PATTERN });
  const cell = calendar.locator('button').first();

  const narrowCellBox = await cell.boundingBox();
  expect(Math.round(narrowCellBox?.width ?? 0)).toBe(18);
  expect(Math.round(narrowCellBox?.height ?? 0)).toBe(18);
  await expect(calendar).toHaveCSS('column-gap', '3px');

  await page.setViewportSize({ height: 900, width: 1024 });
  const desktopCellBox = await cell.boundingBox();
  expect(Math.round(desktopCellBox?.width ?? 0)).toBe(12);
  expect(Math.round(desktopCellBox?.height ?? 0)).toBe(12);
  await expect(calendar).toHaveCSS('column-gap', '3px');
});

test('keeps the Top sessions panel readable without horizontal overflow at desktop width', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 });
  await openHydratedReport(page);

  const topSessionsPanel = page
    .getByRole('heading', { level: 3, name: 'Top sessions' })
    .locator('xpath=ancestor::section[1]');
  await expect(topSessionsPanel).toBeVisible();
  expect(await topSessionsPanel.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    await topSessionsPanel.evaluate((element) => element.clientWidth),
  );
  expect(await topSessionsPanel.getByRole('button').count()).toBeGreaterThan(0);
});

test('selects the same heatmap day with mouse and keyboard', async ({ page }) => {
  const selectedDay = '2026-05-25';
  const assertSelectedDay = async () => {
    await waitForFocusedReportSettled(page);
    await expect(reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.locator('.period summary').click();
    const range = page.getByRole('region', { name: 'Report period' });
    await range.getByRole('button', { name: 'Choose a custom report period' }).click();
    await expect(page.getByRole('textbox', { name: 'From' })).toHaveValue(selectedDay);
    await expect(page.getByRole('textbox', { name: 'From' })).toHaveAttribute('placeholder', 'YYYY-MM-DD');
    await expect(page.getByRole('textbox', { name: 'To' })).toHaveValue(selectedDay);
    await expect(page.getByRole('textbox', { name: 'To' })).toHaveAttribute('placeholder', 'YYYY-MM-DD');
    await expect(range.getByText('May 25 → May 25, 2026 · 1 day', { exact: true })).toBeVisible();
  };
  const selectedCell = () =>
    page.getByRole('toolbar', { name: CALENDAR_NAME_PATTERN }).locator(`button[data-heatmap-day="${selectedDay}"]`);

  await openHydratedReport(page);
  await selectedCell().click();
  await assertSelectedDay();

  await openHydratedReport(page);
  await selectedCell().focus();
  await selectedCell().press('Enter');
  await assertSelectedDay();
});

test('mounts one Sessions surface across viewport changes without losing state', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 361 });
  await openHydratedReport(page);
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).click();
  // Sorting starts a new session query. Expand the campaign in the sorted window before resizing it.
  const mobileSort = page.getByRole('combobox', { name: 'Sort mobile session summaries' });
  await mobileSort.selectOption('fresh');
  await expect(page).toHaveURL(SORT_URL_PATTERN);
  await waitForFocusedReportSettled(page);
  await expect(mobileSort).toHaveValue('fresh');
  await page.getByRole('button', { name: 'Show children' }).click();
  await expect(page.locator('li[data-session-row-id][data-depth="1"]')).toHaveCount(2);

  await expect(page.locator('[data-session-surface="mobile"]')).toHaveCount(1);
  await expect(page.locator('[data-session-surface="desktop"]')).toHaveCount(0);
  await page.setViewportSize({ height: 900, width: 1024 });
  await expect(page.locator('[data-session-surface="desktop"]')).toHaveCount(1);
  await expect(page.locator('[data-session-surface="mobile"]')).toHaveCount(0);
  await expect(page.locator('tbody tr[data-depth="1"]')).toHaveCount(2);
  await expect(page).toHaveURL(SORT_URL_PATTERN);
  await page.getByRole('button', { exact: true, name: 'Tokens' }).click();
  await expect(page).toHaveURL(COLUMN_URL_PATTERN);
  await page.locator('tbody tr[data-depth]').first().locator('td').last().click();
  await expect(page.getByRole('dialog')).toBeVisible();

  await page.setViewportSize({ height: 800, width: 361 });
  await expect(page.locator('[data-session-surface="mobile"]')).toHaveCount(1);
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page).toHaveURL(SORT_URL_PATTERN);
  await expect(page).toHaveURL(COLUMN_URL_PATTERN);
  await page.setViewportSize({ height: 900, width: 1024 });
  await expect(page.getByRole('button', { exact: true, name: 'Tokens' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('tbody tr[data-depth="1"]')).toHaveCount(2);
  await page.keyboard.press('Escape');

  await expect(page.locator('[data-session-surface="desktop"]')).toHaveCount(1);
});

test('keeps sync limited to explicit file transfers', async ({ page }) => {
  let releaseUpload = (): void => undefined;
  const pendingUpload = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  await page.route('**/api/manual-merge/upload', async (route) => {
    await pendingUpload;
    await route.fulfill({
      body: JSON.stringify({
        data: {
          bundle: {
            generatedAt: '2026-07-30T12:00:00.000Z',
            machineId: 'peer-machine',
            machineLabel: 'Peer MacBook',
          },
          bytes: 2,
          confirmationToken: `v1.${'b'.repeat(64)}`,
          documentDigest: 'a'.repeat(64),
          kind: 'merge-preview',
          result: {
            deleted: 0,
            fleetChanged: true,
            inserted: 1,
            reactivated: 2,
            superseded: 0,
            unchanged: 0,
            updated: 2,
            warnings: 3,
          },
          rows: 3,
          warningCount: 3,
          warningItems: ['A row was skipped.', 'A second row was skipped.'],
        },
        ok: true,
      }),
      contentType: 'application/json',
      status: 200,
    });
  });
  await page.goto('/sync');

  await expect(page.getByRole('heading', { level: 1, name: 'Sync' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export current machine' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Machine fleet' })).toBeVisible();
  await expect(page.getByLabel('Machine fleet').getByText('Current machine', { exact: true })).toBeVisible();
  const fleetSection = page
    .getByRole('heading', { level: 2, name: 'Machine fleet' })
    .locator('xpath=ancestor::section[1]');
  const transferSection = page
    .getByRole('heading', { level: 2, name: 'Manual transfer' })
    .locator('xpath=ancestor::section[1]');
  await expect(transferSection).toBeVisible();
  // One machine has nothing to share the fleet with, so the share fact is omitted rather than shown as 100%.
  await expect(fleetSection.locator('[data-machine-fleet-share]')).toHaveCount(0);
  await expect(page.locator('main[data-route-shell="sync"] table')).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Machine contribution summaries' })).toHaveCount(0);
  const syncSections = page.locator('main[data-route-shell="sync"] > div > section');
  await expect(syncSections).toHaveCount(2);
  // The shared pageStack rhythm spaces the two Sync sections by one 16px step.
  await expect
    .poll(async () =>
      syncSections.evaluateAll((sections) => {
        const fleetBox = sections[0]?.getBoundingClientRect();
        const transferBox = sections[1]?.getBoundingClientRect();
        return fleetBox && transferBox ? Math.round(transferBox.top - fleetBox.bottom) : null;
      }),
    )
    .toBe(16);
  await page.setViewportSize({ height: 844, width: 361 });
  await expect(page.getByRole('list', { name: 'Machine contribution summaries' })).toHaveCount(0);
  const fileInput = page.locator('input[type="file"][accept=".json,application/json"]');
  const dropTarget = fileInput.locator('xpath=following-sibling::button[1]');
  await expect(dropTarget).toBeVisible();
  await expect(dropTarget).toContainText('Drop a merge file here or choose a file');
  // The Cursor export is a second explicit file action next to the merge drop zone. The synthetic
  // runtime cannot execute a real import, so this asserts the affordance, not a completed import.
  await expect(page.getByText('Cursor usage export')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import a Cursor usage CSV' })).toBeEnabled();
  await expect(page.locator('input[type="file"][accept=".csv,text/csv"]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Start LAN merge' })).toHaveCount(0);
  await expect(page.getByLabel('Scan host')).toHaveCount(0);
  await expect(page.getByText('Pair nearby machine')).toHaveCount(0);
  expect(await page.locator('main').innerText()).not.toMatch(UUID_PATTERN);

  await expect(fileInput).toBeEnabled();
  await fileInput.setInputFiles({ buffer: Buffer.from('{}'), mimeType: 'application/json', name: 'peer.json' });
  const progress = page.getByRole('progressbar', { name: 'Manual import upload progress' });
  await expect(progress).toBeVisible();
  await expect(progress).toHaveCSS('height', '6px');
  await expect(progress).toHaveCSS('border-top-width', '1px');
  await expect(progress).toHaveCSS('border-radius', '999px');
  await expect(dropTarget).toContainText('Drop a merge file here or choose a file');
  await expect(dropTarget).toHaveCSS('min-height', '180px');
  await expect(dropTarget).toHaveCSS('height', '180px');
  const dropTargetBox = await dropTarget.boundingBox();
  const progressBox = await progress.boundingBox();
  expect(dropTargetBox).not.toBeNull();
  expect(progressBox).not.toBeNull();
  expect(progressBox?.width).toBe(dropTargetBox?.width);
  expect(progressBox?.y).toBeGreaterThan((dropTargetBox?.y ?? 0) + (dropTargetBox?.height ?? 0));
  releaseUpload();
  await expect(page.getByText('Preview ready. Review the changes before confirming.')).toBeVisible();

  await expect(page.getByText('Review merge import')).toBeVisible();
  await expect(page.getByText('From Peer MacBook · generated Jul 30, 2026, 12:00')).toBeVisible();
  // Rows the merge brings back to active are named inside the preview, before Confirm, and the
  // sentence wraps at this narrow width instead of widening the panel past the viewport. The panel
  // sits in a grid track that grows with its content, so its own scroll width cannot show overflow:
  // the page's scroll width and the panel's right edge can.
  const previewPanel = page.locator('[data-merge-import-preview]');
  await expect(
    previewPanel.getByText(
      '2 of the updated rows were retired or superseded here and become active again. If this bundle is older than one you already merged, cancel.',
      { exact: true },
    ),
  ).toBeVisible();
  const previewGeometry = await previewPanel.evaluate((panel) => ({
    pageClientWidth: document.documentElement.clientWidth,
    pageScrollWidth: document.documentElement.scrollWidth,
    panelRight: panel.getBoundingClientRect().right,
    viewportWidth: window.innerWidth,
  }));
  expect(previewGeometry.pageScrollWidth).toBeLessThanOrEqual(previewGeometry.pageClientWidth);
  expect(previewGeometry.panelRight).toBeLessThanOrEqual(previewGeometry.viewportWidth);
  const warningSummary = page.locator('summary', { hasText: '3 warnings' });
  await expect(warningSummary).toBeVisible();
  await expect(page.getByText('A row was skipped.', { exact: true })).toBeHidden();
  await warningSummary.click();
  await expect(page.getByText('A row was skipped.', { exact: true })).toBeVisible();
  await expect(page.getByText('A second row was skipped.', { exact: true })).toBeVisible();
  await expect(page.getByText('and 1 more', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm import' })).toBeVisible();
});

/**
 * A merge preview's confirmation token is bound to the store generation, so any sibling mutation —
 * a machine rename, a Cursor import — makes it unconfirmable server-side. The UI's job is not to
 * leave an armed Confirm button in front of a proof that can now only fail.
 */
test('drops an armed merge preview after a sibling mutation invalidates its proof', async ({ page }) => {
  const previewBody = {
    data: {
      bundle: {
        generatedAt: '2026-07-30T12:00:00.000Z',
        machineId: 'peer-machine',
        machineLabel: 'Peer MacBook',
      },
      bytes: 2,
      confirmationToken: `v1.${'b'.repeat(64)}`,
      documentDigest: 'a'.repeat(64),
      kind: 'merge-preview',
      result: {
        deleted: 0,
        fleetChanged: true,
        inserted: 1,
        reactivated: 0,
        superseded: 0,
        unchanged: 0,
        updated: 0,
        warnings: 0,
      },
      rows: 1,
      warningCount: 0,
      warningItems: [],
    },
    ok: true,
  };
  await page.route('**/api/manual-merge/upload', async (route) => {
    const action = route.request().headers()['x-ai-usage-merge-action'];
    if (action === 'cursor') {
      await route.fulfill({
        body: JSON.stringify({
          data: { alreadyImported: false, artifactName: 'cursor-import.csv', kind: 'cursor-import' },
          ok: true,
        }),
        contentType: 'application/json',
        status: 200,
      });
      return;
    }
    await route.fulfill({ body: JSON.stringify(previewBody), contentType: 'application/json', status: 200 });
  });
  await page.route('**/rpc/sync/setMachineLabel', async (route) => {
    await route.fulfill({
      body: encodeRpcResponseBody({ machine: { id: 'e2e-current-machine', label: 'Renamed Machine' } }),
      contentType: 'application/json',
      status: 200,
    });
  });

  const mergeFile = { buffer: Buffer.from('{}'), mimeType: 'application/json', name: 'merge.json' };
  const cursorFile = { buffer: Buffer.from('Date,Model\n'), mimeType: 'text/csv', name: 'cursor.csv' };
  const mergeInput = page.locator('input[type="file"][accept=".json,application/json"]');
  const cursorInput = page.locator('input[type="file"][accept=".csv,text/csv"]');
  const confirmButton = page.getByRole('button', { name: 'Confirm import' });

  await page.goto('/sync');
  await expect(page.getByRole('heading', { level: 1, name: 'Sync' })).toBeVisible();

  // Both affordances only arm once the control connection reports itself available; acting
  // before that silently does nothing rather than failing.
  await expect(mergeInput).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Rename' })).toBeVisible();

  // A rename is the mutation furthest from the preview, and the one most likely to be treated as
  // unrelated to it.
  await mergeInput.setInputFiles(mergeFile);
  await expect(confirmButton).toBeVisible();
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Machine label').fill('Renamed Machine');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(confirmButton).toBeHidden();

  // Importing a Cursor export moves the generation too, even though it stages an artifact rather
  // than merging rows.
  await mergeInput.setInputFiles(mergeFile);
  await expect(confirmButton).toBeVisible();
  await cursorInput.setInputFiles(cursorFile);
  await expect(confirmButton).toBeHidden();
  // Dropping the stale preview must not also discard what the user just did. Remounting the
  // whole panel would clear this message along with the preview.
  await expect(
    page.getByText('Import staged as cursor-import.csv. Collection picks it up automatically.'),
  ).toBeVisible();
});

/**
 * Keyboard equivalence (ADR 0013): no rename step drops focus to the page body, and a completed
 * rename is announced, since the title it replaces is not where the focus lands.
 */
test('keeps focus on the machine rename controls and announces the new label', async ({ page }) => {
  let failNextRename = false;
  await page.route('**/rpc/sync/setMachineLabel', async (route) => {
    if (failNextRename) {
      failNextRename = false;
      await route.fulfill({
        body: encodeRpcResponseBody({
          code: 'Unavailable',
          data: {},
          defined: true,
          message: 'Renaming is unavailable.',
          status: 500,
        }),
        contentType: 'application/json',
        headers: { 'x-ai-usage-expected-error': 'shell-route' },
        status: 500,
      });
      return;
    }
    await route.fulfill({
      body: encodeRpcResponseBody({ machine: { id: 'e2e-current-machine', label: 'Renamed Machine' } }),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.goto('/sync');
  const rename = page.getByRole('button', { name: 'Rename' });
  const editor = page.locator('[data-machine-label-editor="editing"]');
  const field = page.getByRole('textbox', { name: 'Machine label' });
  const save = editor.getByRole('button', { exact: true, name: 'Save' });
  const announcement = page
    .getByRole('article')
    .filter({ hasText: 'Current machine' })
    .locator('[data-machine-label-announcement]');
  await expect(rename).toBeVisible();
  await expect(announcement).toBeEmpty();

  await rename.click();
  await expect(field).toBeFocused();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(rename).toBeFocused();

  await rename.click();
  await field.fill('Unreachable Machine');
  failNextRename = true;
  await save.click();
  await expect(editor.getByText('The machine could not be renamed.')).toBeVisible();
  await expect(field).toBeFocused();
  await expect(announcement).toBeEmpty();

  await field.fill('Renamed Machine');
  await save.click();
  await expect(rename).toBeFocused();
  await expect(announcement).toHaveText('Machine renamed to Renamed Machine.');
});

const OVERVIEW_REGION = '[data-report-region="overview"]';
const PANEL_REGION = '[data-report-region="panel"]';

/**
 * The region's frame (its ::after border) as painted: its style, its alpha (0 when no frame shows) and
 * its contrast against the page canvas. Chrome reports a transitioned colour in oklab or oklch, so a
 * 1×1 canvas paints it to sRGB.
 */
const regionFrame = (
  page: Page,
  regionSelector = OVERVIEW_REGION,
): Promise<{ alpha: number; contrast: number; style: string }> =>
  page.locator(regionSelector).evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('A 2D canvas is unavailable');
    }
    const painted = (color: string): number[] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const luminance = (rgba: number[]): number => {
      const [red = 0, green = 0, blue = 0] = rgba.slice(0, 3).map((value) => {
        const normalized = value / 255;
        return normalized <= 0.040_45 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const frameStyle = getComputedStyle(element, '::after');
    const frame = painted(frameStyle.borderTopColor);
    const canvas = luminance(painted(getComputedStyle(document.body).backgroundColor));
    const frameLuminance = luminance(frame);
    return {
      alpha: ((frame[3] ?? 0) / 255) * Number(frameStyle.opacity),
      contrast: (Math.max(frameLuminance, canvas) + 0.05) / (Math.min(frameLuminance, canvas) + 0.05),
      style: frameStyle.borderTopStyle,
    };
  });

/**
 * Watches the region turn stale and reads its frame (the ::after that paints the cue) in that same
 * task, before the browser renders a frame: the frame's own opacity transition must still be waiting
 * out its delay, so a fast filter change never flashes the frame. Returns a reader for the record.
 */
const watchFrameOnset = async (
  page: Page,
  regionSelector = OVERVIEW_REGION,
): Promise<() => Promise<{ delays: number[]; opacity: string; waiting: boolean[] } | null>> => {
  const recordKey = `__frameOnset:${regionSelector}`;
  await page.locator(regionSelector).evaluate((element, key) => {
    const observer = new MutationObserver(() => {
      if (!element.hasAttribute('data-report-stale')) {
        return;
      }
      observer.disconnect();
      // getAnimations() flushes the stale style, so the frame's transition is already listed.
      const frameTransitions = element
        .getAnimations({ subtree: true })
        .flatMap(({ effect }) =>
          effect instanceof KeyframeEffect && effect.target === element && effect.pseudoElement === '::after'
            ? [effect]
            : [],
        );
      Reflect.set(globalThis, key, {
        delays: frameTransitions.map((effect) => Number(effect.getTiming().delay)),
        opacity: getComputedStyle(element, '::after').opacity,
        // A transition still in its delay has not reached its start: its local time is before the delay.
        waiting: frameTransitions.map(
          (effect) => Number(effect.getComputedTiming().localTime ?? 0) < Number(effect.getTiming().delay),
        ),
      });
    });
    observer.observe(element, { attributeFilter: ['data-report-stale'], attributes: true });
  }, recordKey);
  return () => page.evaluate((key) => Reflect.get(globalThis, key) ?? null, recordKey);
};

const expectFrameWaitedAtOnset = async (
  readOnset: Awaited<ReturnType<typeof watchFrameOnset>>,
  page: Page,
  regionSelector = OVERVIEW_REGION,
): Promise<void> => {
  expect(await readOnset()).toEqual({ delays: [180], opacity: '0', waiting: [true] });
  expect(
    await page.locator(regionSelector).evaluate((element) => getComputedStyle(element, '::after').transitionDelay),
  ).toBe('0.18s');
};

/**
 * Once the request lands and the region is current again, the frame leaves at once: the 180 ms wait
 * belongs to the stale state only, so fresh figures are never framed as stale.
 */
const expectFrameLeavesAtOnce = async (page: Page, regionSelector = OVERVIEW_REGION): Promise<void> => {
  const region = page.locator(regionSelector);
  await expect(region).not.toHaveAttribute('data-report-stale');
  // A fade-out transition takes its delay from the current (after-change) style, so this computed
  // value is the fade-out's delay; it is a style state, not a timing sample, so it cannot race.
  expect(await region.evaluate((element) => getComputedStyle(element, '::after').transitionDelay)).toBe('0s');
  // With the duration pinned no timing function can keep the frame longer, so the curve is not pinned.
  expect(await region.evaluate((element) => getComputedStyle(element, '::after').transitionDuration)).toBe('0.12s');
};

/**
 * Where the overview's frame sits, in CSS pixels: its clearance below the chip row's lowest control
 * (the controls end where the region begins), its clearance above the region's first line of text,
 * its offsets from the region's bottom and sides, and how many chip-row controls were measured.
 */
const overviewFrameGeometry = (
  page: Page,
): Promise<{
  aboveFirstLine: number;
  belowControls: number;
  bottom: number;
  controls: number;
  left: number;
  right: number;
}> =>
  page.locator(OVERVIEW_REGION).evaluate((element) => {
    const region = element.getBoundingClientRect();
    const frame = getComputedStyle(element, '::after');
    const frameTop = region.top + Number.parseFloat(frame.top);
    const controls = [...document.querySelectorAll('[data-active-filters] button')];
    const controlsBottom = Math.max(...controls.map((control) => control.getBoundingClientRect().bottom));
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let firstLine = Number.POSITIVE_INFINITY;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!(node.textContent?.trim() && parent) || getComputedStyle(parent).position === 'absolute') {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.height > 0) {
        firstLine = Math.min(firstLine, box.top);
      }
    }
    return {
      aboveFirstLine: firstLine - (frameTop + Number.parseFloat(frame.borderTopWidth)),
      belowControls: frameTop - controlsBottom,
      bottom: Number.parseFloat(frame.bottom),
      controls: controls.length,
      left: Number.parseFloat(frame.left),
      right: Number.parseFloat(frame.right),
    };
  });

/**
 * A stale region keeps the figures the person goes on reading while a request is held or after it
 * failed, so its text keeps the contrast it has when current, and a dashed frame that stands out
 * from the canvas (WCAG 1.4.11, 3:1) marks it instead. Waits for the delayed transition to settle,
 * then scans the region for contrast and the whole page for every rule.
 */
const expectStaleRegionReadable = async (page: Page, regionSelector = OVERVIEW_REGION): Promise<void> => {
  const region = page.locator(regionSelector);
  await expect(region).toHaveAttribute('data-report-stale', 'true');
  await region.evaluate(async (element) => {
    // getAnimations() flushes pending style first, so the delayed transition is already listed.
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
    await document.fonts.ready;
  });
  const violationsOf = (results: Awaited<ReturnType<AxeBuilder['analyze']>>) =>
    results.violations.map((violation) => ({
      id: violation.id,
      nodes: violation.nodes.length,
      targets: violation.nodes.slice(0, 3).flatMap((node) => node.target),
    }));
  const regionScan = await new AxeBuilder({ page }).include(regionSelector).withRules(['color-contrast']).analyze();
  expect(violationsOf(regionScan)).toEqual([]);
  expect(violationsOf(await new AxeBuilder({ page }).analyze())).toEqual([]);
  const frame = await regionFrame(page, regionSelector);
  expect(frame.style).toBe('dashed');
  expect(frame.alpha).toBe(1);
  expect(frame.contrast).toBeGreaterThanOrEqual(3);
};

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a held filter request keeps the stale overview's text contrast in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
    await openHydratedReport(page);
    await expect(page.getByText('5 / 6 sessions', { exact: true })).toBeVisible();
    const region = page.locator(OVERVIEW_REGION);
    expect((await regionFrame(page)).alpha).toBe(0);
    // Forced colours repaint authored colours, so a current region must hide its frame by other means.
    await page.emulateMedia({ colorScheme, forcedColors: 'active' });
    expect((await regionFrame(page)).alpha).toBe(0);
    await page.emulateMedia({ colorScheme, forcedColors: 'none' });
    const readOnset = await watchFrameOnset(page);
    await controlFocusedResponse(page, 'arm');
    try {
      await page
        .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
        .fill('held-filter');
      await page.keyboard.press('Enter');
      await controlFocusedResponse(page, 'waitUntilBlocked');
      await expect(region).toHaveAttribute('aria-busy', 'true');
      await expectFrameWaitedAtOnset(readOnset, page);
      await expectStaleRegionReadable(page);
      // The frame clears the chip row above and the first line below without moving either.
      const geometry = await overviewFrameGeometry(page);
      // The chip row shows "Query: … ×" and "Clear all"; with no control the clearance would be infinite.
      expect(geometry.controls).toBeGreaterThan(0);
      expect(geometry.belowControls).toBeGreaterThanOrEqual(4);
      expect(geometry.aboveFirstLine).toBeGreaterThan(0);
      expect({ bottom: geometry.bottom, left: geometry.left, right: geometry.right }).toEqual({
        bottom: 0,
        left: -8,
        right: -8,
      });
    } finally {
      await controlFocusedResponse(page, 'release');
    }
    await expectFrameLeavesAtOnce(page);
    await expect.poll(async () => (await regionFrame(page)).alpha).toBe(0);
  });

  test(`a failed filter request keeps the stale overview's text contrast in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
    await openHydratedReport(page);
    await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
    const readOnset = await watchFrameOnset(page);
    await page
      .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
      .fill('failure-filter');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-report-refresh-error]')).toContainText(
      'The report request is temporarily unavailable.',
    );
    await expect(page.locator(OVERVIEW_REGION)).toHaveAttribute('aria-busy', 'false');
    await expectFrameWaitedAtOnset(readOnset, page);
    await expectStaleRegionReadable(page);
  });

  // The Sessions table and the Analysis panel share one panel region and the same stale treatment.
  for (const { destination, url } of [
    { destination: 'Sessions table', url: '/?tab=sessions' },
    { destination: 'Analysis panel', url: '/?tab=models' },
  ] as const) {
    test(`a held filter request keeps the stale ${destination}'s text contrast in ${colorScheme} mode`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
      await openHydratedReport(page, url);
      const region = page.locator(PANEL_REGION);
      await expect(region).toBeVisible();
      expect((await regionFrame(page, PANEL_REGION)).alpha).toBe(0);
      const readOnset = await watchFrameOnset(page, PANEL_REGION);
      await controlFocusedResponse(page, 'arm');
      try {
        await page
          .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
          .fill('held-filter');
        await page.keyboard.press('Enter');
        await controlFocusedResponse(page, 'waitUntilBlocked');
        await expect(region).toHaveAttribute('aria-busy', 'true');
        await expectFrameWaitedAtOnset(readOnset, page, PANEL_REGION);
        await expectStaleRegionReadable(page, PANEL_REGION);
      } finally {
        await controlFocusedResponse(page, 'release');
      }
      await expectFrameLeavesAtOnce(page, PANEL_REGION);
      await expect.poll(async () => (await regionFrame(page, PANEL_REGION)).alpha).toBe(0);
    });
  }
}
