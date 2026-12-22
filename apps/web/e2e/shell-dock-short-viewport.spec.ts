import type { ProviderStatus } from '@ai-usage/report-core/provider-status';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { createE2EProviderQuotaHistoryFixture } from '../src/lib/features/report/composition/provider-quota-e2e-fixture';
import { expect, test, waitForHydratedReport } from './browser-test';
import { encodeRpcResponseBody } from './rpc-test-transport';

/**
 * The desktop dock has three tiers by viewport height (`app-navigation.svelte`):
 * - full: fixed and vertically centred, brand mark and the rings' percentages drawn;
 * - compact, chosen per content variant so a dock that fits in full stays full: still fixed and
 *   centred, the brand mark and the percentages drawn away and the separators tightened, with the
 *   accessibility tree unchanged;
 * - document, the last resort: a fixed box is unreachable past the viewport's edge and an inner
 *   scroll region would clip the hover labels and the quota flyout opening beside it, so a viewport
 *   too short even for the compact dock lays it out at the top of the document, where the page
 *   scroll reaches all of it.
 *
 * The thresholds are measured dock heights plus margins. These scenarios pin each boundary from
 * both sides with the real content of the plain and the quota dock: at every tier the whole dock
 * and everything it opens stays reachable. If the dock grows, a "fits" assertion fails before a
 * reader meets a clipped theme toggle. The third variant (the rings plus their refresh-failure
 * region: full from 936px, document below 832px) has no browser seam to reach that state and is
 * derived from the same measurements.
 */
const DOCK_MARGIN_PX = 14;
/** The plain dock (no quota block) is drawn in full from this height up; below it, compact. */
const PLAIN_FULL_MIN_HEIGHT_PX = 716;
/** The dock with the quota block's four rings is drawn in full from this height up; below it, compact. */
const QUOTA_FULL_MIN_HEIGHT_PX = 892;
/** The compact dock without a quota block stays fixed down to this height. */
const PLAIN_FIXED_MIN_HEIGHT_PX = 641;
/** The compact dock with the quota block's four rings stays fixed down to this height. */
const QUOTA_FIXED_MIN_HEIGHT_PX = 790;
const TOLERANCE_PX = 0.5;
const QUOTA_GENERATED_AT = createE2EProviderQuotaHistoryFixture().generatedAt;
const measuredProvider = (key: string, label: string, usedPercents: readonly number[]): ProviderStatus => ({
  generatedAt: QUOTA_GENERATED_AT,
  key,
  label,
  plan: 'Plus',
  source: 'live-api',
  state: 'ok',
  windows: usedPercents.map((usedPercent, index) => ({
    blocked: false,
    group: index === 0 ? '5h' : 'weekly',
    id: index === 0 ? '5h' : 'weekly',
    label: index === 0 ? '5h' : 'Weekly',
    limitSeconds: index === 0 ? 18_000 : 604_800,
    remainingPercent: 100 - usedPercent,
    resetsAt: '2026-07-15T16:40:00.000Z',
    scope: 'global',
    usedPercent,
  })),
});

/**
 * The quota rail reads only in live mode; under e2e its query runs only behind the one-shot failure
 * header, whose Retry then asks the network. Answering that request with two measured providers
 * draws the rail exactly as live data does: four rings, one per known provider.
 */
const openWithQuotaRail = async (context: BrowserContext, page: Page): Promise<void> => {
  await context.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-quota-error': 'once' });
  await page.route('**/rpc/quota/history**', async (route) => {
    await route.fulfill({
      body: encodeRpcResponseBody({
        ...createE2EProviderQuotaHistoryFixture(),
        latest: [measuredProvider('codex', 'Codex', [71, 40]), measuredProvider('claude', 'Claude', [12, 55])],
      }),
      contentType: 'application/json',
      status: 200,
    });
  });
  await page.goto('/?range=7d');
  await waitForHydratedReport(page);
  const quotaLink = page.getByRole('link', { name: 'Quotas', exact: true });
  await expect(quotaLink).toHaveAttribute('href', '/quotas?range=7d');
  await page.getByRole('button', { name: 'Provider quota unavailable. Retry', exact: true }).click();
  await expect(quotaLink).toHaveCount(0);
  await expect(page.locator('[data-provider-quota-rail]')).toBeVisible();
  await expect(page.locator('[data-provider-quota]')).toHaveCount(4);
};

const viewportBox = (locator: Locator) =>
  locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      bottom: box.bottom,
      left: box.left,
      right: box.right,
      top: box.top,
      viewportHeight: window.innerHeight,
      viewportWidth: document.documentElement.clientWidth,
    };
  });

