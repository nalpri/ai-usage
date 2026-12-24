import { expect, type Page } from '@playwright/test';
import { showsTitles } from './campaign-list';
import { quietMachineTest, test } from './machine-test';
import { answersReader } from './quiet-page';
import { NAMED_CAMPAIGNS, ROUTINE_CAMPAIGNS, staticSessions } from './report-fixture';

const NO_STORE = 'No usage store exists yet. The report appears after the usage engine has collected once.';
const NO_REPORT = 'The usage engine has not published a report yet. It appears after the first collection finishes.';
const NOTHING = 'No campaigns match this period and search. Try a wider period or clear the search.';
const NEWER = 'New data is available. Your current exploration is preserved.';
const COUNT = NAMED_CAMPAIGNS + ROUTINE_CAMPAIGNS;
/** After this long, a page that is looked at again asks which report is the newest. */
const STALE_MS = 31_000;

const main = (page: Page) => page.locator('main[data-route-shell="campaigns"]');
const campaigns = (page: Page) => page.getByRole('region', { name: 'Recent campaigns' });

/** One campaign less, so that a report can be told from another one. */
const withoutLogs = (now: Date) => staticSessions(now).filter((session) => session.source?.sourceSessionId !== 'logs');

const lookAgain = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));

for (const [name, message] of [
  ['no store', NO_STORE],
  ['a store without a report', NO_REPORT],
] as const) {
  // The browser writes to its console what could not be read: the quotas here, the page itself in the application in use.
  test(`with ${name} the page says what it waits for, and finds the report`, async ({ machine, page }) => {
    if (message === NO_REPORT) {
      await machine.createStore();
    }
    await page.goto('/campaigns');
    await answersReader(page);
    await expect(page.getByText(message)).toBeVisible();
    await expect(page.locator('[data-report-revision]')).toHaveCount(0);
    await expect(page.getByText(NOTHING)).toHaveCount(0);
    await expect(page.getByText('End of results')).toHaveCount(0);

    await machine.publish('revision-one', staticSessions);
    await page.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
    await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
    await expect(page.getByText(message)).toHaveCount(0);
  });
}

quietMachineTest('a report without a Session is told as one that has none', async ({ machine, page }) => {
  await machine.publish('revision-one', () => []);
  await page.goto('/campaigns');
  await answersReader(page);
  await expect(main(page)).toHaveAttribute('data-report-revision', 'revision-one');
  await expect(campaigns(page)).toContainText('0 of 0 campaigns · most recent first');
  await expect(main(page)).toContainText(NOTHING);
});

quietMachineTest('a newer report waits until the reader takes it', async ({ machine, page }) => {
  await machine.publish('revision-one', withoutLogs);
  await page.clock.install();
  await page.goto('/campaigns');
  await answersReader(page);
  await expect(main(page)).toHaveAttribute('data-report-revision', 'revision-one');
  await expect(campaigns(page)).toContainText('2 of 2 campaigns');
  await showsTitles(page, ['Rebuild the parser', 'Plan the release']);

  await machine.publish('revision-two', staticSessions);
  await page.clock.fastForward(STALE_MS);
  await lookAgain(page);
  await expect(main(page)).toContainText(NEWER);
  await expect(main(page)).toHaveAttribute('data-report-revision', 'revision-one');
  await showsTitles(page, ['Rebuild the parser', 'Plan the release']);
  await main(page).getByRole('button', { name: 'Apply new data' }).click();
  await expect(main(page)).toHaveAttribute('data-report-revision', 'revision-two');
  await expect(campaigns(page)).toContainText('3 of 3 campaigns');
  await showsTitles(page, ['Rebuild the parser', 'Plan the release', 'Read the logs']);
  await expect(main(page)).not.toContainText(NEWER);
});

quietMachineTest(
  'a report that expires under an open page is told, and the newest one is a step away',
  async ({ machine, page }) => {
    await page.clock.install();
    const expiresAt = new Date(Date.now() + 5000);
    await machine.publish('revision-one', staticSessions, expiresAt);
    await page.goto('/campaigns?range=all');
    await answersReader(page);
    await expect(campaigns(page)).toContainText(`40 of ${COUNT} campaigns`);
    await machine.publish('revision-two', staticSessions);
    await expect.poll(() => Date.now()).toBeGreaterThan(expiresAt.getTime());

    await page.locator('[data-campaign-scroll="list"]').hover();
    await page.mouse.wheel(0, 1_000_000);
    await expect(campaigns(page)).toContainText('More campaigns are unavailable.');
    await expect(main(page)).toHaveAttribute('data-report-revision', 'revision-one');
    // The step leads to the newest report that the page knows, and it asks for that when it is told of the end.
    await expect(main(page)).toContainText(NEWER);
    await main(page).getByRole('button', { name: 'Return to latest results' }).click();
    await expect(main(page)).toHaveAttribute('data-report-revision', 'revision-two');
    await expect(campaigns(page)).toContainText(`of ${COUNT} campaigns`);
    await expect(main(page)).not.toContainText('unavailable');
  },
);

quietMachineTest('the report of the engine is shown, and stays when the engine stops', async ({ machine, page }) => {
  await machine.collect(staticSessions);
  await machine.startEngine('Rust');
  await page.goto('/campaigns');
  await answersReader(page);
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
  // Both engines end with an error when they are stopped while somebody reads the store.
  await page.waitForLoadState('networkidle');
  await machine.stopEngine();
  await page.locator('[data-campaign-card]', { hasText: 'Plan the release' }).click();
  await expect(page.getByRole('region', { name: 'Agent Map' })).toContainText('End of campaign · 2 sessions');
  await page.reload();
  await answersReader(page);
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
});

/** The browser writes to its console each request that finds no server. */
test('without its server the page keeps what it shows, and goes on when it is back', async ({ machine, page }) => {
  await machine.publish('revision-one', staticSessions);
  await page.goto('/campaigns');
  await answersReader(page);
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
  await machine.stopWeb();
  await page.locator('.period summary').click();
  await page.getByRole('region', { name: 'Report period' }).getByRole('button', { name: '90d', exact: true }).click();
  await expect(main(page)).toContainText(
    'Showing last loaded campaigns. The requested filters or revision are unavailable.',
  );
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');

  await machine.startWeb();
  await main(page).getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(campaigns(page)).toContainText('4 of 4 campaigns · most recent first');
});
