import {
  HARNESS_FIXTURE_CREDENTIAL_REMOTE_SENTINEL,
  HARNESS_FIXTURE_DANGEROUS_URL_SENTINEL,
  HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL,
  HARNESS_FIXTURE_PROVIDER_STDERR_SENTINEL,
} from '@ai-usage/local-machine/testing/harness-home';
import { isRecord } from '@ai-usage/report-core/datasets';
import { prepareSessionQuery } from '@ai-usage/report-core/session-query';
import { collectionSourceDefinitions } from '@ai-usage/report-core/source-control';
import type { Locator, Page, Request } from '@playwright/test';
import { expect, reportViewsFor, test, waitForFocusedReportSettled } from './browser-test';
import { capturePlan073Smoke } from './plan073-smoke';
import {
  decodeRpcResponseBody,
  encodeRpcResponseBody,
  isRpcPathname,
  RPC_ROUTE_GLOB,
  rpcStringFieldValues,
} from './rpc-test-transport';
import { createServerStateNetworkTrace } from './server-state-network';
import { freezeSessionScrollCollectionSources, restoreCollectionSourceDefaults } from './session-scroll-source-control';

const NON_EMPTY_ATTRIBUTE_PATTERN = /.+/;
const SERIALIZED_GENERATED_AT_PATTERN = /generatedAt:"([^"]+)"/;
const API_VALUE_BUCKET_PATTERN = /API value: (?:≥ )?\$/;
const PROCESSED_TOKEN_BUCKET_PATTERN = /Processed tokens: [0-9,]+ tokens$/;
const SESSION_QUERY_FINGERPRINT_PATTERN = /^session-query-v1:[0-9a-f]{16}$/;
const SESSION_NEIGHBOR_FINGERPRINT_PATTERN = /^session-neighbor-v1:[0-9a-f]{16}$/;
const FOCUSED_OVERVIEW_FINGERPRINT_PREFIX = 'focused-overview-v1:';
const FOCUSED_OVERVIEW_FINGERPRINT_PATTERN = /^focused-overview-v1:[0-9a-f]{16}$/;
const PROJECT_COLUMN_PATTERN = /Project/;
const MATCHING_SESSIONS_PATTERN = /matching sessions$/;
const ROUNDS_TAB_PATTERN = /^Rounds · \d+$/;
const SOURCES_URL_PATTERN = /\/sources$/;
const SESSION_DETAIL_URL_PATTERN = /\/(sessions|campaigns)\//u;
const SESSION_PAGE_PATH = '/rpc/session/page';
/**
 * The seeded Claude transcript (`claude-fixture-025`) is id-titled; the default production profile's
 * Claude Desktop registry names it through its blocked root
 * (`packages/report-core/src/claude-desktop-sessions.test-fixture.ts`, which exports no title constant),
 * so the served revision shows that title with its own provenance note (plan 155, decision D1 (b)).
 */
const CLAUDE_DESKTOP_TITLE = 'Fixture: investigate checkout 3';
// The marker is named by its fact labels; the descriptions are in the explanation it opens.
const CLAUDE_DESKTOP_TITLE_PROVENANCE_PATTERN = /^Claude Desktop title(?:, |$)/;
/** The production fixture lists 205 root Session rows over two pages, so the last rendered index is 204. */
const LAST_LOADED_SESSION_ROW_INDEX = 204;
const EXPECTED_ENABLED_SOURCE_COUNT = collectionSourceDefinitions.filter(
  (definition) => definition.defaultEnabled,
).length;
const INITIAL_HTML_SECRET_SENTINELS = [
  HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL,
  HARNESS_FIXTURE_CREDENTIAL_REMOTE_SENTINEL,
  HARNESS_FIXTURE_DANGEROUS_URL_SENTINEL,
  HARNESS_FIXTURE_PROVIDER_STDERR_SENTINEL,
] as const;

interface CapturedRpcResponse {
  body: Promise<string>;
  /** For a Session page request: the fingerprint its own request body implies; null otherwise. */
  expectedPageFingerprint: string | null;
  status: number;
}

const SESSION_PAGE_RPC_SUFFIX = '/session/page';

const expectedPageFingerprintFor = (pathname: string, postData: string | null): string | null => {
  if (!pathname.endsWith(SESSION_PAGE_RPC_SUFFIX) || postData === null) {
    return null;
  }
  return prepareSessionQuery(decodeRpcResponseBody(postData)).fingerprint;
};

interface ProtocolIdentity {
  fingerprints: string[];
  revisions: string[];
}

interface ObservedRequest {
  readonly pathname: string;
  readonly resourceType: string;
  readonly startedAtEpochMs: number;
  readonly url: string;
}

const REPORT_BOOTSTRAP_PATH = '/rpc/report/revisionBootstrap';
const LIVE_ALL_TIME_CURRENT_FIRST_DAY = '2026-07-01T';
const LIVE_ALL_TIME_HISTORICAL_FIRST_DAY = '2025-01-01T';
const LIVE_ALL_TIME_HISTORICAL_FIRST_INSTANT = '2025-01-01T08:00:00.000Z';
const LIVE_ALL_TIME_QUIESCENCE_MS = 250;

/** Start action counts after the first source publication and its alias revalidation have completed. */
const openSettledProductionReport = async (page: Page, url = '/'): Promise<void> => {
  const pending = new Set<Request>();
  const observe = (request: Request): void => {
    if (isRpcPathname(new URL(request.url()).pathname)) {
      pending.add(request);
    }
  };
  const settle = (request: Request): void => {
    pending.delete(request);
  };
  page.on('request', observe);
  page.on('requestfinished', settle);
  page.on('requestfailed', settle);
  try {
    await page.goto(url);
    await expect(page.locator('[data-source-summary]')).toHaveAttribute(
      'data-source-summary-generation',
      NON_EMPTY_ATTRIBUTE_PATTERN,
    );
    await expect
      .poll(() => pending.size, { message: 'The initial source publication RPCs must settle before action counts' })
      .toBe(0);
    await waitForFocusedReportSettled(page);
  } finally {
    page.off('request', observe);
    page.off('requestfinished', settle);
    page.off('requestfailed', settle);
  }
};

const rewriteDateDomainFirst = (value: unknown, first: string): number => {
  if (Array.isArray(value)) {
    let rewritten = 0;
    for (const item of value) {
      rewritten += rewriteDateDomainFirst(item, first);
    }
    return rewritten;
  }
  if (!isRecord(value)) {
    return 0;
  }
  let rewritten = 0;
  const dateDomain = value.dateDomain;
  if (isRecord(dateDomain) && typeof dateDomain.first === 'string') {
    dateDomain.first = first;
    rewritten += 1;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'dateDomain') {
      rewritten += rewriteDateDomainFirst(child, first);
    }
  }
  return rewritten;
};

const writeCharacterization = (scenario: string, value: unknown): void => {
  process.stdout.write(`${JSON.stringify({ scenario, type: 'plan-069-gate-0', value })}\n`);
};

const countOccurrences = (value: string, needle: string): number => value.split(needle).length - 1;

const sortedCountRecord = (values: readonly string[]): Record<string, number> => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort(([left], [right]) => left.localeCompare(right)));
};

const protocolIdentityFrom = (body: string): ProtocolIdentity => ({
  fingerprints: rpcStringFieldValues(body, 'requestFingerprint'),
  revisions: rpcStringFieldValues(body, 'revision'),
});

const expectExactProtocolIdentity = (
  body: string,
  revision: string,
  fingerprintPattern: RegExp,
  expectedFingerprint?: string,
): void => {
  const identity = protocolIdentityFrom(body);
  expect(identity.fingerprints.length).toBeGreaterThan(0);
  expect(identity.revisions.length).toBeGreaterThan(0);
  expect(new Set(identity.revisions)).toEqual(new Set([revision]));
  for (const fingerprint of identity.fingerprints) {
    expect(fingerprint).toMatch(fingerprintPattern);
    if (expectedFingerprint !== undefined) {
      expect(fingerprint).toBe(expectedFingerprint);
    }
  }
};

