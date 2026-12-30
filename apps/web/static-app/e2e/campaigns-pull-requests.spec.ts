import { expect, type Page } from '@playwright/test';
import { quietMachineTest } from './machine-test';
import { answersReader } from './quiet-page';
import { sessionsOnBranches } from './report-fixture';

const PARSER = 'machine-one:claude-code:parser';
const RELEASE = 'machine-two:claude-code:release';
const OLDER = { number: 7, url: 'https://github.com/example/atlas/pull/7' };
const NEWER = { number: 42, url: 'https://github.com/example/atlas/pull/42' };
const LOOKUP = /\/session\/vcs\b/u;

/** What `gh` is asked about a branch. */
const listOf = (branch: string): string =>
  `pr list --repo example/atlas --head ${branch} --state all --limit 16 --json number,url`;

const agents = (page: Page) => page.getByRole('region', { name: 'Agent Map' });
const drawer = (page: Page) => page.getByRole('dialog', { name: 'Session details' });
const sourceControl = (page: Page) => drawer(page).getByRole('region', { name: 'Session source control' });
/** It keeps this name when it offers to try again. */
const lookup = (page: Page) =>
  sourceControl(page).getByRole('button', { name: 'Find pull requests for the recorded branch on GitHub' });

const openSession = async (page: Page, campaign: string, name: string): Promise<void> => {
  await page.goto(`/campaigns?selectedCampaign=${encodeURIComponent(campaign)}`);
  await answersReader(page);
  await agents(page)
    .getByRole('button', { name: `Open session ${name}` })
    .click();
  await drawer(page).getByRole('tab', { name: 'Summary' }).click();
};

const linksTo = async (page: Page, { number, url }: typeof NEWER): Promise<void> => {
  const link = sourceControl(page).getByRole('link', { name: `Open #${number} in a new tab` });
  await expect(link).toHaveAttribute('href', url);
};

quietMachineTest('a Session at its address finds its pull requests, with the keyboard', async ({ machine, page }) => {
  await machine.publish('revision-one', sessionsOnBranches);
  await machine.ghFinds([OLDER, NEWER]);
  await openSession(page, PARSER, 'Rebuild the parser');
  await page.reload();
  await answersReader(page);

  await drawer(page).getByRole('tab', { name: 'Rounds' }).press('End');
  await expect(lookup(page)).toHaveText('Find pull requests on GitHub');
  expect(await machine.ghQuestions()).toEqual([]);
  await lookup(page).press('Enter');
  await linksTo(page, OLDER);
  await linksTo(page, NEWER);
  await expect(lookup(page)).toHaveCount(0);
  // The Session was on two branches. Only the last one is asked about, and only once.
  expect(await machine.ghQuestions()).toEqual([listOf('parser')]);
});

quietMachineTest('a lookup that finds nothing says why, and can be tried again', async ({ machine, page }) => {
  // The machine has no `gh` at first.
  await machine.publish('revision-one', sessionsOnBranches);
  await openSession(page, PARSER, 'Write the lexer');
  const answered = page.waitForResponse(LOOKUP);
  await lookup(page).click();
  // The page would say the same without an answer of the server.
  const answer = await answered;
  expect(answer.status()).toBe(200);
  expect(await answer.text()).toContain('resolver-unavailable');
  await expect(sourceControl(page)).toContainText(
    'GitHub lookup is unavailable — the gh CLI was not found or returned nothing usable.',
  );
  await expect(lookup(page)).toHaveText('Retry GitHub lookup');

  await machine.ghFinds([]);
  await lookup(page).click();
  await expect(sourceControl(page)).toContainText('No matching GitHub pull request was found.');
  await expect(lookup(page)).toHaveText('Retry GitHub lookup');

  await machine.ghFinds([NEWER]);
  await lookup(page).click();
  await linksTo(page, NEWER);
  expect(await machine.ghQuestions()).toEqual([listOf('lexer'), listOf('lexer')]);
});

quietMachineTest('a Session of another machine is not looked up on this one', async ({ machine, page }) => {
  await machine.publish('revision-one', sessionsOnBranches);
  await machine.ghFinds([NEWER]);
  await openSession(page, RELEASE, 'Plan the release');
  await lookup(page).click();
  await expect(sourceControl(page)).toContainText('GitHub lookup requires the source machine.');
  await expect(lookup(page)).toHaveText('Retry GitHub lookup');
  expect(await machine.ghQuestions()).toEqual([]);
});
