import { expect, type Locator, type Page } from '@playwright/test';
import { showsTitles } from './campaign-list';
import type { Machine } from './machine';
import { quietMachineTest as test } from './machine-test';
import { answersReader } from './quiet-page';
import { staticSessions } from './report-fixture';

/** The names that a person gives, which the engine writes and each page reads again. */

/** Longer than an engine that has just started needs before it takes a command, and makes its next report. */
const SOON_ENOUGH = { timeout: 45_000 };
const CAMPAIGN = '/campaigns/machine-one:codex:parser';
const RENAMED = 'The new parser';

test.setTimeout(120_000);

const start = async (machine: Machine): Promise<void> => {
  await machine.collect((now) => staticSessions(now).slice(0, 7));
  await machine.startEngine('Rust');
};

const open = async (page: Page, address: string): Promise<void> => {
  await page.goto(address);
  await answersReader(page);
};

test('a campaign has the name that a person gave it, until they take it back', async ({ machine, page }) => {
  await start(machine);
  const panel = page.getByRole('dialog');
  const name = panel.getByRole('textbox', { name: 'Campaign label' });
  // The engine makes its report first.
  await expect(async () => {
    await open(page, CAMPAIGN);
    await expect(name).toHaveValue('Rebuild the parser', { timeout: 2000 });
  }).toPass(SOON_ENOUGH);
  await name.fill(RENAMED);
  await panel.getByRole('button', { exact: true, name: 'Rename' }).press('Enter');
  await expect(panel.getByRole('button', { exact: true, name: 'Reset' })).toBeEnabled(SOON_ENOUGH);
  await open(page, '/campaigns');
  await showsTitles(page, [RENAMED, 'Plan the release', 'Read the logs']);

  await open(page, CAMPAIGN);
  await expect(name).toHaveValue(RENAMED);
  await panel.getByRole('button', { exact: true, name: 'Reset' }).press('Enter');
  await expect(name).toHaveValue('Rebuild the parser', SOON_ENOUGH);
  await open(page, '/campaigns');
  await showsTitles(page, ['Rebuild the parser', 'Plan the release', 'Read the logs']);
});

const editor = (page: Page): Locator => page.locator('[data-project-group-editor]');

const openEditor = async (page: Page): Promise<void> => {
  await open(page, '/?tab=projects');
  await page.getByText('Manage project groups', { exact: true }).press('Enter');
  await expect(editor(page)).toBeVisible();
};

test('projects stay in the group that a person made of them', async ({ machine, page }) => {
  await start(machine);
  const projects = editor(page).getByRole('checkbox');
  await expect(async () => {
    await openEditor(page);
    await expect(projects).toHaveCount(2, { timeout: 2000 });
  }).toPass(SOON_ENOUGH);
  for (const project of await projects.all()) {
    await project.press('Space');
  }
  await editor(page).getByRole('textbox', { name: 'Project group name' }).fill('Both of them');
  await editor(page).getByRole('button', { name: 'Group selected' }).press('Enter');
  await expect(editor(page).locator('[aria-live]')).toHaveText('Saved Both of them', SOON_ENOUGH);
  await expect(async () => {
    await openEditor(page);
    await expect(editor(page).getByRole('textbox', { name: 'Name for Both of them' })).toBeVisible({ timeout: 2000 });
  }).toPass(SOON_ENOUGH);
});