test('renders the report timeline on the initial production Overview', async ({ page }) => {
  const serverStateTrace = createServerStateNetworkTrace(page);
  const observedRequests: ObservedRequest[] = [];
  const pendingServerQueries = new Set<Request>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    observedRequests.push({
      pathname: url.pathname,
      resourceType: request.resourceType(),
      startedAtEpochMs: request.timing().startTime,
      url: `${url.pathname}${url.search}`,
    });
    if (isRpcPathname(url.pathname) && request.resourceType() !== 'eventsource') {
      pendingServerQueries.add(request);
    }
  });
  const settleServerQuery = (request: Request): void => {
    if (isRpcPathname(new URL(request.url()).pathname) && request.resourceType() !== 'eventsource') {
      pendingServerQueries.delete(request);
    }
  };
  page.on('requestfinished', settleServerQuery);
  page.on('requestfailed', settleServerQuery);

  const initialResponse = await page.request.get('/');
  const initialHtml = await initialResponse.text();
  expect(initialResponse.ok()).toBe(true);
  expect(initialHtml).toContain('Usage overview');
  expect(initialHtml).not.toContain('Loading report data');
  expect(initialHtml).toContain('focused-overview-v1:');
  // Useful bounded report/query data belongs in SSR. Only explicit secret-bearing
  // fixture values are forbidden from the serialized initial HTML.
  for (const secretSentinel of INITIAL_HTML_SECRET_SENTINELS) {
    expect(initialHtml).not.toContain(secretSentinel);
  }

  await page.addInitScript(() => {
    Reflect.set(globalThis, '__aiUsageFalseEmptyRange', false);
    let hydrationObserver: MutationObserver | undefined;
    const recordHydration = () => {
      if (
        Reflect.get(globalThis, '__aiUsageHydratedAtEpochMs') === undefined &&
        document.querySelector('main[data-hydrated="true"]')
      ) {
        Reflect.set(globalThis, '__aiUsageHydratedAtEpochMs', performance.timeOrigin + performance.now());
        hydrationObserver?.disconnect();
      }
    };
    const recordFalseEmptyRange = () => {
      if (document.body?.textContent?.includes('No dated sessions match the current filters')) {
        Reflect.set(globalThis, '__aiUsageFalseEmptyRange', true);
      }
    };
    new MutationObserver(recordFalseEmptyRange).observe(document, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    hydrationObserver = new MutationObserver(recordHydration);
    hydrationObserver.observe(document, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        recordFalseEmptyRange();
        recordHydration();
      },
      { once: true },
    );
  });
  const overviewGate = Promise.withResolvers<void>();
  let rpcRequestCount = 0;
  await page.route(RPC_ROUTE_GLOB, async (route) => {
    rpcRequestCount++;
    // A cold source-control bootstrap may return one pending manifest before
    // report-published prompts the exact-revision owner to retry.
    if (rpcRequestCount <= 3) {
      await route.continue();
      return;
    }
    await overviewGate.promise;
    await route.continue();
  });
  const navigationStartedAt = performance.now();
  const navigationResponse = await page.goto('/');
  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible();
  const navigationToHydratedMs = performance.now() - navigationStartedAt;
  const dateRange = page.locator('.period');
  const activity = page.getByRole('region', { name: 'Activity' });
  try {
    await expect(dateRange).toContainText('Jun 3 → Jul 03, 2026');
    await expect(dateRange).toContainText('Jul 03, 2026');
    await expect(dateRange.getByText('Loading report range…', { exact: true })).toHaveCount(0);
  } finally {
    overviewGate.resolve();
  }
  await expect(
    activity.getByRole('button', { name: 'Inspect activity timeline. Use arrow keys to inspect days.' }),
  ).toBeVisible({ timeout: 5000 });
  await expect(page.getByText('No dated sessions match the current filters')).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(globalThis, '__aiUsageFalseEmptyRange'))).toBe(false);
  await expect.poll(() => pendingServerQueries.size).toBe(0);

  if (!navigationResponse) {
    throw new Error('Initial production navigation did not return a document response.');
  }
  const documentTiming = navigationResponse.request().timing();
  const hydratedAtEpochMs = await page.evaluate(() => Reflect.get(globalThis, '__aiUsageHydratedAtEpochMs'));
  if (typeof hydratedAtEpochMs !== 'number') {
    throw new Error('Initial production navigation did not expose its hydration timestamp.');
  }
  const requestUrls = observedRequests.map(({ url }) => url);
  const duplicateUrls = Object.entries(sortedCountRecord(requestUrls))
    .filter(([, count]) => count > 1)
    .map(([url, count]) => ({ count, url }));
  const bootstrapRequestsAfterHydration = observedRequests
    .filter(
      ({ pathname, startedAtEpochMs }) => pathname === REPORT_BOOTSTRAP_PATH && startedAtEpochMs >= hydratedAtEpochMs,
    )
    .map(({ url }) => url)
    .sort();
  // One dehydrated Query entry serializes the identity once in queryKey and once in queryHash.
  const dehydratedBootstrapKeyOccurrenceCount = countOccurrences(initialHtml, 'report-bootstrap');
  const pendingNonSseServerQueries = [...pendingServerQueries].map((request) => request.url()).sort();

  expect(documentTiming.responseStart).toBeGreaterThanOrEqual(0);
  expect(documentTiming.responseEnd).toBeGreaterThanOrEqual(documentTiming.responseStart);
  expect(bootstrapRequestsAfterHydration).toEqual([]);
  expect(dehydratedBootstrapKeyOccurrenceCount).toBe(2);
  expect(pendingNonSseServerQueries).toEqual([]);
  process.stdout.write(
    `${JSON.stringify({
      bootstrapRequestsAfterHydration,
      dehydratedBootstrapKeyOccurrenceCount,
      documentCompletionMs: documentTiming.responseEnd,
      documentTtfbMs: documentTiming.responseStart,
      duplicateUrls,
      navigationToHydratedMs,
      pendingNonSseServerQueries,
      requestClasses: sortedCountRecord(observedRequests.map(({ resourceType }) => resourceType)),
      ssrHtmlBytes: new TextEncoder().encode(initialHtml).byteLength,
      totalRequestCount: observedRequests.length,
      type: 'production-overview-ssr-hydration',
      serverStateCounts: serverStateTrace.counts(),
    })}\n`,
  );
  serverStateTrace.dispose();
});

