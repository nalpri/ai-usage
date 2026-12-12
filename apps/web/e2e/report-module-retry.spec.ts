import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  FOCUSED_REPORT_E2E_CONTROL_KEY,
  FOCUSED_REPORT_E2E_ENABLED_KEY,
  FOCUSED_REPORT_E2E_FAILURE_KEY,
} from '../src/lib/features/report/composition/focused-report-e2e-fixture';
import {
  REPORT_LAZY_MODULE_E2E_FAILURE_KEY,
  REPORT_LAZY_MODULE_E2E_HOLD_KEY,
} from '../src/lib/features/report/composition/lazy-module-e2e-fixture';
import { expect, openHydratedReport, reportViewsFor, test } from './browser-test';

const MODELS_TAB_URL_PATTERN = /tab=models/;
// The first refusal, before any Retry has failed.
const FIRST_REFUSAL_PATTERN = /^The report request is temporarily unavailable\.\s*Retry$/u;
// Where a test keeps the resolver of the module hold it armed.
const RELEASE_KEY = '__aiUsageE2EReleaseLazyReportModule';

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
  await expect(moduleFailure.getByRole('status')).toHaveText('Report view is unavailable.');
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

  // A module Retry that fails again says so, and focus stays on its Retry.
  const moduleRetry = moduleFailure.getByRole('button', { exact: true, name: 'Retry' });
  await page.evaluate((key) => Reflect.set(globalThis, key, 'breakdown'), REPORT_LAZY_MODULE_E2E_FAILURE_KEY);
  await moduleRetry.focus();
  await page.keyboard.press('Enter');
  await expect(moduleFailure.getByRole('status')).toHaveText('Report view is unavailable. Retry failed. Try again.');
  await expect(moduleFailure).toHaveAttribute('data-test-mounted', 'before-read-retry');
  await expect(moduleRetry).toBeFocused();

  // The module Retry, from the keyboard, loads the view; its focus goes to the report results.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tabpanel', { name: 'Models' })).toBeVisible();
  await expect(moduleFailure).toHaveCount(0);
  await expect(page.locator('[data-dashboard-panel]')).toBeFocused();
  await expect(page).toHaveURL(MODELS_TAB_URL_PATTERN);
});

const controlFocusedResponse = async (page: Page, action: 'arm' | 'release' | 'waitUntilBlocked'): Promise<void> => {
  await page.evaluate(
    async ({ action: requestedAction, controlKey }) => {
      const control = Reflect.get(globalThis, controlKey);
      const command = control && typeof control === 'object' ? Reflect.get(control, requestedAction) : undefined;
      if (typeof command !== 'function') {
        throw new Error(`Focused E2E response control cannot ${requestedAction}`);
      }
      await Promise.resolve(Reflect.apply(command, control, []));
    },
    { action, controlKey: FOCUSED_REPORT_E2E_CONTROL_KEY },
  );
};

