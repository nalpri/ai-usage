import { expect, openHydratedReport, test } from './browser-test';

const MAX_SESSION_ROW_TEXT_LENGTH = 600;

test('makes the neutral origin default and keeps singleton campaigns unqualified', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1024 });
  await openHydratedReport(page, '/?tab=sessions');

  await expect(page.getByTitle('Clear Origin filter')).toHaveCount(0);
  await page.locator('[data-dashboard-filter-stack] input[role=combobox]').click();
  await page.getByRole('option', { name: 'Origin ›' }).click();
  const list = page.getByRole('listbox', { name: 'Session filters' });
  for (const origin of ['Human', 'Delegated', 'Automated review']) {
    await expect(list.getByText(origin, { exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // Only the session whose harness declared a non-interactive launch says so (ADR 0110).
  await expect(page.locator('[data-session-row-id] [data-session-launch="exec"]')).toHaveCount(1);
  await expect(
    page.locator('[data-session-row-id]').filter({ hasText: 'Build report UI' }).locator('[data-session-launch]'),
  ).toHaveText('· Non-interactive');
  await expect(
    page.locator('[data-session-row-id]').filter({ hasText: 'Recover Claude history' }).getByText('Non-interactive'),
  ).toHaveCount(0);

  await expect(page.getByText('Campaign · 3 sessions', { exact: true })).toBeVisible();
  await expect(page.getByText('Campaign · 1 session', { exact: true })).toHaveCount(0);

  const singletonRow = page
    .locator('[data-session-row-id][data-depth="0"]')
    .filter({ hasText: 'Recover Claude history' });
  await expect(singletonRow.getByRole('button', { name: 'Expand campaign Recover Claude history' })).toHaveCount(0);
  await singletonRow.click();
  const drawer = page.getByRole('dialog', { name: 'Session details' });
  await expect(drawer).toBeVisible();

  // The open panel covers the row's right side; its first cell stays visible beside the panel.
  await page.locator('[data-session-row-id]').filter({ hasText: 'Build report UI' }).locator('td').first().click();
  await expect(drawer.locator('[data-detail-item="API value"]')).toContainText('$4.21');
  const campaignScope = drawer.locator('[data-session-drawer-campaign-scope]');
  await expect(campaignScope).toHaveText('Campaign · 3 sessions');
  // The qualifier must describe the whole campaign, not just what the Members tab lists.
  await expect(campaignScope).toHaveAttribute(
    'title',
    "Values here cover the whole campaign: every session matching the current filters plus its rolled-up automated reviews, including any not listed under Members. Rounds and Timeline read the root session's local history.",
  );
  await drawer.getByRole('tab', { name: 'Summary' }).click();
  await expect(drawer.locator('[data-detail-item="Subagent"]')).toContainText('No');
  // The campaign header and the stat strip state one aggregation, not two.
  // All four header values come from the campaign row, not a re-aggregation of the member page:
  // 3.20+0.17+0.84, 73,500+32,600+48,800, 22+11+16, 64+18+27.
  await drawer.getByRole('tab', { name: 'Members · 3' }).click();
  const campaignTotals = drawer.locator('[data-campaign-totals]');
  await expect(campaignTotals).toHaveText('$4.21 API · 155k fresh tokens · 49 turns · 109 tools');
  // "Tune collector fixtures" is the automated review and it is one of the three listed
  // rows, so nothing is unaccounted for and no rollup suffix may claim otherwise.
  const campaignCounts = drawer.locator('[data-campaign-session-counts]');
  await expect(campaignCounts).toContainText('3 / 3 sessions shown');
  await expect(campaignCounts).not.toContainText('automated review');
  await expect(drawer.getByText('Tune collector fixtures', { exact: true })).toBeVisible();
});

test('ignores legacy campaign opt-out URLs and keeps every top-level row bounded and campaign-shaped', async ({
  page,
}) => {
  await page.setViewportSize({ height: 900, width: 1024 });
  await openHydratedReport(page, '/?campaigns=off&tab=sessions');

  await expect(page.getByRole('checkbox', { name: 'Group campaigns' })).toHaveCount(0);
  await expect(page.getByText('Group campaigns', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Campaign · 3 sessions', { exact: true })).toBeVisible();
  await expect(page.getByText('Campaign · 1 session', { exact: true })).toHaveCount(0);

  const sessionRows = page.locator('[data-session-row-id]');
  await expect(sessionRows.first()).toBeVisible();
  const textLengths = await sessionRows.evaluateAll((rows) => rows.map((row) => row.textContent?.length ?? 0));
  expect(textLengths.every((length) => length <= MAX_SESSION_ROW_TEXT_LENGTH)).toBe(true);
});