test('upgrades a live all-time Day cache exactly once after the date domain resolves to Week', async ({
  page,
  request,
  baseURL,
}) => {
  const trace = createServerStateNetworkTrace(page);
  const releaseUpgrade = Promise.withResolvers<void>();
  const upgradeResponseBodies: string[] = [];
  let initialDocumentHtml = '';
  let initialDomainRewriteCount = 0;
  let fixtureGeneratedAt = '';
  let settledRevision = '';

  await expect
    .poll(async () => {
      const response = await page.request.get('/?range=all');
      const body = await response.text();
      fixtureGeneratedAt = body.match(SERIALIZED_GENERATED_AT_PATTERN)?.[1] ?? '';
      return (
        response.ok() &&
        fixtureGeneratedAt.length > 0 &&
        body.includes('Harness · Day · Estimated API-equivalent value') &&
        body.includes(LIVE_ALL_TIME_CURRENT_FIRST_DAY)
      );
    })
    .toBe(true);

  await page.route(
    (url) => url.pathname === '/' && url.searchParams.get('range') === 'all',
    async (route) => {
      const response = await route.fetch();
      initialDocumentHtml = await response.text();
      initialDomainRewriteCount = initialDocumentHtml.split(LIVE_ALL_TIME_CURRENT_FIRST_DAY).length - 1;
      await route.fulfill({
        body: initialDocumentHtml.replaceAll(LIVE_ALL_TIME_CURRENT_FIRST_DAY, LIVE_ALL_TIME_HISTORICAL_FIRST_DAY),
        response,
      });
    },
  );
  await page.route(
    (url) => url.pathname === REPORT_BOOTSTRAP_PATH,
    async (route) => {
      const response = await route.fetch();
      const decoded = decodeRpcResponseBody(await response.text());
      expect(rewriteDateDomainFirst(decoded, LIVE_ALL_TIME_HISTORICAL_FIRST_INSTANT)).toBeGreaterThan(0);
      await route.fulfill({ body: encodeRpcResponseBody(decoded), response });
    },
  );
  await page.route('**/rpc/report/focusedOverview', async (route) => {
    expect(rpcStringFieldValues(route.request().postData() ?? '', 'revision')).toEqual([settledRevision]);
    const response = await route.fetch();
    const decoded = decodeRpcResponseBody(await response.text());
    expect(rewriteDateDomainFirst(decoded, LIVE_ALL_TIME_HISTORICAL_FIRST_INSTANT)).toBeGreaterThan(0);
    const body = encodeRpcResponseBody(decoded);
    upgradeResponseBodies.push(body);
    await releaseUpgrade.promise;
    await route.fulfill({ body, response });
  });

  try {
    // This asserts one acquisition for one revision; a cadence publication is a different query.
    settledRevision = await freezeSessionScrollCollectionSources(request, baseURL!);
    // The production fixture owns server time; hydration must use that clock too.
    await page.clock.setFixedTime(new Date(fixtureGeneratedAt));
    await page.goto('/?range=all');
    await expect.poll(() => upgradeResponseBodies.length, { message: 'The Week upgrade must begin' }).toBe(1);

    expect(initialDomainRewriteCount).toBeGreaterThan(0);
    expect(initialDocumentHtml).toContain('Harness · Day · Estimated API-equivalent value');
    expect(initialDocumentHtml).toContain('Auto (Day)');
    const initialFingerprints = new Set(
      [...initialDocumentHtml.matchAll(/requestFingerprint[=:]"(focused-overview-v1:[0-9a-f]{16})"/g)].map(
        ([, fingerprint]) => fingerprint,
      ),
    );
    expect(initialFingerprints.size).toBe(1);

    const completeOutput = page.locator('[data-report-complete-output]');
    const changedRegion = page.locator('[data-report-region="overview"]');
    const activity = page.getByRole('region', { name: 'Activity' });
    const chartOptions = activity.locator('details[aria-label="Explore activity"]');
    await expect(changedRegion).toHaveAttribute('data-report-stale', 'true');
    await expect(completeOutput).not.toHaveAttribute('data-report-stale');
    await expect(page.locator('[data-report-refresh-pending]')).toHaveText('Updating report…');
    await expect(activity.getByText('Harness · Week · Estimated API-equivalent value', { exact: true })).toBeVisible();
    await chartOptions.locator('summary').click();
    await expect(chartOptions.getByRole('radio', { exact: true, name: 'Auto (Week)' })).toBeChecked();

    const pendingFocusedRequests = trace.records().filter(({ operation }) => operation === 'report.focusedOverview');
    expect(pendingFocusedRequests).toHaveLength(1);
    expect(pendingFocusedRequests[0]).toMatchObject({ owner: 'web-query-browser' });
    const upgradeFingerprints = new Set(
      upgradeResponseBodies.flatMap((body) => rpcStringFieldValues(body, 'requestFingerprint')),
    );
    expect(upgradeFingerprints.size).toBe(1);
    const upgradeFingerprint = [...upgradeFingerprints][0];
    expect(upgradeFingerprint).toMatch(FOCUSED_OVERVIEW_FINGERPRINT_PATTERN);
    expect(initialFingerprints.has(upgradeFingerprint ?? '')).toBe(false);

    releaseUpgrade.resolve();
    await waitForFocusedReportSettled(page);
    await expect(chartOptions.getByRole('radio', { exact: true, name: 'Auto (Week)' })).toBeChecked();
    await expect(activity.getByText('Harness · Week · Estimated API-equivalent value', { exact: true })).toBeVisible();
    await expect(completeOutput).not.toHaveAttribute('data-report-stale');
    await expect(changedRegion).not.toHaveAttribute('data-report-stale');
    await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);

    await page.waitForTimeout(LIVE_ALL_TIME_QUIESCENCE_MS);
    expect(trace.records().filter(({ operation }) => operation === 'report.focusedOverview')).toHaveLength(1);
    expect(trace.counts().routeData).toBe(0);
    expect(upgradeResponseBodies).toHaveLength(1);
  } finally {
    releaseUpgrade.resolve();
    trace.dispose();
    await page.close();
    // Other production tests exercise the fixture's normal enabled collection sources.
    await restoreCollectionSourceDefaults(request, baseURL!);
  }
});

test('switches production Activity metrics without a business request', async ({ page }) => {
  const serverStateTrace = createServerStateNetworkTrace(page);
  await openSettledProductionReport(page);

  const activity = page.getByRole('region', { name: 'Activity' });
  const metricControl = activity.getByRole('group', { name: 'Activity metric' });
  const apiValue = metricControl.getByRole('button', { exact: true, name: 'API value' });
  const tokens = metricControl.getByRole('button', { exact: true, name: 'Tokens' });
  const overview = page.locator('[data-report-overview]');
  const firstBucket = activity.locator('[data-report-range-part="chart"]').getByRole('img').first();
  await expect(apiValue).toHaveAttribute('aria-pressed', 'true');
  await expect(firstBucket).toHaveAccessibleName(API_VALUE_BUCKET_PATTERN);
  const costLabel = await firstBucket.getAttribute('aria-label');
  const initialUrl = page.url();
  await expect(overview).toHaveAttribute('data-report-revision', NON_EMPTY_ATTRIBUTE_PATTERN);
  const revision = await overview.getAttribute('data-report-revision');
  expect(revision).not.toBeNull();

  serverStateTrace.checkpoint('activity-metric-toggle');
  await tokens.click();
  await expect(tokens).toHaveAttribute('aria-pressed', 'true');
  await expect(firstBucket).toHaveAccessibleName(PROCESSED_TOKEN_BUCKET_PATTERN);
  expect(await firstBucket.getAttribute('aria-label')).not.toBe(costLabel);

  await apiValue.click();
  await expect(apiValue).toHaveAttribute('aria-pressed', 'true');
  await expect(firstBucket).toHaveAttribute('aria-label', costLabel ?? '');
  expect(page.url()).toBe(initialUrl);
  await expect(overview).toHaveAttribute('data-report-revision', revision ?? '');
  expect(serverStateTrace.counts('activity-metric-toggle')).toEqual({
    operations: {},
    owners: {},
    routeData: 0,
    totalRpc: 0,
  });
  serverStateTrace.dispose();
});

test('reuses the current revision bootstrap across Sessions filter and sort without route-load duplicates', async ({
  page,
}) => {
  const trace = createServerStateNetworkTrace(page);
  const browserBootstrapRequests: string[] = [];
  const routeDataRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === REPORT_BOOTSTRAP_PATH) {
      browserBootstrapRequests.push(`${url.pathname}${url.search}`);
    } else if (url.pathname.endsWith('/__data.json')) {
      routeDataRequests.push(`${url.pathname}${url.search}`);
    }
  });

  await openSettledProductionReport(page, '/?tab=sessions');
  await expect(page.locator('[data-session-surface="desktop"]')).toBeVisible();
  trace.checkpoint('session-actions');
  browserBootstrapRequests.length = 0;
  routeDataRequests.length = 0;

  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  const filteredSessionsResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === SESSION_PAGE_PATH,
  );
  await search.fill('codex');
  await search.press('Enter');
  await filteredSessionsResponse;
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('codex');
  await expect.poll(() => browserBootstrapRequests.length).toBe(0);
  await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  await expect.poll(() => trace.counts('session-actions').operations['session.page'] ?? 0).toBe(1);
  await expect.poll(() => trace.counts('session-actions').operations['report.activityRange']).toBe(1);
  expect(browserBootstrapRequests).toHaveLength(0);

  const sortedSessionsResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === SESSION_PAGE_PATH,
  );
  await page.getByRole('columnheader', { name: PROJECT_COLUMN_PATTERN }).getByRole('button').click();
  await sortedSessionsResponse;
  await expect.poll(() => new URL(page.url()).searchParams.get('sort') ?? '').toContain('project');
  await expect.poll(() => browserBootstrapRequests.length).toBe(0);
  await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  await expect.poll(() => trace.counts('session-actions').operations['session.page'] ?? 0).toBe(2);
  expect(browserBootstrapRequests).toHaveLength(0);
  expect(routeDataRequests).toEqual([]);
  const counts = trace.counts('session-actions');
  // Search changes the scene selection. Sorting only changes the Sessions page.
  expect(counts.operations).toEqual({ 'report.activityRange': 1, 'report.focusedOverview': 1, 'session.page': 2 });
  expect(counts.routeData).toBe(0);
  writeCharacterization('sessions-filter-sort', counts);
  trace.dispose();
});

