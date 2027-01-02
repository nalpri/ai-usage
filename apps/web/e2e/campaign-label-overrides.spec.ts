import type { Locator, Page } from '@playwright/test';
import { expect, openHydratedReport, reportViewsFor, test, waitForFocusedReportSettled } from './browser-test';
import { apiPath } from './web-api';

const CAMPAIGN_KEY = 'fixture-machine:codex:campaign-root';
const DERIVED_LABEL = 'Build report UI';
const RENAMED_LABEL = '__init__ cleanup **literal** &amp;';
const CAMPAIGN_LABEL_PATH = apiPath('campaign/setLabelOverride');
const CAMPAIGN_OVERVIEW_PATTERN = /Campaign ·/;
const CAMPAIGN_FILTER_URL = `/?filters=${encodeURIComponent(JSON.stringify({ campaign: CAMPAIGN_KEY }))}&tab=sessions`;

const campaignFilterFromUrl = (page: Page): string | null => {
  const serializedFilters = new URL(page.url()).searchParams.get('filters');
  if (!serializedFilters) {
    return null;
  }
  const parsed: unknown = JSON.parse(serializedFilters);
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const campaign = Reflect.get(parsed, 'campaign');
  return typeof campaign === 'string' ? campaign : null;
};

const campaignRow = (page: Page, label: string): Locator =>
  page.locator('[data-session-row-id]').filter({ hasText: label }).first();

const campaignOverviewButton = (page: Page, label: string): Locator =>
  page.getByRole('button').filter({ hasText: label }).filter({ hasText: CAMPAIGN_OVERVIEW_PATTERN }).first();

const collectCampaignLabelRequests = (page: Page): string[] => {
  const paths: string[] = [];
  page.on('request', (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === CAMPAIGN_LABEL_PATH) {
      paths.push(pathname);
    }
  });
  return paths;
};

test('renames and resets one page-local campaign label without changing its filter key', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1024 });
  const campaignLabelRequests = collectCampaignLabelRequests(page);
  await openHydratedReport(page, CAMPAIGN_FILTER_URL);
  await expect.poll(() => campaignFilterFromUrl(page)).toBe(CAMPAIGN_KEY);
  await expect(page.getByTitle('Clear Campaign filter')).toContainText(`Campaign: ${CAMPAIGN_KEY}`);

  await campaignRow(page, DERIVED_LABEL).click();
  const drawer = page.getByRole('dialog', { name: 'Session details' });
  const labelInput = drawer.getByRole('textbox', { name: 'Campaign label' });
  const renameButton = drawer.getByRole('button', { exact: true, name: 'Rename' });
  await expect(labelInput).toHaveValue(DERIVED_LABEL);
  // The label edits the campaign the identity names: after its scope, before the drawer's figures.
  expect(
    await labelInput.evaluate((input) => {
      // querySelectorAll lists matches in document order.
      const ordered = [
        ...(input
          .closest('[role="dialog"]')
          ?.querySelectorAll('[data-session-drawer-campaign-scope], input, [data-session-drawer-stats]') ?? []),
      ];
      return ordered
        .filter((element) => element === input || element.tagName !== 'INPUT')
        .map((element) => {
          if (element === input) {
            return 'label';
          }
          return element.hasAttribute('data-session-drawer-stats') ? 'stats' : 'scope';
        });
    }),
  ).toEqual(['scope', 'label', 'stats']);
  await labelInput.fill(RENAMED_LABEL);
  await expect(renameButton).toBeEnabled();
  await renameButton.click();
  await expect(labelInput).toHaveValue(RENAMED_LABEL);
  await expect(drawer.getByText(RENAMED_LABEL, { exact: true })).toBeVisible();
  await expect.poll(() => campaignFilterFromUrl(page)).toBe(CAMPAIGN_KEY);

  await drawer.getByRole('button', { name: 'Close session details' }).click();
  await expect(drawer).not.toBeVisible();
  await expect(campaignRow(page, RENAMED_LABEL)).toBeVisible();

  await campaignRow(page, RENAMED_LABEL).click();
  await expect(labelInput).toHaveValue(RENAMED_LABEL);
  await expect(drawer.getByRole('button', { exact: true, name: 'Reset' })).toBeEnabled();
  await drawer.getByRole('button', { name: 'Close session details' }).click();

  const freshPage = await page.context().newPage();
  const freshPageCampaignLabelRequests = collectCampaignLabelRequests(freshPage);
  await freshPage.setViewportSize({ height: 900, width: 1024 });
  await openHydratedReport(freshPage, CAMPAIGN_FILTER_URL);
  await expect(campaignRow(freshPage, DERIVED_LABEL)).toBeVisible();
  await campaignRow(freshPage, DERIVED_LABEL).click();
  await expect(
    freshPage.getByRole('dialog', { name: 'Session details' }).getByRole('textbox', { name: 'Campaign label' }),
  ).toHaveValue(DERIVED_LABEL);
  expect(freshPageCampaignLabelRequests).toEqual([]);
  await freshPage.close();

  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' }).click();
  await waitForFocusedReportSettled(page);
  await expect(campaignOverviewButton(page, RENAMED_LABEL)).toBeVisible();
  const activity = page.getByRole('region', { name: 'Activity' });
  const chartOptions = activity.locator('details[aria-label="Explore activity"]');
  await chartOptions.locator('summary').click();
  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Campaign' });
  await expect(activity.getByTitle(RENAMED_LABEL, { exact: true })).toContainText(RENAMED_LABEL);
  await expect.poll(() => campaignFilterFromUrl(page)).toBe(CAMPAIGN_KEY);

  await campaignOverviewButton(page, RENAMED_LABEL).click();
  await expect(labelInput).toHaveValue(RENAMED_LABEL);
  const resetButton = drawer.getByRole('button', { exact: true, name: 'Reset' });
  await resetButton.click();
  await expect(labelInput).toHaveValue(DERIVED_LABEL);
  await expect(resetButton).toBeDisabled();
  await drawer.getByRole('button', { name: 'Close session details' }).click();

  await expect(campaignOverviewButton(page, DERIVED_LABEL)).toBeVisible();
  await expect(activity.getByTitle(DERIVED_LABEL, { exact: true })).toContainText(DERIVED_LABEL);
  await expect(activity.getByTitle(RENAMED_LABEL, { exact: true })).toHaveCount(0);
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).click();
  await waitForFocusedReportSettled(page);
  await expect(campaignRow(page, DERIVED_LABEL)).toBeVisible();
  await expect.poll(() => campaignFilterFromUrl(page)).toBe(CAMPAIGN_KEY);
  expect(campaignLabelRequests).toEqual([]);
});