const expectInsideViewport = async (locator: Locator): Promise<void> => {
  const box = await viewportBox(locator);
  expect(box.top).toBeGreaterThanOrEqual(-TOLERANCE_PX);
  expect(box.left).toBeGreaterThanOrEqual(-TOLERANCE_PX);
  expect(box.bottom).toBeLessThanOrEqual(box.viewportHeight + TOLERANCE_PX);
  expect(box.right).toBeLessThanOrEqual(box.viewportWidth + TOLERANCE_PX);
};

/** Fixed, centred, and clear of both edges by its margin. */
const expectFixedDockFits = async (dock: Locator): Promise<void> => {
  await expect(dock).toHaveCSS('position', 'fixed');
  const box = await viewportBox(dock);
  expect(box.left).toBe(DOCK_MARGIN_PX);
  expect(box.top).toBeGreaterThanOrEqual(DOCK_MARGIN_PX - TOLERANCE_PX);
  expect(box.bottom).toBeLessThanOrEqual(box.viewportHeight - DOCK_MARGIN_PX + TOLERANCE_PX);
  expect(Math.abs(box.top - (box.viewportHeight - box.bottom))).toBeLessThanOrEqual(1);
};

const expectDocumentDock = async (page: Page, dock: Locator): Promise<void> => {
  await expect(dock).toHaveCSS('position', 'absolute');
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = await viewportBox(dock);
  expect(box.top).toBe(DOCK_MARGIN_PX);
  expect(box.left).toBe(DOCK_MARGIN_PX);
};

/** Nothing between a hover label or the flyout and the dock may clip what overflows it. */
const expectNoClippingAncestorWithin = async (descendant: Locator): Promise<void> => {
  const clipping = await descendant.evaluate((element) => {
    const found: string[] = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        found.push(`${node.tagName.toLowerCase()} overflow ${style.overflowX}/${style.overflowY}`);
      }
      if (node.matches('[data-app-navigation]')) {
        break;
      }
    }
    return found;
  });
  expect(clipping).toEqual([]);
};

test.use({ colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } });

const dockOf = (page: Page): Locator => page.locator('[data-app-navigation="desktop"][data-hydrated="true"]');

type DockTier = 'full' | 'compact' | 'document';

const expectTier = async (page: Page, dock: Locator, tier: DockTier): Promise<void> => {
  if (tier === 'document') {
    await expectDocumentDock(page, dock);
  } else {
    await expectFixedDockFits(dock);
  }
  // The brand mark is the first thing the compact dock draws away; the wordmark stays for AT.
  await expect(dock.locator('[data-dock-mark]')).toHaveCSS('display', tier === 'full' ? 'flex' : 'none');
  await expect(dock.getByText('ai-usage', { exact: true })).toHaveCount(1);
};

/**
 * Every control of the dock takes keyboard focus in order and is in view when it does; every hover
 * label opens whole and unclipped; the quota flyout, when there is one, opens whole beside the dock.
 * Returns the dock's accessibility tree with the flyout open, so tiers can be compared.
 */
const expectDockUsable = async (page: Page, dock: Locator, tier: DockTier, quota: boolean): Promise<string> => {
  const controls = dock.locator('a, button');
  const controlCount = await controls.count();
  // Ten destinations and the theme toggle, plus four provider links or one Quotas link.
  expect(controlCount).toBe(quota ? 15 : 12);
  await controls.first().focus();
  for (let index = 0; index < controlCount; index += 1) {
    const control = controls.nth(index);
    await expect(control).toBeFocused();
    await expectInsideViewport(control);
    await page.keyboard.press('Tab');
  }

  for (const link of await dock.locator('a:not([data-provider-quota])').all()) {
    await link.hover();
    const tooltip = link.locator('[data-rail-tooltip]');
    await expect(tooltip).toBeVisible();
    await expectInsideViewport(tooltip);
    await expectNoClippingAncestorWithin(tooltip);
  }
  await page.mouse.move(DOCK_MARGIN_PX * 8, 0);

  if (!quota) {
    await expect(dock.getByRole('link', { name: 'Quotas', exact: true })).toHaveAttribute('href', '/quotas');
    return await dock.ariaSnapshot();
  }
  if (tier === 'document') {
    await dock.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  }
  const flyout = dock.getByRole('tooltip');
  for (const provider of ['Claude', 'Codex', 'OpenCode', 'Cursor']) {
    const link = dock.getByRole('link', { name: `${provider} quotas` });
    await expect(link).toHaveAttribute('href', `/quotas?provider=${provider.toLowerCase()}&range=7d`);
    const box = await viewportBox(link);
    expect(box.bottom - box.top).toBeGreaterThanOrEqual(44);
    expect(box.right - box.left).toBeGreaterThanOrEqual(44);
    await link.hover();
    await expect(flyout).toContainText(provider);
    await expectInsideViewport(flyout);
    await expectInsideViewport(link);
    await expectNoClippingAncestorWithin(flyout);
    expect((await viewportBox(flyout)).left).toBeGreaterThanOrEqual((await viewportBox(dock)).right);
    await page.keyboard.press('Escape');
    await expect(flyout).toHaveCount(0);
  }
  await page.mouse.move(DOCK_MARGIN_PX * 8, 0);
  const codex = dock.getByRole('link', { name: 'Codex quotas, 71% used' });
  await codex.focus();
  await expect(flyout).toContainText('Quota used');
  await expect(flyout).toContainText('29% left');
  await expect(flyout).toContainText('resets');
  await expect(flyout).not.toContainText('Claude');
  const tree = await dock.ariaSnapshot();
  await page.keyboard.press('Escape');
  await expect(flyout).toHaveCount(0);
  await expect(codex).toBeFocused();
  return tree;
};

