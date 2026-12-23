import {
  FOCUSED_REPORT_E2E_ENABLED_KEY,
  FOCUSED_REPORT_E2E_MISSING_TOKEN_COUNTERS_KEY,
} from '../src/lib/features/report/composition/focused-report-e2e-fixture';
import { expect, openHydratedReport, test, waitForFocusedReportSettled } from './browser-test';

const missingMention = /1 of 1 sessions without token counters/;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ({ enabled, missing }) => {
      Reflect.set(globalThis, enabled, true);
      Reflect.set(globalThis, missing, true);
    },
    { enabled: FOCUSED_REPORT_E2E_ENABLED_KEY, missing: FOCUSED_REPORT_E2E_MISSING_TOKEN_COUNTERS_KEY },
  );
});

test('a session known only from prompt history stays unmeasured in its activity and drawer', async ({ page }) => {
  const address = '/?range=all&q=Prompt%20history%20fixture';
  const mention = '1 of 1 sessions without token counters';
  await openHydratedReport(page, address);
  await waitForFocusedReportSettled(page);
  const day = page.getByRole('button', { name: 'Busiest day' });
  await expect(day).toContainText(mention);
  await expect(day).not.toContainText('$0.00');
  await expect(page.locator('[data-heatmap-day]')).toHaveAttribute('title', missingMention);
  await page.getByRole('button', { name: 'Inspect activity timeline' }).focus();
  const readout = page.locator('[data-timeline-readout]');
  await expect(readout).toContainText(`API value: — · ${mention}`);
  await expect(readout).not.toContainText('$0.00');
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText(`— API value · ${mention}`);
  const hour = page.locator('button[data-weekday="0"][data-hour="9"]');
  await hour.scrollIntoViewIfNeeded();
  await hour.hover();
  await expect(page.getByRole('tooltip')).toContainText(mention);
  await expect(page.getByRole('tooltip')).not.toContainText('$0.00');

  await openHydratedReport(page, `${address}&tab=sessions`);
  await page.locator('[data-session-row-id]').filter({ hasText: 'Prompt history fixture' }).click();
  const drawer = page.getByRole('dialog', { name: 'Session details' });
  const api = drawer.locator('[data-detail-item="API value"]');
  await expect(api).toContainText('—');
  await expect(api).toContainText(mention);
  await expect(api).not.toContainText('$0.00');
  await expect(drawer.locator('[data-session-drawer-position]')).toHaveText('1 matching session');
  const labels = drawer.locator('[data-session-drawer-stats] [data-detail-item] > div:first-child');
  await expect(labels).toHaveCount(4);
  const tops = await labels.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
});

test('a week keeps its measured value beside the sessions without an origin or counters', async ({ page }) => {
  const filters = encodeURIComponent(JSON.stringify({ model: ['usage unavailable', 'gpt-5.3-codex'] }));
  await openHydratedReport(page, `/?origin=[]&group=${encodeURIComponent('["origin"]')}&filters=${filters}`);
  await waitForFocusedReportSettled(page);
  const activity = page.getByRole('region', { name: 'Activity' });
  await activity.locator('details[aria-label="Explore activity"] > summary').click();
  await activity.getByRole('radio', { exact: true, name: 'Week' }).click();
  await waitForFocusedReportSettled(page);
  await activity.getByRole('button', { name: 'Inspect activity timeline' }).focus();
  await page.keyboard.press('End');
  const readout = activity.locator('[data-timeline-readout]');
  await expect(readout).toContainText('API value: $3.20');
  await expect(readout.getByText('Not classified').locator('..')).toContainText(
    '— · 1 of 1 sessions without token counters',
  );
  await expect(readout).not.toContainText('$0.00');
});

test('Members retains the measured campaign value while marking a child without counters', async ({ page }) => {
  await openHydratedReport(page, '/?tab=sessions&range=all');
  await page.locator('[data-session-row-id]').filter({ hasText: 'Build report UI' }).click();
  const drawer = page.getByRole('dialog', { name: 'Session details' });
  await drawer.getByRole('tab', { name: 'Members · 5' }).click();
  await expect(drawer.locator('[data-campaign-totals]')).toContainText('$4.21 API · 155k fresh tokens');
  const members = drawer.getByRole('list', { name: 'Campaign members' });
  await expect(drawer.locator('[data-campaign-session-counts]')).toContainText('5 / 5 sessions shown');
  const child = members.getByRole('button', { name: 'session-owned-child-fixture' });
  await expect(child).toContainText('— API · — fresh · ');
  await expect(child).toContainText('1 of 1 sessions without token counters');
  await expect(child).not.toContainText('$0.00');
});
