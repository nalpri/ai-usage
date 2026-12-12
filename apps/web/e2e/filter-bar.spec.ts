import type { Locator, Page } from '@playwright/test';
import { expect, openHydratedReport, test } from './browser-test';

const PIXEL_TOLERANCE = 1;
const ZAG_OVERFLOW_PADDING = 8;

const filterTrigger = (page: Page, name: 'harness' | 'machine' | 'origin'): Locator =>
  page.getByRole('button', { name: `Filter by ${name}` });

const openFilter = async (
  page: Page,
  name: 'harness' | 'machine' | 'origin',
  title: 'Harness' | 'Machine' | 'Session origin',
): Promise<{ dialog: Locator; trigger: Locator }> => {
  const trigger = filterTrigger(page, name);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog).toBeVisible();
  return { dialog, trigger };
};

const expectAnchoredUnder = async (page: Page, trigger: Locator, dialog: Locator): Promise<void> => {
  const [dialogBox, triggerBox, layoutWidth] = await Promise.all([
    dialog.boundingBox(),
    trigger.boundingBox(),
    page.evaluate(() => Math.min(document.documentElement.clientWidth, document.documentElement.scrollWidth)),
  ]);
  if (!(dialogBox && triggerBox)) {
    throw new Error('Filter trigger and dialog must expose geometry');
  }

  const triggerBottom = triggerBox.y + triggerBox.height;
  expect(dialogBox.y + PIXEL_TOLERANCE).toBeGreaterThanOrEqual(triggerBottom);
  expect(dialogBox.y - triggerBottom).toBeLessThanOrEqual(ZAG_OVERFLOW_PADDING);
  expect(dialogBox.width + PIXEL_TOLERANCE).toBeGreaterThanOrEqual(triggerBox.width);

  const fitsToTheRight = triggerBox.x + dialogBox.width <= layoutWidth - ZAG_OVERFLOW_PADDING;
  if (fitsToTheRight) {
    expect(Math.abs(dialogBox.x - triggerBox.x)).toBeLessThanOrEqual(PIXEL_TOLERANCE);
  } else {
    // Floating positioning can flip to bottom-end when that fits before shifting to the
    // viewport edge. Both keep the menu anchored; a wider trigger now makes the flip possible.
    const right = dialogBox.x + dialogBox.width;
    expect(
      Math.min(
        Math.abs(right - (triggerBox.x + triggerBox.width)),
        Math.abs(right - (layoutWidth - ZAG_OVERFLOW_PADDING)),
      ),
    ).toBeLessThanOrEqual(PIXEL_TOLERANCE);
    expect(dialogBox.x).toBeGreaterThanOrEqual(ZAG_OVERFLOW_PADDING - PIXEL_TOLERANCE);
    expect(right).toBeLessThanOrEqual(layoutWidth - ZAG_OVERFLOW_PADDING + PIXEL_TOLERANCE);
  }
};

test('focuses the report query with slash but never steals an IME composition', async ({ page }) => {
  await openHydratedReport(page);
  const search = page.getByRole('textbox', {
    name: 'Filter sessions by title, project, model, provider, or harness',
  });
  await expect(search).toHaveAttribute('aria-keyshortcuts', '/');

  const overview = page.getByRole('link', { exact: true, name: 'Overview' });
  await overview.focus();
  await page.evaluate(() =>
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, isComposing: true, key: '/' })),
  );
  await expect(overview).toBeFocused();

  await page.keyboard.press('/');
  await expect(search).toBeFocused();
});

test('presents a pressed All row for every neutral checkbox filter', async ({ page }) => {
  await openHydratedReport(page);
  for (const filter of [
    { all: 'All harnesses', name: 'harness', title: 'Harness' },
    { all: 'All origins', name: 'origin', title: 'Session origin' },
    { all: 'All machines', name: 'machine', title: 'Machine' },
  ] as const) {
    const { dialog } = await openFilter(page, filter.name, filter.title);
    await expect(dialog.getByRole('button', { name: filter.all })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
  }
});

test('shows and removes the active Origin filter without relying on Clear all', async ({ page }) => {
  await openHydratedReport(page);
  const { dialog } = await openFilter(page, 'origin', 'Session origin');
  await dialog.getByTitle('Human').click();

  const originPill = page.getByRole('button', { name: 'Origin: Human ×' });
  await expect(originPill).toBeVisible();
  await originPill.click();
  await expect(originPill).toHaveCount(0);
  expect(new URL(page.url()).searchParams.getAll('origin')).toEqual([]);
});

test('anchors every desktop filter dialog below its trigger at no less than trigger width', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await openHydratedReport(page);
  for (const filter of [
    { name: 'harness', title: 'Harness' },
    { name: 'origin', title: 'Session origin' },
    { name: 'machine', title: 'Machine' },
  ] as const) {
    const { dialog, trigger } = await openFilter(page, filter.name, filter.title);
    await expectAnchoredUnder(page, trigger, dialog);
    await page.keyboard.press('Escape');
  }
});

