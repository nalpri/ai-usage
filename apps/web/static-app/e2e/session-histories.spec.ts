import { chmod, rm } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { CLAUDE_HISTORIES, CODEX_HISTORY, goesOn, type History, writeHistory } from './history-fixture';
import { quietMachineTest as test } from './machine-test';
import { answersReader } from './quiet-page';
import { sessionsWithHistories } from './report-fixture';

/** What the panel of a Session shows of the history that its harness keeps on this machine. */

const PARSER = { campaign: 'machine-one:codex:parser', name: 'Rebuild the parser' };
const RELEASE = { campaign: 'machine-one:claude:release', name: 'Plan the release' };
const GONE = 'The local Codex history for this session is no longer available.';
/** What each took, after its prompt. */
const TASKS = [/Prompt: Keep the last token of a line once\..*\b4m/su, /Prompt: Then run the tests again\..*\b4m/su];
const LAST_READ = /Its usage was last read from local history on .+; the stored usage is kept\./u;

const drawer = (page: Page) => page.getByRole('dialog', { name: 'Session details' });
const rounds = (page: Page) => drawer(page).getByRole('region', { name: 'Session rounds' });
const round = (page: Page, number: number) => rounds(page).getByRole('article', { name: `Round ${number}` });
const analysis = (page: Page) => drawer(page).getByRole('region', { name: 'Session analysis' });
const tab = (page: Page, name: string) => drawer(page).getByRole('tab', { name });

const openSession = async (page: Page, { campaign, name }: typeof PARSER): Promise<void> => {
  await page.goto(`/campaigns?selectedCampaign=${encodeURIComponent(campaign)}`);
  await answersReader(page);
  await page
    .getByRole('region', { name: 'Agent Map' })
    .getByRole('button', { name: `Open session ${name}` })
    .click();
  await expect(drawer(page)).toContainText(name);
};
const placeOf = (home: string, { file }: History): string => path.join(home, file);

test('the rounds of a Codex Session are read one after the other, and with its history they go on', async ({
  machine,
  page,
}) => {
  await writeHistory(machine.home, CODEX_HISTORY);
  await machine.publish('revision-one', sessionsWithHistories);
  await openSession(page, PARSER);
  await expect(tab(page, 'Rounds · 2')).toHaveAttribute('aria-selected', 'true');
  await expect(round(page, 1)).toContainText('Keep the last token of a line once.');
  await expect(round(page, 1)).toContainText('3 tools');
  await rounds(page)
    .getByRole('button', { name: 'Round 1 of 2: Keep the last token of a line once.' })
    .press('ArrowDown');
  await expect(round(page, 2)).toContainText('Then run the tests again.');
  await expect(rounds(page).getByRole('button', { name: 'Round 2 of 2: Then run the tests again.' })).toBeFocused();

  await tab(page, 'Timeline').click();
  await expect(analysis(page)).toContainText('Local detail · comparable metrics match this report revision.');
  await expect(analysis(page).locator('[data-session-analysis-row="task"]')).toHaveText(TASKS);

  await writeHistory(machine.home, goesOn(CODEX_HISTORY));
  await page.reload();
  await answersReader(page);
  await expect(tab(page, 'Rounds · 3')).toBeVisible();
  await tab(page, 'Timeline').click();
  await expect(analysis(page)).toContainText('And write down why.');
  await expect(analysis(page).locator('[data-session-analysis-item="consistency-warning"]')).toContainText(
    'tokens, turns',
  );
});

test('a round of Claude Code names the agent that it launched, and leads to the rounds of that one', async ({
  machine,
  page,
}) => {
  for (const history of CLAUDE_HISTORIES) {
    await writeHistory(machine.home, history);
  }
  await machine.publish('revision-one', sessionsWithHistories);
  await openSession(page, RELEASE);
  await expect(tab(page, 'Rounds · 2')).toHaveAttribute('aria-selected', 'true');
  await expect(round(page, 1)).toContainText('Write what is new in the release.');
  const agent = round(page, 1).getByRole('listitem').filter({ hasText: 'Check the notes' });
  await expect(agent).toContainText('reviewer');
  await tab(page, 'Timeline').click();
  await expect(analysis(page)).toContainText('Local detail · comparable metrics match this report revision.');

  await tab(page, 'Rounds · 2').click();
  await agent.getByRole('button', { name: 'Open session' }).click();
  await expect(tab(page, 'Rounds · 1')).toBeVisible();
  await expect(round(page, 1)).toContainText('Is each note true?');
});

test('a history that went away is told with the day on which it was read last', async ({ machine, page }) => {
  await writeHistory(machine.home, CODEX_HISTORY);
  await machine.collect(sessionsWithHistories);
  await machine.publish('revision-one', sessionsWithHistories);
  await openSession(page, PARSER);
  await expect(round(page, 1)).toBeVisible();

  await rm(placeOf(machine.home, CODEX_HISTORY));
  await page.reload();
  await answersReader(page);
  await expect(rounds(page)).toContainText('Local session history not found');
  await expect(rounds(page)).toContainText(GONE);
  await tab(page, 'Timeline').click();
  await expect(analysis(page)).toContainText(GONE);
  await expect(analysis(page)).toContainText(LAST_READ);
});

test('a history that cannot be read is told as such, and can be read again', async ({ machine, page }) => {
  await writeHistory(machine.home, CODEX_HISTORY);
  await chmod(placeOf(machine.home, CODEX_HISTORY), 0o000);
  await machine.publish('revision-one', sessionsWithHistories);
  await openSession(page, PARSER);
  await expect(rounds(page)).toContainText('Local history unavailable');
  await expect(rounds(page)).toContainText('The local Codex history could not be read safely.');

  await chmod(placeOf(machine.home, CODEX_HISTORY), 0o600);
  await rounds(page).getByRole('button', { name: 'Retry' }).click();
  await expect(round(page, 1)).toContainText('Keep the last token of a line once.');
});
