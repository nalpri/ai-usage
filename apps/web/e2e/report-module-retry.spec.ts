import AxeBuilder from '@axe-core/playwright';
import {
  FOCUSED_REPORT_E2E_ENABLED_KEY,
  FOCUSED_REPORT_E2E_FAILURE_KEY,
} from '../src/lib/features/report/composition/focused-report-e2e-fixture';
import { REPORT_LAZY_MODULE_E2E_FAILURE_KEY } from '../src/lib/features/report/composition/lazy-module-e2e-fixture';
import { expect, openHydratedReport, reportViewsFor, test } from './browser-test';

const MODELS_TAB_URL_PATTERN = /tab=models/;

test('a failed view module keeps its own region and Retry beside a failed read, and each Retry asks its own', async ({
  page,
}) => {
  await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
  await openHydratedReport(page);
  // The Analysis module and the next report read both fail once.
  await page.evaluate(
    ({ moduleKey, readKey }) => {
      Reflect.set(globalThis, moduleKey, 'breakdown');
      Reflect.set(globalThis, readKey, true);
    },
    { moduleKey: REPORT_LAZY_MODULE_E2E_FAILURE_KEY, readKey: FOCUSED_REPORT_E2E_FAILURE_KEY },
  );
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Analysis' }).click();

  const refusal = page.locator('[data-report-refresh-error]');
  const moduleFailure = page.getByRole('region', { name: 'Report view' });
  await expect(refusal).toContainText('The report request is temporarily unavailable.');
  await expect(moduleFailure.getByRole('status')).toHaveText('Report view is temporarily unavailable.');
  const { violations } = await new AxeBuilder({ page })
    .include('[data-report-refresh-error]')
    .include('[data-region-unavailable]')
    .analyze();
  expect(violations).toEqual([]);

  // The data Retry asks the read the refusal names; the module failure stays the same region.
  await moduleFailure.evaluate((element) => element.setAttribute('data-test-mounted', 'before-read-retry'));
  await refusal.getByRole('button', { exact: true, name: 'Retry' }).click();
  await expect(refusal).toHaveCount(0);
  await expect(moduleFailure).toHaveAttribute('data-test-mounted', 'before-read-retry');
  await expect(page.getByRole('tabpanel', { name: 'Models' })).toHaveCount(0);

  // The module Retry, from the keyboard, loads the view; its focus goes to the report results.
  const moduleRetry = moduleFailure.getByRole('button', { exact: true, name: 'Retry' });
  await moduleRetry.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tabpanel', { name: 'Models' })).toBeVisible();
  await expect(moduleFailure).toHaveCount(0);
  await expect(page.locator('[data-dashboard-panel]')).toBeFocused();
  await expect(page).toHaveURL(MODELS_TAB_URL_PATTERN);
});