test('anchors shifted Origin and Machine dialogs below their narrow triggers at the viewport edge', async ({
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openHydratedReport(page);
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  for (const filter of [
    { name: 'origin', title: 'Session origin' },
    { name: 'machine', title: 'Machine' },
  ] as const) {
    const { dialog, trigger } = await openFilter(page, filter.name, filter.title);
    await expectAnchoredUnder(page, trigger, dialog);
    await page.keyboard.press('Escape');
  }
});

test('renders the longest machine option on one visible unclipped line', async ({ page }) => {
  await openHydratedReport(page);
  const { dialog } = await openFilter(page, 'machine', 'Machine');
  const label = dialog.getByTitle('Fixture Machine Secondary · Freshness unavailable');
  expect(
    await label.evaluate(
      (element, tolerance) =>
        getComputedStyle(element).whiteSpace === 'nowrap' &&
        element.getClientRects().length === 1 &&
        element.scrollWidth <= element.clientWidth + tolerance,
      PIXEL_TOLERANCE,
    ),
  ).toBe(true);
});

test('keeps global collection status in the header at the 768px breakpoint', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 768 });
  await openHydratedReport(page);
  const header = page.locator('[data-workspace-topbar]');
  const status = header.getByRole('button', { name: 'Collection status' });
  await expect(status).toBeVisible();
  await expect(page.locator('[data-dashboard-filter-stack] [data-source-summary]')).toHaveCount(0);
  const [statusBox, headerBox] = await Promise.all([status.boundingBox(), header.boundingBox()]);
  if (!(statusBox && headerBox)) {
    throw new Error('Header collection status must expose geometry');
  }
  expect(statusBox.y).toBeGreaterThanOrEqual(headerBox.y);
  expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
  expect(headerBox.height).toBeLessThanOrEqual(54);
  await status.hover();
  const details = page.getByRole('dialog', { name: 'Collection details' });
  await expect(details.getByRole('button', { name: 'Collect now' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

const reportQueryField = (page: Page): Locator =>
  page.getByRole('textbox', { name: 'Filter sessions by title, project, model, provider, or harness' });

/**
 * Every address change of the main frame from now on, in order: one navigation emits several
 * events for one address, so only a change from the last seen address counts.
 */
const trackAddressChanges = (page: Page): string[] => {
  const addresses: string[] = [];
  let last = page.url();
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && frame.url() !== last) {
      last = frame.url();
      addresses.push(last);
    }
  });
  return addresses;
};

/**
 * Opens the report with page timers paused, so the 150 ms query delay elapses only when a test
 * advances the clock: "nothing committed yet" and "committed once" do not race the machine's load.
 */
const openReportWithPausedTimers = async (page: Page): Promise<void> => {
  await page.clock.install();
  await openHydratedReport(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
};

test('typing a query commits once', async ({ page }) => {
  await openReportWithPausedTimers(page);
  const startUrl = page.url();
  const addresses = trackAddressChanges(page);
  const historyLength = await page.evaluate(() => history.length);
  const search = reportQueryField(page);

  await search.click();
  await search.pressSequentially('abcd', { delay: 30 });
  await expect(search).toHaveValue('abcd');
  // A negative check needs real time for a wrong navigation to land; the page clock stays paused.
  await page.waitForTimeout(300);
  expect(page.url()).toBe(startUrl);

  await page.clock.runFor(150);
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('abcd');
  expect(addresses).toHaveLength(1);
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);
  // The field keeps focus across its own write, so typing continues in the same edit.
  await expect(search).toBeFocused();

  // Enter commits a pending draft without waiting for the delay, replacing the edit's entry.
  await search.pressSequentially('e');
  await search.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('abcde');
  expect(addresses).toHaveLength(2);
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);
});

test('history traversal before the deadline drops the draft', async ({ page }) => {
  await openReportWithPausedTimers(page);
  const startUrl = page.url();
  const search = reportQueryField(page);

  await search.click();
  await search.pressSequentially('a');
  await search.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('a');

  await search.pressSequentially('b');
  await page.goBack();
  await expect.poll(() => page.url()).toBe(startUrl);
  const addresses = trackAddressChanges(page);
  // Well past the deadline: the cancelled draft must not write over the restored address.
  await page.clock.runFor(400);
  await page.waitForTimeout(300);
  await expect(search).toHaveValue('');
  expect(page.url()).toBe(startUrl);
  expect(addresses).toEqual([]);
});

test('a burst that leaves the query unchanged keeps Back on the unfiltered report', async ({ page }) => {
  await openReportWithPausedTimers(page);
  const startUrl = page.url();
  const historyLength = await page.evaluate(() => history.length);
  const search = reportQueryField(page);

  await search.click();
  await search.pressSequentially('a');
  await search.press('Backspace');
  await page.clock.runFor(150);
  // A negative check needs real time for a wrong navigation to land; the page clock stays paused.
  await page.waitForTimeout(300);
  expect(page.url()).toBe(startUrl);

  // The next real edit opens its own entry: it must not replace the unfiltered one.
  await search.pressSequentially('b');
  await page.clock.runFor(150);
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('b');
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);

  await page.goBack();
  await expect.poll(() => page.url()).toBe(startUrl);
});