test('records destination request counts and report DOM identity', async ({ page }) => {
  const trace = createServerStateNetworkTrace(page);
  await openSettledProductionReport(page);
  const workspace = page.locator('[data-report-workspace]');
  const graph = page.locator('[data-report-range-part="chart"]');
  await expect(workspace).toBeVisible();
  await expect(graph).toBeVisible();
  await workspace.evaluate((element) => element.setAttribute('data-plan-069-workspace', 'baseline'));
  await graph.evaluate((element) => element.setAttribute('data-plan-069-graph', 'baseline'));
  trace.checkpoint('destination-navigation');

  const views = reportViewsFor(page);
  await views.getByRole('link', { exact: true, name: 'Analysis' }).click();
  await expect(page.getByRole('heading', { exact: true, name: 'Models' })).toBeVisible();
  await views.getByRole('link', { exact: true, name: 'Sessions' }).click();
  await expect(page.locator('[data-session-surface="desktop"]')).toBeVisible();
  await views.getByRole('link', { exact: true, name: 'Overview' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Advanced analysis' })).toBeVisible();

  await expect(workspace).toHaveAttribute('data-plan-069-workspace', 'baseline');
  const graphIdentity = await page.locator('[data-report-range-part="chart"]').getAttribute('data-plan-069-graph');
  const counts = trace.counts('destination-navigation');
  expect(counts.operations).toEqual({
    'report.focusedBreakdown': 1,
    'report.focusedOverview': 1,
    'session.page': 1,
  });
  expect(counts.routeData).toBe(0);
  writeCharacterization('overview-breakdown-sessions-overview', {
    counts,
    graphRetainedAcrossDestinations: graphIdentity === 'baseline',
    workspaceRetainedAcrossDestinations: true,
  });
  trace.dispose();
});

test('production SSR keeps an expanding Sessions search scoped for typed suggestions', async ({ page }) => {
  const text = 'İ'.repeat(512);
  await openSettledProductionReport(page, `/?tab=sessions&q=${encodeURIComponent(text)}`);
  await expect(page.getByTitle('Clear Query filter')).toContainText(text);
  await expect(
    page
      .getByRole('region', { name: 'Report table region' })
      .getByText('No sessions match these filters', { exact: false }),
  ).toBeVisible();
  const search = page.getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' });
  const suggestion = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/rpc/report/focusedBreakdown' &&
      Boolean(response.request().postData()?.includes('partitionText')),
  );
  await search.fill('codex');
  const reply = await suggestion;
  expect(reply.ok()).toBe(true);
  expect(decodeRpcResponseBody(reply.request().postData() ?? '')).toMatchObject({
    query: { filters: { query: text } },
    partitionText: 'codex',
    partition: [],
  });
  expect(decodeRpcResponseBody(await reply.text())).toMatchObject({ ok: true, data: { partitions: [] } });
  await expect(search).toBeFocused();
  await search.press('Escape');
  await page.getByTitle('Clear Query filter').click();
  await expect(page.locator('[data-session-surface="desktop"]')).toBeVisible();
});

test('records filter range sort and history request counts without route data', async ({ page }) => {
  const trace = createServerStateNetworkTrace(page);
  await openSettledProductionReport(page, '/?tab=sessions');
  const workspace = page.locator('[data-report-workspace]');
  await expect(page.locator('[data-session-surface="desktop"]')).toBeVisible();
  await workspace.evaluate((element) => element.setAttribute('data-plan-069-workspace', 'history'));
  trace.checkpoint('filter-range-sort-history');

  const search = page.getByRole('combobox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  const filteredSessionsResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === SESSION_PAGE_PATH,
  );
  await search.fill('codex');
  await search.press('Enter');
  await filteredSessionsResponse;
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('codex');
  await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  const sortedSessionsResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === SESSION_PAGE_PATH,
  );
  await page.getByRole('columnheader', { name: PROJECT_COLUMN_PATTERN }).getByRole('button').click();
  await sortedSessionsResponse;
  await expect.poll(() => new URL(page.url()).searchParams.get('sort')).not.toBeNull();
  await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  const rangedSessionsResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === SESSION_PAGE_PATH,
  );
  await page.locator('[data-dashboard-filter-stack] .period summary').click();
  await page.getByRole('region', { name: 'Report period' }).getByRole('button', { exact: true, name: '7d' }).click();
  await rangedSessionsResponse;
  await expect.poll(() => new URL(page.url()).searchParams.get('range')).not.toBeNull();
  await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  const rangedUrl = page.url();

  await page.goBack();
  await expect(page).not.toHaveURL(rangedUrl);
  await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(rangedUrl);
  await expect(page.locator('[data-report-refresh-pending]')).toHaveCount(0);

  await expect(workspace).toHaveAttribute('data-plan-069-workspace', 'history');
  const counts = trace.counts('filter-range-sort-history');
  // Filter, sort, and range have distinct semantic query identities. History reuses those
  // completed entries without adding route data or another Sessions request. The scene reads
  // activity once for the text filter and once for the new period.
  expect(counts.operations).toEqual({
    'report.activityRange': 2,
    'report.focusedOverview': 2,
    'session.page': 3,
  });
  expect(counts.routeData).toBe(0);
  writeCharacterization('filter-range-sort-back-forward', {
    counts,
    workspaceRetainedAcrossHistory: true,
  });
  trace.dispose();
});

test('records one exact expiry and one failed background refresh while retaining the complete report', async ({
  page,
}) => {
  const trace = createServerStateNetworkTrace(page);
  await openSettledProductionReport(page);
  const workspace = page.locator('[data-report-workspace]');
  const completeOutput = page.locator('[data-report-complete-output]');
  await expect(completeOutput).toBeVisible();
  await workspace.evaluate((element) => element.setAttribute('data-plan-069-workspace', 'last-good'));

  let interceptedOutcome: 'QueryFailed' | 'RevisionExpired' = 'RevisionExpired';
  let interceptedCount = 0;
  await page.route('**/rpc/report/focusedOverview', async (route) => {
    interceptedCount += 1;
    // Two expired answers (the read and its one retry at a fresh descriptor), then one failed refresh.
    if (interceptedCount > 3) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const identity = protocolIdentityFrom(await response.text());
    const revision = identity.revisions[0];
    const requestFingerprint = identity.fingerprints[0];
    if (!(revision && requestFingerprint)) {
      throw new Error('The intercepted focused Overview response did not expose exact identity.');
    }
    await route.fulfill({
      body: encodeRpcResponseBody({
        error: { message: `Characterized ${interceptedOutcome}`, revision, tag: interceptedOutcome },
        ok: false,
        requestFingerprint,
        revision,
      }),
      contentType: 'application/json',
      status: 200,
    });
  });

  trace.checkpoint('expiry');
  await page.locator('[data-dashboard-filter-stack] .period summary').click();
  await page.getByRole('region', { name: 'Report period' }).getByRole('button', { exact: true, name: '7d' }).click();
  await expect(page.locator('[data-report-refresh-error]')).toBeVisible();
  await expect(completeOutput).toBeVisible();
  await expect(workspace).toHaveAttribute('data-plan-069-workspace', 'last-good');
  const expiryCounts = trace.counts('expiry');
  // A failed exact read is never cached, so the one retry at a fresh descriptor asks for the Overview
  // again even when the bootstrap names the same revision (plan 138, packet A). The new period is a
  // new selection for the shell's scene: one activity range read.
  expect(expiryCounts.operations).toEqual({
    'report.activityRange': 1,
    'report.focusedOverview': 2,
    'report.revisionBootstrap': 1,
  });
  writeCharacterization('exact-revision-expiry', expiryCounts);

  interceptedOutcome = 'QueryFailed';
  trace.checkpoint('background-failure');
  const chartOptions = page.getByRole('region', { name: 'Activity' }).locator('details[aria-label="Explore activity"]');
  await chartOptions.locator('summary').click();
  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Model' });
  await expect(page.locator('[data-selection-groups] > summary')).toContainText('Model');
  await expect(page.locator('[data-report-refresh-error]')).toBeVisible();
  await expect(completeOutput).toBeVisible();
  await expect(workspace).toHaveAttribute('data-plan-069-workspace', 'last-good');
  const failureCounts = trace.counts('background-failure');
  // The model groups have their own breakdown read alongside the failed Overview refresh.
  expect(failureCounts.operations).toEqual({ 'report.focusedBreakdown': 1, 'report.focusedOverview': 1 });
  writeCharacterization('failed-background-refresh', failureCounts);
  trace.dispose();
});

