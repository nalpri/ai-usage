import type { Locator, Page } from '@playwright/test';
import { expect, openHydratedReport, test } from './browser-test';

test('the header search stays quiet while typing and shows focus on explicit keyboard navigation', async ({ page }) => {
  await openHydratedReport(page);
  const search = reportQueryField(page);
  await expect(search).toHaveCount(1);
  await expect(page.locator('[data-workspace-topbar] input[role=combobox]')).toBeVisible();
  const controls = page.locator('[data-dashboard-filter-stack] .bar');
  const idle = await controls.evaluate((element) => getComputedStyle(element).borderColor);
  await search.click();
  await expect(search).toHaveCSS('outline-style', 'none');
  await expect(search).toHaveCSS('box-shadow', 'none');
  await page.mouse.move(0, 0);
  await search.pressSequentially('cod');
  await expect(controls).toHaveCSS('border-color', idle);
  await expect(controls).toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Group by', { exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(search).toBeFocused();
  await expect(controls).not.toHaveCSS('box-shadow', 'none');
  await search.click();
  await expect(controls).toHaveCSS('box-shadow', 'none');
});

test('focuses the report query with slash but never steals an IME composition', async ({ page }) => {
  await openHydratedReport(page);
  const search = page.getByRole('combobox', {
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

test('shows dimension values and maintains one keyboard focus in the suggestions', async ({ page }) => {
  await openHydratedReport(page);
  const search = reportQueryField(page);
  await search.focus();
  const options = page.getByRole('listbox', { name: 'Session filters' });
  await expect(options.getByRole('option')).toHaveCount(7);
  await search.press('ArrowDown');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(options.getByRole('option', { name: 'Harness Codex' })).toBeVisible();
  await expect(search).toBeFocused();
  await search.press('Escape');
  await expect(options.getByRole('option')).toHaveCount(7);
  await search.press('Escape');
  await expect(options).toBeHidden();
});

test('the narrow picker fits and a suggestion creates a removable exact filter', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await openHydratedReport(page);
  const search = reportQueryField(page);
  await search.fill('codex');
  const list = page.getByRole('listbox', { name: 'Session filters' });
  const box = await list.boundingBox();
  if (!box) {
    throw new Error('No suggestion geometry');
  }
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await list.getByRole('option', { name: 'Harness Codex' }).click();
  await expect(page.getByTitle('Clear Harness filter')).toContainText('Codex');
  expect(new URL(page.url()).searchParams.has('q')).toBe(false);
  await page.getByTitle('Clear Harness filter').click();
  await expect(page.getByTitle('Clear Harness filter')).toHaveCount(0);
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
  const controls = header.locator('[data-dashboard-filter-stack]');
  const controlsBox = await controls.boundingBox();
  expect(controlsBox?.y).toBeLessThanOrEqual(54);
  expect(controlsBox?.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height);
  await expect(controls).toBeVisible();
  await status.hover();
  const details = page.getByRole('dialog', { name: 'Collection details' });
  await expect(details.getByRole('button', { name: 'Collect now' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

const reportQueryField = (page: Page): Locator =>
  page.getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' });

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
const BUILD_REPORT_SESSION = /^Open details for Build report UI\./;

test('an expanding search stays scoped across history, reload and keyboard return from the drawer', async ({
  page,
}) => {
  await openHydratedReport(page, '/?origin=%5B%5D');
  const search = reportQueryField(page);
  const text = 'İ'.repeat(300);
  await search.fill(text);
  await search.press('Enter');
  const chip = page.getByTitle('Clear Query filter');
  const empty = page.getByRole('heading', { name: 'No sessions match these filters' });
  await expect(empty).toBeVisible();
  await expect(chip).toContainText(text);
  await page.goBack();
  await expect(chip).toHaveCount(0);
  await page.goForward();
  await expect(empty).toBeVisible();
  await page.reload();
  await expect(empty).toBeVisible();
  expect(new URL(page.url()).searchParams.get('q')).toBe(text);
  await chip.click();
  const opener = page.getByRole('button', { name: BUILD_REPORT_SESSION });
  await opener.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Session details', exact: true });
  await expect(drawer).toBeVisible();
  await page.goBack();
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
});
test('only submitting the text changes the URL, Back drops a pending draft', async ({ page }) => {
  await openHydratedReport(page);
  const addresses = trackAddressChanges(page);
  const search = reportQueryField(page);
  await search.fill('report');
  expect(addresses).toEqual([]);
  await search.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('report');
  await expect(page.getByTitle('Clear Query filter')).toContainText('report');
  expect(addresses).toHaveLength(1);
  await search.fill('discard');
  await page.goBack();
  await expect(search).toHaveValue('');
  expect(new URL(page.url()).searchParams.has('q')).toBe(false);
});
