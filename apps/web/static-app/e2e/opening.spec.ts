import { test as base, expect, type Page, type Route } from '@playwright/test';
import { quietMachineTest } from './machine-test';
import { answersReader, test } from './quiet-page';
import { staticSessions } from './report-fixture';
import { ROUTE, WAITING } from './review-fixture';

/**
 * What a reader sees while an address of the static pages is opened. The application in use sends its page whole, so its
 * reader waits for the document, and these scenarios are not among those that hold for both.
 */

const START = /\/report\/revisionBootstrap\b/;
const OVERVIEW = /\/report\/focusedOverview\b/;
const BREAKDOWN = /\/report\/focusedBreakdown\b/;
const ACTIVITY = /\/report\/activityRange\b/;
const QUOTAS = /\/quota\/history\b/;
const NAMES = /\/campaign\/labelOverrides\b/;
const LIST = /\/session\/page\b/;
const MACHINES = /\/sync\/fleet\b/;
const ATTENTION = /\/work\/attention\b/;
const SETTINGS = /\/delegation\/settings\b/;
const PROVIDER_OF_THE_RAIL = /Codex.*71/;
const OF_THE_API = /\/api\/v1\/([a-zA-Z/]+)/;
const LOADING = 'Loading ai-usage…';
const NOT_LOADED = 'ai-usage could not be loaded. Load the page again.';
const NO_ANSWER = 'The web server did not answer within 40 seconds.';

const navigation = (page: Page) => page.getByRole('navigation', { name: 'Report views' });

/** The activity that the shell draws behind its pages, with the report that it is of. */
const showsActivity = (page: Page) =>
  expect(page.locator('[data-ridgeline-scene]')).toHaveAttribute('data-activity-revision', 'revision-one');

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/** The browser goes through its history, and nobody waits for the page that it comes to. */
const go = (page: Page, steps: number): Promise<void> => page.evaluate((by) => history.go(by), steps);

/** Marks the document, so that a test can tell whether the browser has loaded it again. */
const mark = (page: Page): Promise<void> => page.evaluate(() => document.documentElement.setAttribute('data-same', ''));
const isTheSame = (page: Page) => expect(page.locator('html[data-same]')).toBeAttached();

/** Holds every request of an operation until the test lets them go. */
const hold = async (page: Page, operation: RegExp): Promise<() => void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(operation, async (route) => {
    await promise;
    await route.continue();
  });
  return resolve;
};

test('a document says that it loads until its page has the first answers', async ({ page }) => {
  for (const [address, name, operation] of [
    ['/', 'Usage overview', START],
    ['/observatory', 'Observatory', START],
    ['/campaigns', 'Campaigns', START],
    ['/sync', 'Sync', MACHINES],
    ['/work/sessions', 'Session intake', ATTENTION],
    ['/delegation', 'Delegation', SETTINGS],
  ] as const) {
    const answer = await hold(page, operation);
    await page.goto(address);
    await expect(page.getByText(LOADING)).toBeVisible();
    await expect(page).toHaveTitle('ai-usage');
    await expect(page.getByRole('main')).toHaveCount(0);
    answer();
    await expect(heading(page, name)).toBeVisible();
    await expect(navigation(page)).toBeVisible();
    await expect(page.getByText(LOADING)).toHaveCount(0);
    await page.unroute(operation);
  }
});

test('the words wait for a page that comes soon, also for a reader who wants less motion', async ({ page }) => {
  await hold(page, START);
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/');
    const words = page.getByText(LOADING);
    await expect(words).toBeVisible();
    const seen = await words.evaluate((element) => {
      element.style.animation = 'none';
      element.getAnimations();
      element.style.removeProperty('animation');
      const [wait] = element.getAnimations();
      wait?.pause();
      return [0, 390, 410].map((time) => {
        if (wait) {
          wait.currentTime = time;
        }
        return getComputedStyle(element).visibility;
      });
    });
    expect(seen).toEqual(['hidden', 'hidden', 'visible']);
  }
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('a document says what it needs, and not that it loads', async ({ page }) => {
    await page.goto('/');
    const needs = page.locator('noscript p');
    await expect(needs).toBeVisible();
    await expect(needs).toContainText('ai-usage needs JavaScript to show its pages.');
    await expect(page.getByText(LOADING)).toBeHidden();
  });
});

base('a document says when a script that it needs does not come', async ({ page }) => {
  for (const script of ['entry/start', 'entry/app', 'nodes/0', 'nodes/1']) {
    const pattern = `**/_app/immutable/${script}.*.js`;
    await page.route(pattern, (route) => route.abort());
    await page.goto('/');
    await expect(page.getByText(NOT_LOADED)).toBeVisible();
    await expect(page.getByText(LOADING)).toHaveCount(0);
    await page.unroute(pattern);
  }
  await page.reload();
  await expect(heading(page, 'Usage overview')).toBeVisible();
  await expect(page.getByText(NOT_LOADED)).toHaveCount(0);
});

