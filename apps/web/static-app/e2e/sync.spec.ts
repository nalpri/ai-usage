import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { ENGINES } from './machine';
import { quietMachineTest as test } from './machine-test';
import { answersReader } from './quiet-page';
import { staticSessions } from './report-fixture';
import { IS_CURRENT_APPLICATION } from './web-program';

/** Longer than two probes of an engine that left, and than the first waits of a page before it asks again. */
const SOON_ENOUGH = { timeout: 45_000 };
const ASKS_FOR_MACHINES = /\/sync[/.]fleet\b/;
const FOUR_SESSIONS = /Stored sessions\s*4\b/;
const FILE_OF_MACHINE_ONE = /^ai-usage-machine-one-\d{4}-\d\d-\d\dT[\d-]+Z\.json$/;
const SAID_OF_FOUR = /^Exported ai-usage-machine-one-.+\.json: 4 rows, /;

test.setTimeout(120_000);

const machines = (page: Page) => page.getByRole('region', { name: 'Machine fleet' });
const named = (page: Page, name: string) => machines(page).getByRole('heading', { exact: true, level: 3, name });
const rename = (page: Page) => machines(page).getByRole('button', { exact: true, name: 'Rename' });
const field = (page: Page) => machines(page).getByRole('textbox', { name: 'Machine label' });

/** With the keyboard alone, as far as the field with the name of the machine. */
const beginToRename = async (page: Page, label: string): Promise<void> => {
  await rename(page).focus();
  await page.keyboard.press('Enter');
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(label);
};

test('the machines are there when their page opens, and nothing asks for them twice', async ({ machine, page }) => {
  await machine.collect((now) => staticSessions(now).slice(0, 4));
  let asked = 0;
  page.on('request', (request) => {
    asked += Number(ASKS_FOR_MACHINES.test(request.url()));
  });
  const response = await page.goto('/sync');
  expect(response?.status()).toBe(200);
  await answersReader(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Sync' })).toBeVisible();
  await expect(named(page, 'Machine one')).toBeVisible();
  await expect(machines(page).getByText('Current machine')).toBeVisible();
  await expect(machines(page).getByRole('article')).toContainText(FOUR_SESSIONS);
  // The application in use has them in the page that its server made.
  expect(asked).toBe(IS_CURRENT_APPLICATION ? 0 : 1);
});

for (const kind of ENGINES) {
  test.describe(`beside the ${kind} engine`, () => {
    test('a machine gets another name, and keeps it', async ({ machine, page }) => {
      await machine.createStore();
      await machine.startEngine(kind);
      await page.goto('/sync');
      await expect(rename(page)).toBeVisible(SOON_ENOUGH);

      await beginToRename(page, 'Not this one');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(named(page, 'Machine one')).toBeVisible();
      await expect(rename(page)).toBeFocused();

      await beginToRename(page, '  Study desk ');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(page.getByText('Machine renamed to Study desk.')).toBeAttached(SOON_ENOUGH);
      await expect(rename(page)).toBeFocused();

      await page.reload();
      await expect(named(page, 'Study desk')).toBeVisible();
      await expect(named(page, 'Machine one')).toHaveCount(0);
    });
  });
}

test('without an engine the machines can be read, and none gets another name', async ({ machine, page }) => {
  await machine.createStore();
  await page.goto('/sync');
  await expect(named(page, 'Machine one')).toBeVisible();
  await expect(page.locator('[data-sync-engine-notice]')).not.toBeEmpty();
  await expect(rename(page)).toHaveCount(0);

  await machine.startEngine('Rust');
  await expect(rename(page)).toBeVisible(SOON_ENOUGH);
});

test('the history of this machine is saved as a file, with the keyboard and without an engine', async ({
  machine,
  page,
}) => {
  await machine.collect((now) => staticSessions(now).slice(0, 4));
  await page.goto('/sync');
  await answersReader(page);
  const button = page.getByRole('button', { exact: true, name: 'Export current machine' });
  await expect(button).toBeEnabled();
  const saved = page.waitForEvent('download');
  await button.focus();
  await page.keyboard.press('Enter');
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(FILE_OF_MACHINE_ONE);
  const { machine: from, rows, version } = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect({ from: from.label, sessions: rows.length, version }).toEqual({
    from: 'Machine one',
    sessions: 4,
    version: 3,
  });
  await expect(page.getByText(SAID_OF_FOUR)).toBeVisible();
  // No engine runs here, so neither application takes in a file.
  await expect(page.getByRole('button', { name: 'Drop a merge file here or choose a file' })).toBeDisabled();
  const reason = page.getByText('This server does not import files yet.');
  await page.reload();
  await expect(reason).toHaveCount(IS_CURRENT_APPLICATION ? 0 : 1);
});