test('the plain dock is full, then compact, then in the document, and stays usable at each boundary', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: PLAIN_FULL_MIN_HEIGHT_PX });
  await page.goto('/');
  await waitForHydratedReport(page);
  const dock = dockOf(page);
  await expectTier(page, dock, 'full');
  const fullTree = await expectDockUsable(page, dock, 'full', false);

  for (const [height, tier] of [
    [PLAIN_FULL_MIN_HEIGHT_PX - 1, 'compact'],
    [PLAIN_FIXED_MIN_HEIGHT_PX, 'compact'],
    [PLAIN_FIXED_MIN_HEIGHT_PX - 1, 'document'],
  ] as const) {
    await page.setViewportSize({ width: 1280, height });
    await expectTier(page, dock, tier);
    expect(await expectDockUsable(page, dock, tier, false)).toBe(fullTree);
  }
});

test('the quota dock is full, then compact, then in the document, with the same accessible quota at each tier', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: QUOTA_FULL_MIN_HEIGHT_PX });
  await openWithQuotaRail(context, page);
  const dock = dockOf(page);
  const percentages = dock.locator('[data-provider-quota-compact-value]');
  await expectTier(page, dock, 'full');
  for (const percentage of await percentages.all()) {
    await expect(percentage).toHaveCSS('display', 'block');
  }
  const fullTree = await expectDockUsable(page, dock, 'full', true);
  expect(fullTree).toContain('Codex quotas, 71% used');

  for (const [height, tier] of [
    [QUOTA_FULL_MIN_HEIGHT_PX - 1, 'compact'],
    [QUOTA_FIXED_MIN_HEIGHT_PX, 'compact'],
    [QUOTA_FIXED_MIN_HEIGHT_PX - 1, 'document'],
  ] as const) {
    await page.setViewportSize({ width: 1280, height });
    await expectTier(page, dock, tier);
    // Ring only: the percentages are drawn away, never removed, and the tree does not change.
    for (const percentage of await percentages.all()) {
      await expect(percentage).toHaveCSS('display', 'none');
    }
    expect(await expectDockUsable(page, dock, tier, true)).toBe(fullTree);
  }
});

test('Quota page stays on a chosen account or window even when only another one has readings', async ({ page }) => {
  const history = createE2EProviderQuotaHistoryFixture();
  const head = measuredProvider('codex:fixture-account', 'Codex', [40, 58]);
  head.machineId = 'fixture-machine';
  head.windows = head.windows.map((w) => ({ ...w, id: `codex:${w.id}` }));
  const extra = {
    ...head,
    key: 'codex:extra',
    windows: head.windows.map((w) => ({ ...w, usedPercent: 87, remainingPercent: 13 })),
  };
  await page.route('**/rpc/quota/history**', async (route) => {
    await route.fulfill({
      body: encodeRpcResponseBody({ ...history, latest: [head, extra] }),
      contentType: 'application/json',
    });
  });
  await page.goto('/quotas?range=2026-07-13..2026-07-14');
  const meters = page
    .locator('[data-quota-provider="codex"] button[aria-pressed]')
    .filter({ has: page.locator('strong') });
  const chart = page.locator('[data-quota-chart]');
  await expect(chart).toHaveCount(1);
  await meters.filter({ hasText: 'Weekly' }).first().click();
  await expect(page.getByText('No quota readings for Codex', { exact: false })).toBeVisible();
  await expect(chart).toHaveCount(0);
  await meters.filter({ hasText: '5h' }).first().click();
  await expect(chart).toHaveCount(1);
  await meters.nth(2).click();
  await expect(page.getByText('No quota readings for Codex', { exact: false })).toBeVisible();
  await expect(chart).toHaveCount(0);
  await expect(meters.nth(2)).toHaveAttribute('aria-pressed', 'true');
});

