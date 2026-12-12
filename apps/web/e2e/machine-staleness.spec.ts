import { expect, openHydratedReport, test, waitForFocusedReportSettled } from './browser-test';

const serializedSearchValues = (url: string): string => [...new URL(url).searchParams.values()].join(' ');

test('surfaces a stale machine outside sync while preserving its raw filter value', async ({ page }) => {
  await openHydratedReport(page, '/?range=all');
  expect(new URL(page.url()).pathname).toBe('/');

  const activity = page.getByRole('region', { name: 'Activity' });
  const chartOptions = activity.locator('details[aria-label="Explore activity"]');
  await chartOptions.locator('summary').click();
  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Machine' });
  await expect(activity.getByTitle('Filter by Fixture Machine · Stale')).toContainText('Fixture Machine · Stale');

  await page.locator('[data-dashboard-filter-stack] input[role=combobox]').click();
  await page.getByRole('option', { name: 'Machine ›' }).click();
  const machineOptions = page.getByRole('listbox', { name: 'Session filters' });
  const staleMachineOption = machineOptions.getByRole('option', { name: 'Machine Fixture Machine · Stale' });
  await expect(staleMachineOption).toBeVisible();
  await expect(staleMachineOption).toHaveAttribute('aria-selected', 'false');
  const longMachineLabel = machineOptions.getByTitle('Fixture Machine Secondary · Freshness unavailable');
  expect(
    await longMachineLabel.evaluate(
      (element) =>
        getComputedStyle(element).whiteSpace === 'nowrap' &&
        element.getClientRects().length === 1 &&
        element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  await machineOptions.getByTitle('Fixture Machine · Stale').click();
  await expect.poll(() => serializedSearchValues(page.url())).toContain('fixture-machine');
  await waitForFocusedReportSettled(page);
  await expect(page.getByTitle('Clear Machine filter')).toContainText('Fixture Machine · Stale');
  expect(serializedSearchValues(page.url())).not.toContain('Stale');
});