test('provides one accessible responsive source-control surface', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');
  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible();

  // Collection status lives in the workspace header on every width, not in the mobile Filters panel.
  await expect(page.locator('[data-dashboard-filter-stack] [data-source-summary]')).toHaveCount(0);
  const collectionStatus = page.getByRole('banner').getByRole('button', { name: 'Collection status' });
  await expect(collectionStatus).toBeVisible();
  await collectionStatus.focus();
  await expect(collectionStatus).toBeFocused();
  await collectionStatus.press('Enter');
  const details = page.getByRole('dialog', { name: 'Collection details' });
  await expect(details).toBeVisible();
  await page.keyboard.press('Tab');
  const viewSources = details.getByRole('link', { name: 'View sources' });
  await expect(viewSources).toBeFocused();
  await viewSources.press('Enter');

  await expect(page).toHaveURL(SOURCES_URL_PATTERN);
  await expect(page.getByRole('heading', { level: 1, name: 'Sources' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Sessions' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Provider usage' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Enrichments' })).toBeVisible();
  const healthySources = page.locator('[data-healthy-source-summary]');
  await expect(healthySources).toHaveJSProperty('open', false);
  await healthySources.locator('summary').click();
  await expect(healthySources).toHaveJSProperty('open', true);
  await expect(page.getByRole('checkbox', { name: 'Enabled' })).toHaveCount(EXPECTED_ENABLED_SOURCE_COUNT);
  await expect(page.getByText('codex.sessions', { exact: true })).toBeVisible();

  const detectAll = page.getByRole('button', { name: 'Detect all' });
  await expect(detectAll).toBeEnabled();
  await detectAll.focus();
  await expect(detectAll).toBeFocused();
});

test('keeps the Report range mounted while focused chart options refresh', async ({ page }) => {
  await page.goto('/');
  // The server places the controls in the route. Track the live header instance after hydration.
  const dateRange = page.locator('[data-workspace-topbar] .period');
  const activity = page.getByRole('region', { name: 'Activity' });
  const timeline = activity.getByRole('button', {
    name: 'Inspect activity timeline. Use arrow keys to inspect days.',
  });
  await expect(timeline).toBeVisible({ timeout: 5000 });
  const advancedAnalysis = page.getByRole('region', { name: 'Advanced analysis' });
  await expect(advancedAnalysis.getByRole('heading', { level: 4, name: 'Punchcard' })).toBeVisible();
  await dateRange.evaluate((element) => element.setAttribute('data-stability-marker', 'original-range'));
  await timeline.evaluate((element) => element.setAttribute('data-stability-marker', 'original-chart'));
  await page.route(RPC_ROUTE_GLOB, async (route) => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 250);
    });
    await route.continue();
  });
  const chartOptions = activity.locator('details[aria-label="Explore activity"]');
  await chartOptions.locator('summary').click();
  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Model' });
  await expect(dateRange).toHaveAttribute('data-stability-marker', 'original-range', { timeout: 1000 });
  await expect(timeline).toHaveAttribute('data-stability-marker', 'original-chart');
  await expect(dateRange).toHaveAttribute('data-stability-marker', 'original-range');
  await expect(timeline).toHaveAttribute('data-stability-marker', 'original-chart');
  await expect(advancedAnalysis.getByRole('heading', { level: 4, name: 'Punchcard' })).toBeVisible();
});

