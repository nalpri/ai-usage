import { expect, type Page } from '@playwright/test';
import { ENGINES, type Machine } from './machine';
import { test } from './machine-test';

/** Longer than two probes of an engine that left, and than the first waits of a page before it asks again. */
const SOON_ENOUGH = { timeout: 45_000 };
/** The first with what the engine told before it left, the second for a page that never heard of one. */
const OUT_OF_REACH = /^Collection status: (?:Reconnecting|Unavailable)$/;
const FAILED_READING = 'Codex quota refresh failed; the last successful history remains available.';
const STATUS = /^Collection status: /;
const COMMAND = '/api/source-control/command';

test.setTimeout(120_000);

const errorsOf = (page: Page): readonly string[] => {
  const seen: string[] = [];
  page.on('pageerror', (error) => seen.push(error.message));
  return seen;
};

const weekly = (page: Page, usedPercent: number) =>
  page
    .getByRole('region', { name: 'Current quotas' })
    .getByRole('button', { name: `Codex · Weekly ${usedPercent}% used` });

/** Asks again until the page shows it: a run ends some time after its command was taken. */
const readsWeekly = async (page: Page, usedPercent: number): Promise<void> => {
  await expect(async () => {
    await page.getByRole('main').getByRole('button', { name: 'Refresh' }).click();
    await expect(weekly(page, usedPercent)).toBeVisible({ timeout: 1000 });
  }).toPass(SOON_ENOUGH);
};

const codexLimits = (page: Page) =>
  page.locator('[data-healthy-source-row], [data-source-card]').filter({ hasText: 'codex.usage-limits' });

/** The one word that the page has for the state of the source. */
const codexHealth = (page: Page) => codexLimits(page).locator('[data-source-health]');

/** With the keyboard alone. */
const press = async (page: Page, name: string, key: 'Enter' | 'Space'): Promise<void> => {
  const role = key === 'Space' ? 'checkbox' : 'button';
  const control = codexLimits(page).getByRole(role, { name });
  await expect(control).toBeEnabled();
  await control.focus();
  await page.keyboard.press(key);
};

const openSources = async (page: Page): Promise<void> => {
  await page.getByRole('link', { name: 'Sources', exact: true }).first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
  const healthy = page.locator('[data-healthy-source-summary] > summary');
  await healthy.focus();
  await page.keyboard.press('Enter');
  await expect(codexLimits(page)).toBeVisible();
};

/** One reading more than there was, and only because the page asked for it. */
const readsWhenAsked = async (machine: Machine, page: Page, usedPercent: number): Promise<void> => {
  await openSources(page);
  const starts = await machine.codexStarts();
  await machine.codexUses(usedPercent);
  const answered = page.waitForResponse((response) => response.url().endsWith(COMMAND));
  await press(page, 'Run now', 'Enter');
  expect((await answered).status()).toBe(200);
  await expect.poll(() => machine.codexStarts()).toBe(starts + 1);
  await page.goBack();
  await readsWeekly(page, usedPercent);
};

