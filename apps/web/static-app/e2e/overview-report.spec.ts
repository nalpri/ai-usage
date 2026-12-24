import { expect, type Page } from '@playwright/test';
import { quietMachineTest, test } from './machine-test';
import { answersReader } from './quiet-page';
import { staticSessions } from './report-fixture';

const NO_STORE = 'No usage store exists yet. The report appears after the usage engine has collected once.';
const NO_REPORT = 'The usage engine has not published a report yet. It appears after the first collection finishes.';
/** After this long, a page that is looked at again asks which report is the newest. */
const STALE_MS = 31_000;

const main = (page: Page) => page.getByRole('main');
const flow = (page: Page) => page.getByRole('region', { name: 'Token flow', exact: true });

/** Two Sessions less, so that a report can be told from another one. */
const withoutRelease = (now: Date) =>
  staticSessions(now).filter((session) => session.source?.machineId !== 'machine-two');

const lookAgain = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));

for (const [address, figures] of [
  ['/', '173,000 processed tokens'],
  ['/?tab=sessions', 'Represents 7 of 7 filtered sessions'],
  ['/observatory', '173k observed tokens across 7 sessions.'],
] as const) {
  for (const [name, message] of [
    ['no store', NO_STORE],
    ['a store without a report', NO_REPORT],
  ] as const) {
    // The browser writes to its console what could not be read.
    test(`with ${name}, ${address} says what it waits for, and finds the report`, async ({ machine, page }) => {
      if (message === NO_REPORT) {
        await machine.createStore();
      }
      await page.goto(address);
      await expect(main(page).getByText(message)).toBeVisible();
      await machine.publish('revision-one', staticSessions);
      await main(page).getByRole('button', { name: 'Retry', exact: true }).press('Enter');
      await expect(main(page)).toContainText(figures);
      await expect(main(page).getByText(message)).toHaveCount(0);
    });
  }
}

quietMachineTest('a report without a Session is told as one that has none', async ({ machine, page }) => {
  await machine.publish('revision-one', () => []);
  await page.goto('/');
  await answersReader(page);
  await expect(main(page)).toContainText('0 / 0 sessions');
  await page.goto('/observatory');
  await expect(flow(page)).toContainText('0 observed tokens');
});

quietMachineTest('the Overview takes a newer report', async ({ machine, page }) => {
  await machine.publish('revision-one', withoutRelease);
  await page.clock.install();
  await page.goto('/');
  await answersReader(page);
  await expect(main(page)).toContainText('83,000 processed tokens');
  await machine.publish('revision-two', staticSessions);
  await page.clock.fastForward(STALE_MS);
  await lookAgain(page);
  await expect(main(page)).toContainText('173,000 processed tokens');
});

quietMachineTest('the Observatory takes a newer report', async ({ machine, page }) => {
  await machine.publish('revision-one', withoutRelease);
  await page.clock.install();
  await page.goto('/observatory');
  await expect(flow(page)).toContainText('83,000 observed tokens across 5 sessions.');
  await machine.publish('revision-two', staticSessions);
  await page.clock.fastForward(STALE_MS);
  await lookAgain(page);
  await expect(flow(page)).toContainText('173k observed tokens across 7 sessions.');
});

quietMachineTest('a report that expires under an open page gives way to the newest one', async ({ machine, page }) => {
  await page.clock.install();
  const expiresAt = new Date(Date.now() + 5000);
  await machine.publish('revision-one', withoutRelease, expiresAt);
  await page.goto('/');
  await answersReader(page);
  await expect(main(page)).toContainText('83,000 processed tokens');
  await machine.publish('revision-two', staticSessions);
  await expect.poll(() => Date.now()).toBeGreaterThan(expiresAt.getTime());
  await page.getByRole('button', { name: 'All time' }).click();
  await expect(main(page)).toContainText('5,000 / 5,000 sessions');
  await expect(main(page)).toContainText('10,324,000 processed tokens');
});

quietMachineTest('the report of the engine is shown, and stays when the engine stops', async ({ machine, page }) => {
  await machine.collect(staticSessions);
  await machine.startEngine('Rust');
  await page.goto('/');
  await answersReader(page);
  await expect(main(page)).toContainText('173,000 processed tokens');
  // Both engines end with an error when they are stopped while somebody reads the store.
  await page.waitForLoadState('networkidle');
  await machine.stopEngine();
  await page.goto('/observatory');
  await expect(flow(page)).toContainText('173k observed tokens across 7 sessions.');
});

/** The browser writes to its console each request that finds no server. */
test('without its server the Overview keeps what it shows, and goes on when it is back', async ({ machine, page }) => {
  await machine.publish('revision-one', staticSessions);
  await page.goto('/');
  await answersReader(page);
  await expect(main(page)).toContainText('173,000 processed tokens');
  await machine.stopWeb();
  await page.getByRole('button', { name: 'All time' }).click();
  await expect(main(page).getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await machine.startWeb();
  await main(page).getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(main(page)).toContainText('10,324,000 processed tokens');
});