test('keeps the last complete report visible while the report range changes', async ({ page }) => {
  await page.goto('/');
  const dateRange = page.locator('[data-workspace-topbar] .period');
  const timeline = page.getByRole('region', { name: 'Activity' }).getByRole('button', {
    name: 'Inspect activity timeline. Use arrow keys to inspect days.',
  });
  await expect(timeline).toBeVisible({ timeout: 5000 });
  await dateRange.evaluate((element) => element.setAttribute('data-stability-marker', 'original-range'));
  await timeline.evaluate((element) => element.setAttribute('data-stability-marker', 'original-chart'));

  const overviewGate = Promise.withResolvers<void>();
  await page.route(RPC_ROUTE_GLOB, async (route) => {
    await overviewGate.promise;
    await route.continue();
  });

  try {
    await dateRange.locator('summary').click();
    await dateRange.getByRole('button', { exact: true, name: '7d' }).click();
    await expect(dateRange).toHaveAttribute('data-stability-marker', 'original-range');
    await expect(timeline).toHaveAttribute('data-stability-marker', 'original-chart');
    await expect(dateRange.getByText('Loading report range…', { exact: true })).toHaveCount(0);
    await expect(dateRange.getByText('No dated sessions match the current filters', { exact: true })).toHaveCount(0);
  } finally {
    overviewGate.resolve();
  }

  await dateRange.locator('summary').click();
  await expect(dateRange.getByRole('button', { exact: true, name: '7d' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dateRange).toContainText('Jun 26 → Jul 03, 2026 · 8 days');
  await expect(timeline).toHaveAttribute('data-stability-marker', 'original-chart');
});

test('hydrates and automatically pages Sessions through the production revision protocol', async ({ page }) => {
  const rpcResponses: CapturedRpcResponse[] = [];
  page.on('response', (response) => {
    const pathname = new URL(response.url()).pathname;
    if (isRpcPathname(pathname)) {
      rpcResponses.push({
        body: response.text().catch(() => ''),
        expectedPageFingerprint: expectedPageFingerprintFor(pathname, response.request().postData()),
        status: response.status(),
      });
    }
  });
  const overviewResponseCount = async (): Promise<number> =>
    (await Promise.all(rpcResponses.map(({ body }) => body))).filter((body) =>
      body.includes(FOCUSED_OVERVIEW_FINGERPRINT_PREFIX),
    ).length;

  const initialDocumentResponse = await page.request.get('/?tab=sessions');
  const initialDocumentHtml = await initialDocumentResponse.text();
  expect(initialDocumentResponse.ok()).toBe(true);
  expect(initialDocumentHtml).not.toContain(HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL);
  expect(initialDocumentHtml).not.toContain(HARNESS_FIXTURE_CREDENTIAL_REMOTE_SENTINEL);
  expect(initialDocumentHtml).not.toContain(HARNESS_FIXTURE_DANGEROUS_URL_SENTINEL);
  expect(initialDocumentHtml).not.toContain(HARNESS_FIXTURE_PROVIDER_STDERR_SENTINEL);

  await page.goto('/?tab=sessions');
  const report = page.locator('main[data-hydrated="true"]');
  await expect(report).toBeVisible();
  const completedSessionCount = page.getByText('207 / 207 sessions', { exact: true });
  const queryFailure = page.getByText('The report query could not be completed.', { exact: true });
  await expect(completedSessionCount.or(queryFailure)).toBeVisible();
  expect(await queryFailure.count()).toBe(0);
  await expect(report).toHaveAttribute('data-report-revision', NON_EMPTY_ATTRIBUTE_PATTERN);
  await expect(report).toHaveAttribute('data-request-fingerprint', SESSION_QUERY_FINGERPRINT_PATTERN);
  const revision = await report.getAttribute('data-report-revision');
  const requestFingerprint = await report.getAttribute('data-request-fingerprint');
  if (!(revision && requestFingerprint)) {
    throw new Error('Production Sessions diagnostics must expose a revision and request fingerprint');
  }

  const sessionViewport = page.locator('[data-session-surface="desktop"]');
  await expect
    .poll(async () => {
      await sessionViewport.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      return await page
        .locator('tr[data-index]')
        .evaluateAll((rows) => Math.max(...rows.map((row) => Number(row.getAttribute('data-index')))));
    })
    .toBe(204);
  await expect(page.getByRole('button', { name: 'Load more sessions' })).toHaveCount(0);

  const rootSessionRow = page.locator('tr[data-index]').filter({ hasText: 'Implement fixture root' });
  await expect(rootSessionRow).toHaveCount(1);
  await rootSessionRow.click({ force: true });
  const rootDrawer = page.getByRole('dialog', { name: 'Session details' });
  await expect(rootDrawer).toBeVisible();
  const rootHeader = rootDrawer.locator('[data-session-drawer-header]');
  const rootPosition = rootHeader.locator('[data-session-drawer-position]');
  await expect(rootPosition).toHaveText(MATCHING_SESSIONS_PATTERN);
  const headerGeometry = await rootHeader.evaluate((header) => {
    const badge = header.querySelector('[data-session-drawer-harness] > *');
    const position = header.querySelector('[data-session-drawer-position]');
    const navigation = header.querySelector('[data-session-drawer-navigation]');
    if (!(badge instanceof HTMLElement && position instanceof HTMLElement && navigation instanceof HTMLElement)) {
      throw new Error('Expected the drawer header badge, position label, and navigation');
    }
    const badgeBox = badge.getBoundingClientRect();
    return {
      badgeClipped: badge.scrollWidth > badge.clientWidth + 1,
      badgeRight: Math.round(badgeBox.right),
      badgeWidth: Math.round(badgeBox.width),
      headerOverflows: header.scrollWidth > header.clientWidth + 1,
      navigationOverflows: navigation.scrollWidth > navigation.clientWidth + 1,
      positionLeft: Math.round(position.getBoundingClientRect().left),
    };
  });
  expect(headerGeometry.badgeClipped).toBe(false);
  expect(headerGeometry.badgeWidth).toBeGreaterThan(40);
  expect(headerGeometry.badgeRight).toBeLessThanOrEqual(headerGeometry.positionLeft);
  expect(headerGeometry.navigationOverflows).toBe(false);
  expect(headerGeometry.headerOverflows).toBe(false);
  const roundsTab = rootDrawer.getByRole('tab', { name: ROUNDS_TAB_PATTERN });
  await expect(roundsTab).toHaveAttribute('aria-selected', 'true');
  const rounds = rootDrawer.getByRole('region', { name: 'Session rounds' });
  await expect(rounds.getByRole('list', { name: 'Rounds' })).toBeVisible();
  await expect(rounds.getByText(HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL, { exact: true })).toHaveCount(1);
  await rootDrawer.getByRole('tab', { name: 'Summary' }).click();
  const codexSourceControl = rootDrawer.getByRole('region', { name: 'Session source control' });
  await expect(
    codexSourceControl.getByRole('link', { name: 'Open repository fixture/ai-usage in a new tab' }),
  ).toBeVisible();
  await expect(codexSourceControl).toContainText('fixture/main');
  await expect(codexSourceControl).toContainText('01234567');
  await codexSourceControl
    .getByRole('button', { name: 'Find pull requests for the recorded branch on GitHub' })
    .click();
  await expect(codexSourceControl.getByRole('link', { name: 'Open #42 in a new tab' })).toBeVisible();
  await expect(rootDrawer.locator('[aria-label="Token anatomy"]')).toBeVisible();
  await rootDrawer.getByRole('tab', { name: 'Timeline' }).click();
  const sessionAnalysis = rootDrawer.getByRole('region', { name: 'Session analysis' });
  await expect(sessionAnalysis.getByRole('heading', { level: 2, name: 'Session analysis' })).toBeVisible();
  const timelineSection = sessionAnalysis.locator('section[aria-labelledby="session-timeline"]');
  await expect(timelineSection).toContainText(HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL);
  await expect(sessionAnalysis.getByText(HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL, { exact: true })).toHaveCount(1);
  const consistencyMetadata = sessionAnalysis.locator('[data-session-analysis-item="consistency-meta"]');
  await expect(consistencyMetadata).toHaveText('Local detail · comparable metrics match this report revision.');
  await expect(consistencyMetadata).toHaveAttribute('data-tone', 'neutral');
  await expect(consistencyMetadata).not.toHaveAttribute('role', 'status');
  await expect(sessionAnalysis.locator('[data-tone="neutral"][role="status"]')).toHaveCount(0);
  await expect(sessionAnalysis.locator('[data-tone="warning"]')).toHaveCount(0);
  await expect(sessionAnalysis).not.toContainText('may be newer');
  const timingCoverage = sessionAnalysis.locator('[data-session-analysis-item="partial-duration"]');
  await expect(timingCoverage).toBeVisible();
  await expect(timingCoverage).toHaveAttribute('data-tone', 'neutral');
  await expect(timingCoverage).not.toHaveAttribute('role', 'status');
  await expect(sessionAnalysis.locator('[data-session-analysis-item="partial-turns"]')).toHaveCount(0);
  await expect(sessionAnalysis.locator('[data-session-analysis-metric="active"]')).toContainText('≥');
  await expect(sessionAnalysis.locator('[data-session-analysis-metric="gap"]')).toContainText('≤');
  await expect(sessionAnalysis.getByRole('button', { name: 'Show real gaps' })).toHaveCount(0);
  const privacyMetadata = timelineSection.locator('[data-session-analysis-item="privacy"]');
  await expect(privacyMetadata).toBeVisible();
  await expect(privacyMetadata).toHaveAttribute('data-tone', 'neutral');
  await expect(privacyMetadata).not.toHaveAttribute('role', 'status');
  await roundsTab.click();
  await expect(sessionAnalysis).toHaveCount(0);
  await expect(rootDrawer).toBeVisible();
  await expect(rounds.getByRole('list', { name: 'Rounds' })).toBeVisible();
  await rootDrawer.getByRole('button', { name: 'Close session details' }).click();
  await expect(rootDrawer).toHaveCount(0);

  await sessionViewport.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.locator('tr[data-index="0"]').locator('td').last().click();
  await expect(page.getByRole('dialog', { name: 'Session details' })).toBeVisible();
  const nextSession = page.getByRole('button', { name: 'Next session' });
  await expect(nextSession).toBeEnabled();
  await nextSession.click();
  await expect(page.getByRole('button', { name: 'Previous session' })).toBeEnabled();
  await expect(report).toHaveAttribute('data-report-revision', revision);
  await expect(report).toHaveAttribute('data-request-fingerprint', requestFingerprint);
  await expect.poll(overviewResponseCount).toBe(0);

  await page.keyboard.press('Escape');
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Advanced analysis' })).toBeVisible();
  await expect(page.locator('summary').filter({ hasText: 'Advanced analysis' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 4, name: 'Punchcard' })).toBeVisible();
  await expect.poll(overviewResponseCount).toBe(1);

  const responseBodies = await Promise.all(rpcResponses.map(({ body }) => body));
  // Every Session page response must carry exactly the fingerprint its own request implies:
  // the top-level pages the report hydrated (first page is SSR-hydrated; with 200-row pages one
  // follow-up RPC reaches index 204) and the member pages an open campaign panel loads.
  const sessionPageResponses = rpcResponses
    .map((captured, index) => ({ body: responseBodies[index] ?? '', expected: captured.expectedPageFingerprint }))
    .filter((entry): entry is { body: string; expected: string } => entry.expected !== null);
  expect(sessionPageResponses.some(({ expected }) => expected === requestFingerprint)).toBe(true);
  for (const { body, expected } of sessionPageResponses) {
    expectExactProtocolIdentity(body, revision, SESSION_QUERY_FINGERPRINT_PATTERN, expected);
  }
  const unclassifiedSessionBodies = responseBodies.filter(
    (body, index) => body.includes('session-query-v1:') && rpcResponses[index]?.expectedPageFingerprint === null,
  );
  expect(unclassifiedSessionBodies).toEqual([]);
  const neighborResponseBodies = responseBodies.filter((body) => body.includes('session-neighbor-v1:'));
  expect(neighborResponseBodies.length).toBeGreaterThanOrEqual(2);
  for (const responseBody of neighborResponseBodies) {
    expectExactProtocolIdentity(responseBody, revision, SESSION_NEIGHBOR_FINGERPRINT_PATTERN);
  }
  // Rounds is the panel's first view, so each selected session loads its local detail once.
  const detailResponseBodies = responseBodies.filter((body) => body.includes('matches-report'));
  expect(detailResponseBodies.length).toBeGreaterThanOrEqual(1);
  for (const responseBody of detailResponseBodies) {
    expect(new Set(protocolIdentityFrom(responseBody).revisions)).toEqual(new Set([revision]));
  }
  expect(rpcResponses.length).toBeGreaterThanOrEqual(4);
  expect(rpcResponses.every(({ status }) => status === 200)).toBe(true);
  const allResponseBodies = responseBodies.join('\n');
  expect(allResponseBodies).not.toContain(HARNESS_FIXTURE_CREDENTIAL_REMOTE_SENTINEL);
  expect(allResponseBodies).not.toContain(HARNESS_FIXTURE_DANGEROUS_URL_SENTINEL);
  expect(allResponseBodies).not.toContain(HARNESS_FIXTURE_PROVIDER_STDERR_SENTINEL);
});

test('opens Claude chronology and recorded source control from the production revision', async ({ page }) => {
  await page.goto('/?tab=sessions');
  const sessionViewport = page.locator('[data-session-surface="desktop"]');
  await expect(sessionViewport).toBeVisible();
  await expect
    .poll(
      async () =>
        await sessionViewport.evaluate((element, title) => {
          element.scrollTop = element.scrollHeight;

          return Array.from(element.querySelectorAll('tr[data-index]')).some((row) => row.textContent?.includes(title));
        }, CLAUDE_DESKTOP_TITLE),
    )
    .toBe(true);

  // The table is virtualized, so one rendered window proves nothing about the rest of the list. "207 / 207
  // sessions" is a server total, not a loaded-row count: wait until the last page is rendered (index 204, as
  // the paging test does), then walk the whole viewport and collect the row identity of each titled row.
  await expect
    .poll(
      async () =>
        await sessionViewport.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          const indices = Array.from(element.querySelectorAll<HTMLElement>('tr[data-index]')).map((row) =>
            Number(row.dataset.index),
          );
          return Math.max(...indices, -1);
        }),
    )
    .toBe(LAST_LOADED_SESSION_ROW_INDEX);
  await expect(page.getByRole('button', { name: 'Load more sessions' })).toHaveCount(0);
  const { titledRowIds, visitedIndexCount } = await sessionViewport.evaluate(async (element, title) => {
    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const rowIds = new Set<string>();
    const visitedIndices = new Set<string>();
    const collect = () => {
      for (const row of element.querySelectorAll<HTMLElement>('tr[data-session-row-id][data-index]')) {
        visitedIndices.add(row.dataset.index ?? '');
        if (row.textContent?.includes(title)) {
          rowIds.add(row.dataset.sessionRowId ?? '');
        }
      }
    };
    element.scrollTop = 0;
    await nextFrame();
    collect();
    while (element.scrollTop + element.clientHeight < element.scrollHeight - 1) {
      const previousScrollTop = element.scrollTop;
      element.scrollTop = previousScrollTop + element.clientHeight * 0.75;
      await nextFrame();
      collect();
      if (element.scrollTop <= previousScrollTop) {
        throw new Error('The Sessions viewport stopped scrolling before its end.');
      }
    }
    return { titledRowIds: [...rowIds], visitedIndexCount: visitedIndices.size };
  }, CLAUDE_DESKTOP_TITLE);
  // Every listed row, 0 through the last index, passed through the rendered window during the walk.
  expect(visitedIndexCount).toBe(LAST_LOADED_SESSION_ROW_INDEX + 1);
  expect(titledRowIds).toHaveLength(1);

  const claudeRow = sessionViewport.locator(`tr[data-session-row-id="${titledRowIds[0]}"]`);
  await claudeRow.scrollIntoViewIfNeeded();
  await expect(claudeRow).toHaveCount(1);
  await expect(claudeRow).toContainText(CLAUDE_DESKTOP_TITLE);
  await expect(claudeRow.getByRole('button', { name: CLAUDE_DESKTOP_TITLE_PROVENANCE_PATTERN })).toBeVisible();
  await claudeRow.evaluate((row) => {
    if (!(row instanceof HTMLElement)) {
      throw new Error('The Claude Session row is not an HTML element.');
    }
    row.click();
  });

  const claudeDrawer = page.getByRole('dialog', { name: 'Session details' });
  await claudeDrawer.getByRole('tab', { name: 'Summary' }).click();
  const claudeSourceControl = claudeDrawer.getByRole('region', { name: 'Session source control' });
  await expect(claudeSourceControl).toContainText('fixture/main → fixture/topic');
  await expect(claudeSourceControl.getByRole('link', { name: 'Open #27 in a new tab' })).toBeVisible();
  await claudeDrawer.getByRole('tab', { name: 'Timeline' }).click();
  const claudeAnalysis = claudeDrawer.getByRole('region', { name: 'Session analysis' });
  await expect(claudeAnalysis.getByText(HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL, { exact: true })).toHaveCount(1);
  await expect(claudeAnalysis).toContainText('Root interval time');
  await expect(claudeAnalysis).toContainText('Recorded duration unavailable');
});