for (const kind of ENGINES) {
  test.describe(`with the ${kind} engine`, () => {
    test('a reading that is asked for comes into Quotas', async ({ machine, page }) => {
      const errors = errorsOf(page);
      await machine.startEngine(kind);
      await page.goto('/quotas');
      await readsWeekly(page, 57);

      await readsWhenAsked(machine, page, 63);
      await page.reload();
      await expect(weekly(page, 63)).toBeVisible();
      expect(errors).toEqual([]);
    });

    test('without its engine the application keeps what it read, and finds the next one', async ({ machine, page }) => {
      const errors = errorsOf(page);
      await machine.startEngine(kind);
      await page.goto('/quotas');
      await readsWeekly(page, 57);
      await expect(page.getByRole('button', { name: STATUS })).not.toHaveAccessibleName(OUT_OF_REACH);

      // Both engines end with an error when they are stopped while somebody reads the store.
      await page.waitForLoadState('networkidle');
      await machine.stopEngine();
      await expect(page.getByRole('button', { name: OUT_OF_REACH })).toBeVisible(SOON_ENOUGH);
      await page.reload();
      await expect(weekly(page, 57)).toBeVisible();

      // An engine reads by itself when it starts.
      await machine.codexUses(64);
      await machine.startEngine(kind);
      await expect(page.getByRole('button', { name: OUT_OF_REACH })).toHaveCount(0, SOON_ENOUGH);
      await readsWeekly(page, 64);
      await readsWhenAsked(machine, page, 66);
      expect(errors).toEqual([]);
    });

    test('a page that is open goes on when the web server starts again', async ({ machine, page }) => {
      const errors = errorsOf(page);
      await machine.startEngine(kind);
      await page.goto('/quotas');
      await readsWeekly(page, 57);

      await machine.stopWeb();
      await expect(page.getByRole('button', { name: OUT_OF_REACH })).toBeVisible(SOON_ENOUGH);
      await page.getByRole('main').getByRole('button', { name: 'Refresh' }).click();
      await expect(weekly(page, 57)).toBeVisible();

      await machine.startWeb();
      await expect(page.getByRole('button', { name: OUT_OF_REACH })).toHaveCount(0, SOON_ENOUGH);
      await readsWhenAsked(machine, page, 65);
      expect(errors).toEqual([]);
    });

    test('Sources tells where the tools would write their Sessions when there are none', async ({ machine, page }) => {
      const errors = errorsOf(page);
      await machine.startEngine(kind);
      await page.goto('/sources');
      await expect(page.getByRole('main')).toContainText('No local history detected yet', SOON_ENOUGH);
      await expect(page.getByRole('main')).toContainText('~/.codex/sessions/**/*.jsonl');
      expect(errors).toEqual([]);
    });

    test('a source tells that it runs, and what went wrong until it went well again', async ({ machine, page }) => {
      const errors = errorsOf(page);
      await machine.startEngine(kind);
      await page.goto('/quotas');
      await readsWeekly(page, 57);
      await openSources(page);

      await machine.codexFails();
      await press(page, 'Run now', 'Enter');
      await expect(codexLimits(page)).toContainText(FAILED_READING, SOON_ENOUGH);
      await expect(page.getByRole('button', { name: 'Collection status: Needs attention' })).toBeVisible();

      await machine.codexUses(61);
      await press(page, 'Run now', 'Enter');
      // The failure is gone from the page as soon as the next run begins.
      await expect(codexHealth(page)).toHaveText('Ready', SOON_ENOUGH);
      await expect(page.getByRole('main')).not.toContainText(FAILED_READING);

      await machine.codexHangs();
      await press(page, 'Run now', 'Enter');
      await expect(codexLimits(page)).toContainText('Running', SOON_ENOUGH);
      expect(errors).toEqual([]);
    });

    test('a source that is switched off stays off when the engine starts again', async ({ machine, page }) => {
      await machine.startEngine(kind);
      await page.goto('/quotas');
      await openSources(page);
      await press(page, 'Enabled', 'Space');
      await expect(codexLimits(page).getByRole('checkbox')).not.toBeChecked();
      const run = codexLimits(page).getByRole('button', { name: 'Run now' });
      await expect(run).toBeDisabled();
      // The box changes at once. The reason changes when the engine tells that the source is off, which it writes down first.
      await expect(run).toHaveAttribute('title', 'Enable this source before running it.');

      // The page reads again once the source is off, and both engines end with an error while somebody has the store open.
      await machine.stopWeb();
      await machine.stopEngine();
      await machine.startEngine(kind);
      await machine.startWeb();
      await page.reload();
      await expect(codexLimits(page).getByRole('checkbox')).toBeEnabled(SOON_ENOUGH);
      await expect(codexLimits(page).getByRole('checkbox')).not.toBeChecked();
    });
  });
}