test('Back and Forward are heard while a page opens, and give back the place in the page', async ({ page }) => {
  await page.goto('/');
  await answersReader(page);
  await expect(page.getByRole('region', { name: 'Executive overview' })).toBeVisible();
  await page.evaluate(() => scrollTo(0, 1600));
  const place = () => expect.poll(() => page.evaluate(() => scrollY)).toBe(1600);
  await place();
  for (const name of ['Sessions', 'Observatory']) {
    // A click of the test would first bring the link into view, and the page to its top.
    await navigation(page)
      .getByRole('link', { name, exact: true })
      .evaluate((link: HTMLElement) => link.click());
    await expect(heading(page, name)).toBeVisible();
  }
  const entries = await page.evaluate(() => history.length);

  const answer = await hold(page, START);
  await page.reload();
  await expect(page.getByText(LOADING)).toBeVisible();
  for (const [steps, address] of [
    [-1, '/?tab=sessions'],
    [1, '/observatory'],
    [-1, '/?tab=sessions'],
    [-1, '/'],
  ] as const) {
    await go(page, steps);
    await expect(page).toHaveURL(address);
    await expect(page.getByText(LOADING)).toBeVisible();
  }
  answer();
  await expect(heading(page, 'Usage overview')).toBeVisible();
  await expect(page).toHaveURL('/');
  await place();

  // The router hears them now, and nothing is loaded again.
  await mark(page);
  await go(page, 1);
  await expect(heading(page, 'Sessions')).toBeVisible();
  await go(page, 1);
  await expect(heading(page, 'Observatory')).toBeVisible();
  await go(page, -2);
  await expect(heading(page, 'Usage overview')).toBeVisible();
  await isTheSame(page);
  expect(await page.evaluate(() => history.length)).toBe(entries);
});

test('a fragment that is written while a page opens stays, and one written later loads nothing', async ({ page }) => {
  const answer = await hold(page, START);
  await page.goto('/?range=90d#one');
  await expect(page.getByText(LOADING)).toBeVisible();
  await page.evaluate(() => {
    location.hash = 'two';
  });
  answer();
  await expect(heading(page, 'Usage overview')).toBeVisible();
  await expect(page).toHaveURL('/?range=90d#two');
  await answersReader(page);
  await mark(page);
  await page.evaluate(() => {
    location.hash = 'three';
  });
  await go(page, -1);
  await expect(page).toHaveURL('/?range=90d#two');
  await isTheSame(page);
});

base('Back from a page that opened with a failure loads nothing again', async ({ page }) => {
  await page.goto('/sources');
  await answersReader(page);
  await navigation(page).getByRole('link', { name: 'Observatory', exact: true }).click();
  await expect(heading(page, 'Observatory')).toBeVisible();
  await page.route(BREAKDOWN, (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('main')).toContainText('Report unavailable');
  await mark(page);
  await go(page, -1);
  await expect(heading(page, 'Sources')).toBeVisible();
  await isTheSame(page);
});

test('the page comes with the quotas and the activity that its shell shows', async ({ page }) => {
  for (const operation of [ACTIVITY, QUOTAS]) {
    const answer = await hold(page, operation);
    await page.goto('/sources');
    await expect(page.getByText(LOADING)).toBeVisible();
    answer();
    await expect(heading(page, 'Sources')).toBeVisible();
    await expect(page.getByRole('link', { name: PROVIDER_OF_THE_RAIL }).first()).toBeVisible();
    await showsActivity(page);
    await page.unroute(operation);
  }
});

for (const [address, name] of [
  ['/', 'Usage overview'],
  ['/campaigns', 'Campaigns'],
  ['/observatory', 'Observatory'],
  ['/sources', 'Sources'],
  ['/sync', 'Sync'],
] as const) {
  test(`${address} does not wait for long for what it is whole without`, async ({ page }) => {
    const answers = await Promise.all([ACTIVITY, NAMES, QUOTAS].map((operation) => hold(page, operation)));
    await page.goto(address);
    await expect(page.getByText(LOADING)).toBeVisible();
    await expect(heading(page, name)).toBeVisible();
    await expect(navigation(page)).toBeVisible();
    await expect(page.getByText(LOADING)).toHaveCount(0);
    for (const answer of answers) {
      answer();
    }
    await expect(page.getByRole('link', { name: PROVIDER_OF_THE_RAIL }).first()).toBeVisible();
    await showsActivity(page);
  });
}

for (const [address, unanswered, operation, figures] of [
  ['/', 'the report', START, '173,000 processed tokens'],
  ['/', 'the Overview', OVERVIEW, '173,000 processed tokens'],
  ['/?tab=sessions', 'the list', LIST, 'Represents 7 of 7 filtered sessions'],
  ['/campaigns', 'the report', START, '3 of 3 campaigns'],
  ['/campaigns', 'the list', LIST, '3 of 3 campaigns'],
  ['/observatory', 'the report', START, '173k observed tokens across 7 sessions.'],
  ['/observatory', 'the breakdown', BREAKDOWN, '173k observed tokens across 7 sessions.'],
  ['/sync', 'the list of machines', MACHINES, 'Current machine'],
  ['/work/sessions', 'what waits', ATTENTION, WAITING.question],
  ['/delegation', 'the settings', SETTINGS, ROUTE],
] as const) {
  test(`${address} says that ${unanswered} does not come, and Retry reads it`, async ({ page }) => {
    const answer = await hold(page, operation);
    // Only the test moves the clock, so no answer that is slow to come takes a part of the 40 seconds.
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000);
    const asked = page.waitForRequest(operation);
    await page.goto(address);
    await asked;
    await page.clock.fastForward(39_000);
    await expect(page.getByText(LOADING)).toBeVisible();
    await page.clock.fastForward(1000);
    await expect(page.getByRole('main')).toContainText(NO_ANSWER);
    await expect(navigation(page)).toBeVisible();
    await expect(page.getByText(LOADING)).toHaveCount(0);
    await page.clock.resume();
    answer();
    await page.getByRole('main').getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('main')).toContainText(figures);
  });
}