test('automatically pages mobile Sessions and keeps modal analysis usable', async ({ page }, testInfo) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/?tab=sessions');

  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible();
  const summaries = page.getByRole('list', { name: 'Session summaries' });
  await expect(summaries).toBeVisible();
  const pagingSentinel = page.locator('[data-session-paging-sentinel="mobile"]');
  await expect(pagingSentinel).toHaveCount(1);
  expect(await pagingSentinel.evaluate((element) => element.parentElement?.dataset.sessionSurface === 'mobile')).toBe(
    true,
  );
  await expect
    .poll(
      async () =>
        await summaries.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          const indices = Array.from(element.querySelectorAll<HTMLElement>('[data-session-row-id][data-index]')).map(
            (row) => Number(row.dataset.index),
          );
          return Math.max(...indices, -1);
        }),
    )
    .toBe(204);
  expect(await summaries.locator('[data-session-row-id][data-index]').count()).toBeLessThanOrEqual(600);
  await expect(page.getByRole('button', { name: 'Load more sessions' })).toHaveCount(0);

  const rootTrigger = summaries.getByRole('button', { exact: true, name: 'Inspect session: Implement fixture root' });
  await expect(rootTrigger).toBeVisible();
  await rootTrigger.focus();
  await rootTrigger.click();

  const drawer = page.getByRole('dialog', { name: 'Session details' });
  const drawerBody = drawer.locator('[data-session-drawer-body]');
  const drawerHeader = drawer.locator('[data-session-drawer-header]');
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  const timelineTab = drawer.getByRole('tab', { name: 'Timeline' });
  await expect(timelineTab).toBeVisible();
  const headerActionGeometry = await drawerHeader
    .locator('button')
    .visible()
    .evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { height: Math.round(rect.height), width: Math.round(rect.width) };
      }),
    );
  expect(headerActionGeometry).toHaveLength(3);
  expect(headerActionGeometry.every(({ height, width }) => height >= 44 && width >= 44)).toBe(true);
  await expect(drawerBody.getByRole('region', { name: 'Session rounds' })).toBeVisible();

  await timelineTab.click();
  const analysis = drawer.getByRole('region', { name: 'Session analysis' });
  await expect(analysis).toBeVisible();
  await expect(timelineTab).toHaveAttribute('aria-selected', 'true');
  const bodyControlGeometry = await drawerBody
    .locator('button, a[href], summary, input, select, textarea')
    .visible()
    .evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          height: Math.round(rect.height),
          name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
          ordinaryAction: element.matches('button, a[href]'),
          tagName: element.tagName,
          width: Math.round(rect.width),
        };
      }),
    );
  expect(bodyControlGeometry.length).toBeGreaterThan(0);
  expect(
    bodyControlGeometry.filter(({ height, ordinaryAction, width }) =>
      ordinaryAction ? height < 44 || width < 44 : height < 44,
    ),
  ).toEqual([]);
  const analysisGeometry = await drawerBody.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(analysisGeometry.scrollHeight).toBeGreaterThan(analysisGeometry.clientHeight);
  await expect
    .poll(
      async () =>
        await drawerBody.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          return element.scrollTop;
        }),
    )
    .toBeGreaterThan(0);
  await expect(drawer.getByRole('button', { name: 'Close session details' })).toBeVisible();
  await capturePlan073Smoke(page, testInfo, 'step7-drawer-analysis-390x844-light');

  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(rootTrigger).toBeFocused();
});

test('a project group save from groups an earlier save replaced is refused while a session detail keeps them, and kept once it closes', async ({
  page,
}) => {
  // Every press is from the keyboard: at this width the session drawer covers the editor's summary
  // for a pointer. The detail opens from its row; the Projects tab is then loaded by its address.
  await page.goto('/?tab=sessions');
  await waitForFocusedReportSettled(page);
  const firstRow = page.locator('tr[data-session-row-id]').first();
  await firstRow.focus();
  await expect(firstRow).toBeFocused();
  await page.keyboard.press('Enter');
  await page.waitForURL(SESSION_DETAIL_URL_PATTERN);
  const detailPath = new URL(page.url()).pathname;
  await page.goto(`${detailPath}?tab=projects`);
  await waitForFocusedReportSettled(page);
  const editor = page.locator('[data-project-group-editor]');
  const status = editor.locator('[aria-live]');
  if (!(await editor.isVisible())) {
    await page.getByText('Manage project groups', { exact: true }).focus();
    await page.keyboard.press('Enter');
  }
  await expect(editor).toBeVisible();

  // Save A is accepted; the engine publishes past the revision the open detail keeps.
  await editor.getByRole('checkbox').first().focus();
  await page.keyboard.press('Space');
  await editor.getByLabel('Project group name').fill('Refusal group');
  await editor.getByRole('button', { name: 'Group selected' }).focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Saved Refusal group');
  await expect(page.locator('[data-session-revision-update]')).toContainText('Close the session detail');

  // Save B from the groups save A wrote, which the revision the open detail keeps does not hold: the
  // editor cannot name the revision its groups were read at, so it refuses the save without sending it
  // (ADR 0116), the draft kept.
  let sentSaves = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/rpc/projectGroup/save') {
      sentSaves += 1;
    }
  });
  const rename = editor.getByLabel('Name for Refusal group');
  const card = editor.locator('article').filter({ has: page.getByLabel('Name for Refusal group') });
  await rename.fill('Renamed refusal group');
  const renameButton = card.getByRole('button', { name: 'Rename' });
  await renameButton.focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText(
    'Project groups changed since this report was read. Save again once it shows the new data.',
  );
  await expect(rename).toHaveValue('Renamed refusal group');
  expect(sentSaves).toBe(0);

  // The detail closes: the report reads the new data, and the same rename is sent and kept.
  await page.keyboard.press('Escape');
  await expect.poll(() => new URL(page.url()).pathname).not.toBe(detailPath);
  await expect(page.locator('[data-session-revision-update]')).toHaveCount(0);
  await expect(rename).toHaveValue('Renamed refusal group');
  await renameButton.focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Renamed Refusal group');
  expect(sentSaves).toBe(1);
  await page.reload();
  await waitForFocusedReportSettled(page);
  if (!(await editor.isVisible())) {
    await page.getByText('Manage project groups', { exact: true }).focus();
    await page.keyboard.press('Enter');
  }
  const persisted = editor.getByLabel('Name for Renamed refusal group');
  await expect(persisted).toHaveValue('Renamed refusal group');

  // Leave the fixture's project groups as they were for the tests that read them.
  await editor
    .locator('article')
    .filter({ has: page.getByLabel('Name for Renamed refusal group') })
    .getByRole('button', { name: 'Delete' })
    .focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Deleted Renamed refusal group');
});