test('Quota page projects matching weekly limits together and keeps the focused history reachable', async ({
  page,
}) => {
  const history = createE2EProviderQuotaHistoryFixture();
  const latest: ProviderStatus[] = [];
  const points: typeof history.points = [];
  for (const [key, label, used, previous, reset] of [
    ['codex', 'Codex', 60, 40, '2026-07-16T22:40:00.000Z'],
    ['claude', 'Claude Code', 35, 30, '2026-07-16T10:40:00.000Z'],
  ] as const) {
    const head = measuredProvider(`${key}:fixture-account`, label, [0, used]);
    const point = history.points.find((p) => p.providerKey === key && p.group === 'weekly')!;
    head.machineId = point.machineId;
    head.windows = [{ ...head.windows[1]!, id: point.windowId, resetsAt: reset }];
    latest.push(head);
    const reading = { ...point, resetAt: reset, plan: head.plan ?? null };
    points.push(
      {
        ...reading,
        usedPercent: 95,
        firstObservedAt: '2026-07-14T22:35:00.000Z',
        lastObservedAt: '2026-07-14T22:35:00.000Z',
      },
      {
        ...reading,
        usedPercent: previous,
        firstObservedAt: '2026-07-14T22:40:00.000Z',
        lastObservedAt: '2026-07-15T10:35:00.000Z',
      },
      { ...reading, usedPercent: used, firstObservedAt: history.generatedAt, lastObservedAt: history.generatedAt },
    );
  }
  await page.route('**/rpc/quota/history**', async (route) => {
    await route.fulfill({
      body: encodeRpcResponseBody({ ...history, points, latest }),
      contentType: 'application/json',
    });
  });
  await page.goto('/quotas?range=7d&provider=codex');
  const chart = page.locator('[data-quota-chart]');
  await expect(chart).toHaveAttribute('data-chart-mode', 'forecast');
  await expect(chart.locator('[data-projection]')).toHaveCount(2);
  await expect(page.locator('[data-forecast-summary="codex"]')).toContainText('60% → 120%');
  await expect(page.locator('[data-forecast-summary="codex"]')).toContainText('Limit ≈ 16 Jul · 10:40');
  await expect(page.locator('[data-forecast-summary="claude"]')).toContainText('55% left at reset');
  const slider = page.getByRole('slider', { name: 'Inspect quota history and forecast' });
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', '16 Jul · 22:40 · Projected · Codex 120% · Claude Code —');
  await page.getByRole('button', { name: 'Claude Code · Early drop' }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('provider') === 'claude');
  await expect(page.getByRole('button', { name: 'Close reset preview' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Reset history' })).toContainText('95% → 30%');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(chart).toHaveAttribute('data-chart-mode', 'readings');
  await page.getByRole('button', { name: 'Forecast', exact: true }).click();
  await page.setViewportSize({ height: 800, width: 320 });
  await expect(chart.locator('[data-projection]')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('Quota page includes other windows that dropped at the same instant', async ({ page }) => {
  const history = createE2EProviderQuotaHistoryFixture();
  const points = history.points.map((p) =>
    p.windowId === 'codex:weekly' && p.usedPercent === 63 ? { ...p, usedPercent: 1 } : p,
  );
  await page.route('**/rpc/quota/history**', async (route) => {
    await route.fulfill({ body: encodeRpcResponseBody({ ...history, points }), contentType: 'application/json' });
  });
  await page.goto('/quotas?range=today');
  const events = page.getByRole('region', { name: 'Reset history' });
  await expect(events).toContainText('5h · 35% → 4.0%');
  await expect(events).toContainText('Weekly · 61% → 1.0%');
});

test('the active quota ring and number remain centered without an edge stripe', async ({ context, page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openWithQuotaRail(context, page);
  const ring = page.locator('[data-provider-quota="codex"]');
  await ring.click();
  await expect(ring).toHaveAttribute('aria-current', 'page');
  await expect(ring).toHaveCSS('box-shadow', 'none');
  await expect(ring).toHaveCSS('border-left-width', '0px');
  const offsets = await ring.evaluate((element) => {
    const { x, width } = element.getBoundingClientRect();
    return Array.from(element.children, (child) => {
      const box = child.getBoundingClientRect();
      return Math.abs(x + width / 2 - box.x - box.width / 2);
    });
  });
  expect(Math.max(...offsets)).toBeLessThan(1);
});

test('a viewport shorter than the dock keeps every destination, the quota block and the theme toggle reachable', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await openWithQuotaRail(context, page);
  const dock = dockOf(page);
  await expectDocumentDock(page, dock);
  const dockHeight = (await dock.boundingBox())?.height ?? 0;
  expect(dockHeight).toBeGreaterThan(600 - 2 * DOCK_MARGIN_PX);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );

  await expectDockUsable(page, dock, 'document', true);

  const toggle = dock.getByRole('button', { name: 'Switch to dark theme', exact: true });
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expectInsideViewport(dock.getByRole('button', { name: 'Switch to light theme', exact: true }));
});