test('an opening asks once for each part of its page', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    const operation = OF_THE_API.exec(request.url())?.[1];
    if (operation !== undefined) {
      asked.push(operation);
    }
  });
  const shell = ['quota/history', 'report/activityRange', 'report/revisionBootstrap'];
  for (const [address, operations] of [
    ['/?range=90d', ['campaign/labelOverrides', 'report/focusedOverview']],
    ['/observatory?range=90d', ['report/focusedBreakdown']],
  ] as const) {
    asked.length = 0;
    await page.goto(address);
    await expect(page.getByRole('main')).toContainText('168');
    await page.waitForLoadState('networkidle');
    expect(asked.toSorted()).toEqual([...operations, ...shell].toSorted());
  }
});

for (const [address, operation, figures] of [
  ['/observatory', START, 'across 7 sessions.'],
  ['/observatory', BREAKDOWN, 'across 7 sessions.'],
  ['/sync', MACHINES, 'Current machine'],
] as const) {
  base(`${address} tells what ${operation.source} fails with, and Retry reads it`, async ({ page }) => {
    const main = page.getByRole('main');
    const missing = { code: 'NotFound', data: null, message: 'The RPC operation does not exist.' };
    for (const [answer, words] of [
      [(route: Route) => route.abort(), 'The server cannot be reached.'],
      [(route: Route) => route.fulfill({ json: { error: missing }, status: 404 }), missing.message],
    ] as const) {
      await page.route(operation, answer);
      await page.goto(address);
      await expect(main).toContainText('Report unavailable');
      await expect(main).toContainText(words);
      await expect(main).not.toContainText('failed in the browser');
      await expect(navigation(page)).toBeVisible();
      await page.unroute(operation);
      await main.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(main).toContainText(figures);
    }
  });
}

quietMachineTest('an Observatory whose report expires while it opens shows the next one', async ({ machine, page }) => {
  const expiresAt = new Date(Date.now() + 3000);
  await machine.publish('revision-one', (now) => staticSessions(now).slice(0, 1), expiresAt);
  const answer = await hold(page, BREAKDOWN);
  const asked = page.waitForRequest(BREAKDOWN);
  await page.goto('/observatory');
  await asked;
  await machine.publish('revision-two', (now) => staticSessions(now).slice(0, 4));
  await expect.poll(() => Date.now()).toBeGreaterThan(expiresAt.getTime());
  answer();
  await expect(page.getByRole('main')).toContainText('across 4 sessions.');
});

base('what fails at the opening is asked again by the page', async ({ page }) => {
  for (const operation of [START, OVERVIEW, ACTIVITY, QUOTAS]) {
    await page.route(operation, (route) => route.abort(), { times: 1 });
    const failed = page.waitForEvent('requestfailed', (request) => operation.test(request.url()));
    const answered = page.waitForResponse((response) => operation.test(response.url()) && response.ok());
    await page.goto('/');
    await failed;
    await answered;
    await answersReader(page);
    await expect(page.getByRole('region', { name: 'Executive overview' })).toContainText('173,000 processed tokens');
    await expect(page.getByRole('link', { name: PROVIDER_OF_THE_RAIL }).first()).toBeVisible();
    await showsActivity(page);
  }
});
