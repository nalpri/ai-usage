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
 * region: full from 936px, document below 760px) has no browser seam to reach that state and is
 * derived from the same measurements.
 */
const DOCK_MARGIN_PX = 14;
/** The plain dock (no quota block) is drawn in full from this height up; below it, compact. */
const PLAIN_FULL_MIN_HEIGHT_PX = 668;
/** The dock with the quota block's four rings is drawn in full from this height up; below it, compact. */
const QUOTA_FULL_MIN_HEIGHT_PX = 892;
/** The compact dock without a quota block stays fixed down to this height. */
const PLAIN_FIXED_MIN_HEIGHT_PX = 593;
/** The compact dock with the quota block's four rings stays fixed down to this height. */
const QUOTA_FIXED_MIN_HEIGHT_PX = 718;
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
  await page.goto('/');
  await waitForHydratedReport(page);
  await page.getByRole('button', { name: 'Provider quota unavailable. Retry', exact: true }).click();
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
  // Ten destinations and the theme toggle, plus the quota trigger when the rings are drawn.
  expect(controlCount).toBe(quota ? 12 : 11);
  await controls.first().focus();
  for (let index = 0; index < controlCount; index += 1) {
    const control = controls.nth(index);
    await expect(control).toBeFocused();
    await expectInsideViewport(control);
    await page.keyboard.press('Tab');
  }

  for (const link of await dock.getByRole('link').all()) {
    await link.hover();
    const tooltip = link.locator('[data-rail-tooltip]');
    await expect(tooltip).toBeVisible();
    await expectInsideViewport(tooltip);
    await expectNoClippingAncestorWithin(tooltip);
  }
  await page.mouse.move(DOCK_MARGIN_PX * 8, 0);

  if (!quota) {
    return await dock.ariaSnapshot();
  }
  const trigger = dock.getByRole('button', { name: 'Provider quota', exact: true });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  if (tier === 'document') {
    // The flyout is placed against the dock's bottom: with that edge in view it opens whole.
    await dock.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  }
  const flyout = page.locator('[data-quota-flyout]');
  await expect(flyout).toBeVisible();
  await expectInsideViewport(flyout);
  await expectInsideViewport(trigger);
  await expectNoClippingAncestorWithin(flyout);
  expect((await viewportBox(flyout)).left).toBeGreaterThanOrEqual((await viewportBox(dock)).right);
  const tree = await dock.ariaSnapshot();
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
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
  const trigger = dock.getByRole('button', { name: 'Provider quota', exact: true });
  const percentages = dock.locator('[data-provider-quota-compact-value]');
  await expectTier(page, dock, 'full');
  for (const percentage of await percentages.all()) {
    await expect(percentage).toHaveCSS('display', 'block');
  }
  await expect(trigger).toHaveAccessibleName('Provider quota');
  await expect(trigger).toHaveAccessibleDescription('');
  const fullTree = await expectDockUsable(page, dock, 'full', true);
  // The flyout is where the values reach assistive technology: the ring content is `aria-hidden`.
  expect(fullTree).toContain('71%');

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
    await expect(trigger).toHaveAccessibleName('Provider quota');
    await expect(trigger).toHaveAccessibleDescription('');
    expect(await expectDockUsable(page, dock, tier, true)).toBe(fullTree);
  }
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

  // Keyboard: every control of the dock, in order, scrolls into view as it takes focus.
  const controls = dock.locator('a, button');
  const controlCount = await controls.count();
  // Ten destinations, the quota trigger and the theme toggle.
  expect(controlCount).toBe(12);
  await controls.first().focus();
  for (let index = 0; index < controlCount; index += 1) {
    const control = controls.nth(index);
    await expect(control).toBeFocused();
    await expectInsideViewport(control);
    await page.keyboard.press('Tab');
  }

  // Pointer: each destination's hover label opens beside it, whole, with nothing clipping it.
  for (const link of await dock.getByRole('link').all()) {
    await link.hover();
    const tooltip = link.locator('[data-rail-tooltip]');
    await expect(tooltip).toBeVisible();
    await expectInsideViewport(tooltip);
    await expectNoClippingAncestorWithin(tooltip);
  }

  // The flyout is placed against the dock's bottom: with that edge scrolled into view it opens whole.
  const trigger = dock.getByRole('button', { name: 'Provider quota', exact: true });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await dock.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  const flyout = page.locator('[data-quota-flyout]');
  await expect(flyout).toBeVisible();
  await expectInsideViewport(flyout);
  await expectInsideViewport(trigger);
  await expectNoClippingAncestorWithin(flyout);
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  const toggle = dock.getByRole('button', { name: 'Switch to dark theme', exact: true });
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expectInsideViewport(dock.getByRole('button', { name: 'Switch to light theme', exact: true }));
});