test('a held data Retry that fails again keeps the same refusal region and its focused Retry, and says so', async ({
  page,
}) => {
  await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
  await openHydratedReport(page);
  await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
  await page
    .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
    .fill('failure-filter');
  await page.keyboard.press('Enter');
  const refusal = page.locator('[data-report-refresh-error]');
  await expect(refusal).toHaveText(FIRST_REFUSAL_PATTERN);
  await refusal.evaluate((element) => element.setAttribute('data-test-mounted', 'before-retry'));

  // The Retry is held, then refused again.
  await controlFocusedResponse(page, 'arm');
  await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
  const retry = refusal.getByRole('button', { exact: true, name: 'Retry' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await controlFocusedResponse(page, 'waitUntilBlocked');
  await expect(refusal).toHaveAttribute('data-test-mounted', 'before-retry');
  await expect(retry).toHaveAttribute('aria-busy', 'true');
  await expect(retry).toBeFocused();
  await controlFocusedResponse(page, 'release');
  await expect(refusal).toContainText('The report request is temporarily unavailable. Retry failed. Try again.');
  await expect(refusal).toHaveAttribute('data-test-mounted', 'before-retry');
  await expect(retry).toHaveAttribute('aria-busy', 'false');
  await expect(retry).toBeFocused();

  // A second Retry that fails again changes the announced text again: held, it drops only the earlier
  // "Retry failed"; refused, it says so once more, in the same region with focus on Retry.
  await controlFocusedResponse(page, 'arm');
  await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
  await page.keyboard.press('Enter');
  await controlFocusedResponse(page, 'waitUntilBlocked');
  await expect(refusal).toHaveText(FIRST_REFUSAL_PATTERN);
  await expect(refusal).toHaveAttribute('data-test-mounted', 'before-retry');
  await expect(retry).toBeFocused();
  await controlFocusedResponse(page, 'release');
  await expect(refusal).toContainText('The report request is temporarily unavailable. Retry failed. Try again.');
  await expect(refusal).toHaveAttribute('data-test-mounted', 'before-retry');
  await expect(retry).toBeFocused();

  // A Retry the read answers clears the refusal.
  await page.keyboard.press('Enter');
  await expect(refusal).toHaveCount(0);
});

test('a data Retry the read answers hands its focus to the report results, not to the page', async ({ page }) => {
  await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
  await openHydratedReport(page);
  await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
  await page
    .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
    .fill('failure-filter');
  await page.keyboard.press('Enter');
  const refusal = page.locator('[data-report-refresh-error]');
  await expect(refusal).toHaveText(FIRST_REFUSAL_PATTERN);
  await refusal.getByRole('button', { exact: true, name: 'Retry' }).focus();
  await page.keyboard.press('Enter');
  await expect(refusal).toHaveCount(0);
  await expect(page.locator('[data-dashboard-panel]')).toBeFocused();
});

// Where a test keeps what a reader of the refusal's live region is given.
const ANNOUNCED_KEY = '__aiUsageE2ERefusalAnnounced';
const REFUSED = 'The report request is temporarily unavailable.';
const REFUSED_AGAIN = 'The report request is temporarily unavailable. Retry failed. Try again.';

test('the refusal region says nothing while each Retry runs, then exactly what that Retry settled on', async ({
  page,
}) => {
  await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
  await openHydratedReport(page);
  await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
  await page
    .getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' })
    .fill('failure-filter');
  await page.keyboard.press('Enter');
  const refusal = page.locator('[data-report-refresh-error]');
  await expect(refusal).toHaveText(FIRST_REFUSAL_PATTERN);
  await refusal.evaluate((element) => element.setAttribute('data-test-mounted', 'before-retry'));

  // A reader of a polite live region is given its text whenever it changes while the region is not busy,
  // and once more when the region stops being busy; the region leaving the page ends what it says.
  await refusal.evaluate((section, key) => {
    const announced: string[] = [];
    Reflect.set(globalThis, key, announced);
    // The region's text, without its Retry button.
    const textOf = (): string => section.firstElementChild?.firstElementChild?.textContent?.trim() ?? '';
    let lastBusy = section.getAttribute('aria-busy') === 'true';
    let lastText = textOf();
    announced.push(lastText);
    const observer = new MutationObserver(() => {
      if (!section.isConnected) {
        announced.push('gone');
        observer.disconnect();
        return;
      }
      const busy = section.getAttribute('aria-busy') === 'true';
      const text = textOf();
      if (!busy && (lastBusy || text !== lastText)) {
        announced.push(text);
      }
      lastBusy = busy;
      lastText = text;
    });
    observer.observe(section, { attributes: true, characterData: true, childList: true, subtree: true });
    observer.observe(document.body, { childList: true, subtree: true });
  }, ANNOUNCED_KEY);
  const announced = (): Promise<unknown> => page.evaluate((key) => Reflect.get(globalThis, key), ANNOUNCED_KEY);
  const retry = refusal.getByRole('button', { exact: true, name: 'Retry' });
  await retry.focus();

  const steps = [
    { answer: 'refuse', settled: [REFUSED, REFUSED_AGAIN] },
    { answer: 'refuse', settled: [REFUSED, REFUSED_AGAIN, REFUSED_AGAIN] },
    { answer: 'answer', settled: [REFUSED, REFUSED_AGAIN, REFUSED_AGAIN, 'gone'] },
  ] as const;
  for (const [index, step] of steps.entries()) {
    await controlFocusedResponse(page, 'arm');
    if (step.answer === 'refuse') {
      await page.evaluate((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_FAILURE_KEY);
    }
    await page.keyboard.press('Enter');
    await controlFocusedResponse(page, 'waitUntilBlocked');
    // Held open: the region is busy, the same element, and has given the reader nothing new.
    await expect(refusal, `Retry ${index + 1} held`).toHaveAttribute('aria-busy', 'true');
    await expect(refusal).toHaveAttribute('data-test-mounted', 'before-retry');
    await expect(retry).toBeFocused();
    expect(await announced(), `Retry ${index + 1} held`).toEqual(step.settled.slice(0, -1));
    await controlFocusedResponse(page, 'release');
    if (step.answer === 'refuse') {
      await expect(refusal, `Retry ${index + 1} settled`).toHaveAttribute('aria-busy', 'false');
      await expect(refusal).toContainText(REFUSED_AGAIN);
      await expect(refusal).toHaveAttribute('data-test-mounted', 'before-retry');
      await expect(retry).toBeFocused();
    } else {
      await expect(refusal).toHaveCount(0);
    }
    // Settled: exactly one more thing given to the reader, the state this Retry ended in.
    await expect.poll(announced, { message: `Retry ${index + 1} settled` }).toEqual(step.settled);
  }
});

test('a module Retry that fails again leaves focus where the reader moved it while the load was held', async ({
  page,
}) => {
  await page.addInitScript((key) => Reflect.set(globalThis, key, true), FOCUSED_REPORT_E2E_ENABLED_KEY);
  await openHydratedReport(page);
  await page.evaluate((key) => Reflect.set(globalThis, key, 'breakdown'), REPORT_LAZY_MODULE_E2E_FAILURE_KEY);
  const analysis = reportViewsFor(page).getByRole('link', { exact: true, name: 'Analysis' });
  await analysis.click();
  const moduleFailure = page.getByRole('region', { name: 'Report view' });
  await expect(moduleFailure.getByRole('status')).toHaveText('Report view is unavailable.');

  // The module Retry is held, the reader moves focus away, then the module fails again.
  await page.evaluate(
    ({ failureKey, holdKey, releaseKey }) => {
      Reflect.set(
        globalThis,
        holdKey,
        new Promise<void>((resolve) => {
          Reflect.set(globalThis, releaseKey, resolve);
        }),
      );
      Reflect.set(globalThis, failureKey, 'breakdown');
    },
    {
      failureKey: REPORT_LAZY_MODULE_E2E_FAILURE_KEY,
      holdKey: REPORT_LAZY_MODULE_E2E_HOLD_KEY,
      releaseKey: RELEASE_KEY,
    },
  );
  // Its one button, named "Retry" or "Retrying…".
  const moduleRetry = moduleFailure.getByRole('button');
  await moduleRetry.focus();
  await page.keyboard.press('Enter');
  await expect(moduleRetry).toHaveAttribute('aria-disabled', 'true');
  await analysis.focus();
  await page.evaluate((key) => {
    const release = Reflect.get(globalThis, key);
    if (typeof release !== 'function') {
      throw new Error('The module hold was not armed.');
    }
    Reflect.apply(release, undefined, []);
  }, RELEASE_KEY);
  await expect(moduleFailure.getByRole('status')).toHaveText('Report view is unavailable. Retry failed. Try again.');
  await expect(moduleRetry).toHaveAttribute('aria-disabled', 'false');
  await expect(analysis).toBeFocused();
});