/** Opens the project group editor of the page's Projects tab, from the keyboard when it is folded. */
const openProjectGroupEditor = async (page: Page): Promise<Locator> => {
  const editor = page.locator('[data-project-group-editor]');
  if (!(await editor.isVisible())) {
    await page.getByText('Manage project groups', { exact: true }).focus();
    await page.keyboard.press('Enter');
  }
  await expect(editor).toBeVisible();
  return editor;
};

/** Presses `name` in the editor card of the group whose name field is labelled `Name for <group>`. */
const pressGroupButton = async (page: Page, editor: Locator, group: string, name: string): Promise<void> => {
  await editor
    .locator('article')
    .filter({ has: page.getByLabel(`Name for ${group}`) })
    .getByRole('button', { name })
    .focus();
  await page.keyboard.press('Enter');
};

test('after its own save, the project group editor lists the groups of the revision it moves to, even when they equal the older ones', async ({
  page,
}) => {
  // A base group, saved with no detail open: the view reads the revision that holds it.
  await page.goto('/?tab=projects');
  await waitForFocusedReportSettled(page);
  let editor = await openProjectGroupEditor(page);
  let status = editor.locator('[aria-live]');
  await editor.getByRole('checkbox').first().focus();
  await page.keyboard.press('Space');
  await editor.getByLabel('Project group name').fill('Base group');
  await editor.getByRole('button', { name: 'Group selected' }).focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Saved Base group');

  // A session detail keeps the revision on screen. Every press is from the keyboard: at this width the
  // drawer covers the editor's summary for a pointer.
  await page.goto('/?tab=sessions');
  await waitForFocusedReportSettled(page);
  const firstRow = page.locator('tr[data-session-row-id]').first();
  await firstRow.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(SESSION_DETAIL_URL_PATTERN);
  const detailPath = new URL(page.url()).pathname;
  await page.goto(`${detailPath}?tab=projects`);
  await waitForFocusedReportSettled(page);
  editor = await openProjectGroupEditor(page);
  status = editor.locator('[aria-live]');
  await expect(editor.getByLabel('Name for Base group')).toBeVisible();

  // The editor's own save is accepted; the open detail keeps the older revision, the list shows both.
  await editor.getByRole('checkbox').last().focus();
  await page.keyboard.press('Space');
  await editor.getByLabel('Project group name').fill('Removed group');
  await editor.getByRole('button', { name: 'Group selected' }).focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Saved Removed group');
  await expect(editor.getByLabel('Name for Removed group')).toBeVisible();

  // Another tab removes that group: the groups are back to the base group alone, deep-equal to the
  // revision the detail keeps.
  const other = await page.context().newPage();
  await other.goto('/?tab=projects');
  await waitForFocusedReportSettled(other);
  const otherEditor = await openProjectGroupEditor(other);
  await pressGroupButton(other, otherEditor, 'Removed group', 'Delete');
  await expect(otherEditor.locator('[aria-live]')).toHaveText('Deleted Removed group');
  await other.close();

  // The detail closes: the view moves to the revision the other tab published, and the editor's list is
  // read again from it, though its groups equal the ones the view showed before.
  await page.keyboard.press('Escape');
  await expect.poll(() => new URL(page.url()).pathname).not.toBe(detailPath);
  await expect(page.locator('[data-session-revision-update]')).toHaveCount(0);
  await expect(editor.getByLabel('Name for Base group')).toBeVisible();
  await expect(editor.getByLabel('Name for Removed group')).toHaveCount(0);

  // The next save is built from those groups: it does not bring the removed group back.
  await editor.getByLabel('Name for Base group').fill('Renamed base group');
  await pressGroupButton(page, editor, 'Base group', 'Rename');
  await expect(status).toHaveText('Renamed Base group');
  await page.reload();
  await waitForFocusedReportSettled(page);
  editor = await openProjectGroupEditor(page);
  await expect(editor.getByLabel('Name for Renamed base group')).toBeVisible();
  await expect(editor.getByLabel('Name for Removed group')).toHaveCount(0);

  // Leave the fixture's project groups as they were for the tests that read them.
  await pressGroupButton(page, editor, 'Renamed base group', 'Delete');
  await expect(editor.locator('[aria-live]')).toHaveText('Deleted Renamed base group');
});

test('an accepted project group save whose read-back lands on another writer revision lists that writer groups', async ({
  page,
}) => {
  // A base group, saved with no detail open.
  await page.goto('/?tab=projects');
  await waitForFocusedReportSettled(page);
  const editor = await openProjectGroupEditor(page);
  const status = editor.locator('[aria-live]');
  await editor.getByRole('checkbox').first().focus();
  await page.keyboard.press('Space');
  await editor.getByLabel('Project group name').fill('Base group');
  await editor.getByRole('button', { name: 'Group selected' }).focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Saved Base group');

  // The next save reaches the engine, which accepts it; its answer is held back from this tab, so the read
  // it triggers has not landed yet.
  const accepted = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  await page.route('**/rpc/projectGroup/save', async (route) => {
    const response = await route.fetch();
    accepted.resolve();
    await released.promise;
    await route.fulfill({ response });
  });
  await editor.getByRole('checkbox').last().focus();
  await page.keyboard.press('Space');
  await editor.getByLabel('Project group name').fill('Added group');
  await editor.getByRole('button', { name: 'Group selected' }).focus();
  await page.keyboard.press('Enter');
  await accepted.promise;

  // Meanwhile another tab, once it shows that write, deletes the base group.
  const other = await page.context().newPage();
  await other.goto('/?tab=projects');
  await waitForFocusedReportSettled(other);
  const otherEditor = await openProjectGroupEditor(other);
  await expect(otherEditor.getByLabel('Name for Added group')).toBeVisible();
  await pressGroupButton(other, otherEditor, 'Base group', 'Delete');
  await expect(otherEditor.locator('[aria-live]')).toHaveText('Deleted Base group');
  await other.close();

  // This tab's save resolves once its read-back has landed on the other tab's revision: the editor lists
  // that revision's groups, not the groups its own save wrote (ADR 0116).
  released.resolve();
  await expect(status).toHaveText('Saved Added group');
  await page.unroute('**/rpc/projectGroup/save');
  await expect(editor.getByLabel('Name for Added group')).toBeVisible();
  await expect(editor.getByLabel('Name for Base group')).toHaveCount(0);

  // The next save is built from those groups: it does not bring the deleted base group back.
  await editor.getByLabel('Name for Added group').fill('Renamed added group');
  await pressGroupButton(page, editor, 'Added group', 'Rename');
  await expect(status).toHaveText('Renamed Added group');
  await page.reload();
  await waitForFocusedReportSettled(page);
  const reloaded = await openProjectGroupEditor(page);
  await expect(reloaded.getByLabel('Name for Renamed added group')).toBeVisible();
  await expect(reloaded.getByLabel('Name for Base group')).toHaveCount(0);

  // Leave the fixture's project groups as they were for the tests that read them.
  await pressGroupButton(page, reloaded, 'Renamed added group', 'Delete');
  await expect(reloaded.locator('[aria-live]')).toHaveText('Deleted Renamed added group');
});
