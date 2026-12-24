import { test as base, expect, type Page } from '@playwright/test';
import { answersReader, test } from './quiet-page';

/**
 * What a reader sees while an address of the static pages is opened. The application in use sends its page whole, so its
 * reader waits for the document, and these scenarios are not among those that hold for both.
 */

const START = /\/report\/revisionBootstrap\b/;
const OVERVIEW = /\/report\/focusedOverview\b/;
const BREAKDOWN = /\/report\/focusedBreakdown\b/;
const ACTIVITY = /\/report\/activityRange\b/;
const QUOTAS = /\/quota\/history\b/;
const PROVIDER_OF_THE_RAIL = /Codex.*71/;
const OF_THE_API = /\/api\/v1\/([a-zA-Z/]+)/;
const LOADING = 'Loading ai-usage…';

const navigation = (page: Page) => page.getByRole('navigation', { name: 'Report views' });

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
  for (const [address, heading] of [
    ['/', 'Usage overview'],
    ['/observatory', 'Observatory'],
    ['/campaigns', 'Campaigns'],
  ] as const) {
    const answer = await hold(page, START);
    await page.goto(address);
    await expect(page.getByText(LOADING)).toBeVisible();
    await expect(page).toHaveTitle('ai-usage');
    await expect(page.getByRole('main')).toHaveCount(0);
    answer();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(navigation(page)).toBeVisible();
    await expect(page.getByText(LOADING)).toHaveCount(0);
    await page.unroute(START);
  }
});

base('a document whose scripts do not come says that it loads', async ({ page }) => {
  await page.route('**/_app/**/*.js', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByText(LOADING)).toBeVisible();
});

test('the page comes with the quotas and the activity that its shell shows', async ({ page }) => {
  for (const operation of [ACTIVITY, QUOTAS]) {
    const answer = await hold(page, operation);
    await page.goto('/sources');
    await expect(page.getByText(LOADING)).toBeVisible();
    answer();
    await expect(page.getByRole('heading', { level: 1, name: 'Sources' })).toBeVisible();
    await expect(page.getByRole('link', { name: PROVIDER_OF_THE_RAIL }).first()).toBeVisible();
    await page.unroute(operation);
  }
});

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

base('an Observatory that could not be read says so, and Retry reads it', async ({ page }) => {
  for (const operation of [START, BREAKDOWN]) {
    await page.route(operation, (route) => route.abort());
    await page.goto('/observatory');
    await expect(page.getByRole('main')).toContainText('Report unavailable');
    await expect(navigation(page)).toBeVisible();
    await page.unroute(operation);
    await page.getByRole('main').getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Token flow', exact: true })).toContainText('across 7 sessions.');
  }
});

base('what fails at the opening is asked again by the page', async ({ page }) => {
  for (const operation of [START, OVERVIEW, ACTIVITY, QUOTAS]) {
    await page.route(operation, (route) => route.abort(), { times: 1 });
    const failed = page.waitForEvent('requestfailed', (request) => operation.test(request.url()));
    await page.goto('/');
    await failed;
    await answersReader(page);
    await expect(page.getByRole('region', { name: 'Executive overview' })).toContainText('173,000 processed tokens');
    await expect(page.getByRole('link', { name: PROVIDER_OF_THE_RAIL }).first()).toBeVisible();
  }
});
