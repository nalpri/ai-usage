import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { answersReader, test } from './quiet-page';
import { DELEGATED, FINDING, REVIEW, ROUTE, WAITING } from './review-fixture';

const ATTENTION = /\/work\/attention\b/u;
const SETTINGS = /\/delegation\/settings\b/u;
/** As a report names a project: with its machine, until a person puts it into a group. */
const CELLAR = 'cellar — Machine one';
const NO_ENTRY = 'routing.executors[1]: must be an object';

const sessions = (page: Page): Locator =>
  page.getByRole('region', { name: 'Declared outcomes ranking' }).locator('[data-work-root]');
const session = (page: Page, title: string): Locator => sessions(page).filter({ hasText: title });
const detail = (page: Page): Locator => page.getByRole('complementary', { name: 'Selected root' });
const titleOf = (page: Page, title: string): Locator => detail(page).getByRole('heading', { level: 2, name: title });
const delegation = (page: Page, id: string): Locator => page.locator(`[data-work-delegation="${id}"]`);

const open = async (page: Page, address = '/work/sessions'): Promise<void> => {
  await page.goto(address);
  await answersReader(page);
};

test('a session that waits tells its question, and opens beside the list with the keyboard', async ({ page }) => {
  await open(page);
  const waiting = session(page, WAITING.title);
  await expect(waiting).toContainText(WAITING.question);
  await waiting.press('Enter');
  await expect(titleOf(page, WAITING.title)).toBeVisible();
  await expect(detail(page)).toContainText('Two currencies are in the orders.');

  const address = page.url();
  await page.keyboard.press('Escape');
  await expect(titleOf(page, WAITING.title)).toHaveCount(0);
  await expect(waiting).toBeFocused();
  await open(page, address);
  await expect(titleOf(page, WAITING.title)).toBeVisible();
});

test('the sessions are those of the project and of the days that the address names', async ({ page }) => {
  await open(page, `/work/sessions?context-project=${encodeURIComponent(CELLAR)}&context-days=180`);
  await expect(sessions(page)).toHaveCount(1);
  await expect(session(page, 'Move the store')).toBeVisible();
  // It is older than the days that an address without any means.
  await open(page, `/work/sessions?context-project=${encodeURIComponent(CELLAR)}`);
  await expect(page.getByRole('main')).toContainText(`Context: ${CELLAR} · 30 days`);
  await expect(page.getByRole('region', { name: 'Declared outcomes ranking' })).toBeVisible();
  await expect(sessions(page)).toHaveCount(0);
});

test('a session has the reviews that were made of it, and the account that may make the next one', async ({ page }) => {
  await open(page);
  await session(page, REVIEW.of).press('Enter');
  const reviews = detail(page).locator('[data-work-attempt]');
  await expect(reviews).toHaveCount(1);
  await expect(reviews).toContainText(REVIEW.answer);
  await expect(detail(page)).toContainText(NO_ENTRY);
  await detail(page).getByText('Routing qualification on this machine', { exact: true }).press('Enter');
  await expect(detail(page).locator('[data-work-qualification-harness="claude-code"]')).toContainText(
    'Declared: account work · allowed · subscription verified',
  );
  // No engine is there to say more. The page waits for one, and does not say that it failed.
  const qualify = detail(page).getByRole('button', { name: 'Qualify now with the engine' });
  await qualify.press('Enter');
  await expect(
    detail(page).getByRole('status').filter({ hasText: 'The engine is qualifying the routing…' }),
  ).toBeVisible();
  await expect(qualify).toBeDisabled();
});

test('a delegation tells what was done, what it found and how it was judged', async ({ page }) => {
  await open(page);
  const finished = delegation(page, DELEGATED.finished);
  await expect(finished).toHaveAttribute('data-work-delegation-state', 'finished');
  await expect(finished).toContainText('Objective: Look at the parser once more.');
  await expect(finished).toContainText('Executed: succeeded.');
  await expect(finished).toContainText('Accepted: rejected (recorded ');
  await finished.locator('summary').press('Enter');
  await expect(finished.getByText(FINDING)).toBeVisible();
  await expect(delegation(page, DELEGATED.refused)).toContainText(
    'Refused (no-admissible-route): No account may review this now.',
  );
});

test('the settings of delegation have the account that reviews, and tell of an entry that is none', async ({
  page,
}) => {
  await open(page, '/delegation');
  const accounts = page.getByRole('region', { name: 'Route status table' });
  await expect(accounts).toContainText(ROUTE);
  await expect(accounts).toContainText('professional');
  await expect(page.getByRole('region', { name: 'Routes and accounts' }).getByRole('alert')).toContainText(NO_ENTRY);
});

base('what cannot be read is told in its place, and Retry reads it', async ({ page }) => {
  const main = page.getByRole('main');
  for (const [address, operation, words, read] of [
    ['/work/sessions', ATTENTION, 'This does not establish that there is nothing to do.', WAITING.question],
    ['/delegation', SETTINGS, 'Delegation settings could not be read:', ROUTE],
  ] as const) {
    await page.route(operation, (route) => route.abort());
    await open(page, address);
    await expect(main).toContainText(words);
    await page.unroute(operation);
    await main.getByRole('button', { exact: true, name: 'Retry' }).press('Enter');
    await expect(main).toContainText(read);
    await expect(main).not.toContainText(words);
  }
});
