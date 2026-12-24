import { test as base, expect, type Page } from '@playwright/test';
import { FAR, readFar, showsTitles } from './campaign-list';
import { answersReader, test } from './quiet-page';

/**
 * What the static pages say of campaigns that have no answer yet, or that could not be read. The application in use
 * tells both as a report without a campaign when it is entered from another page, and keeps that. So these scenarios are
 * not among those that hold for both, whose files begin with `campaigns`, `observatory` or `overview`.
 */

const START = /\/report\/revisionBootstrap\b/;
const LIST = /\/session\/page\b/;
const MEMBERS = /\/session\/campaignChildren\b/;
const LOOKUP = /\/session\/lookup\b/;
const NAMES = /\/campaign\/labelOverrides\b/;
const NOTHING = 'No campaigns match';
const RELEASE = 'machine-two:claude-code:release';
const A_SESSION = /[?&]selectedSession=/;
const DETAILS = 'The selected session could not be loaded.';

const main = (page: Page) => page.locator('main[data-route-shell="campaigns"]');
const campaigns = (page: Page) => page.getByRole('region', { name: 'Recent campaigns' });

/** Holds every request of an operation until the test lets them go. */
const hold = async (page: Page, operation: RegExp): Promise<() => void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(operation, async (route) => {
    await promise;
    await route.continue();
  });
  return resolve;
};

/** Cuts the first requests of an operation. The next ones are answered. */
const cutFirst = (page: Page, operation: RegExp, times: number): Promise<unknown> =>
  page.route(operation, (route) => route.abort(), { times });

const enter = async (page: Page): Promise<void> => {
  await page.goto('/skills');
  await answersReader(page);
};

const chooseCampaigns = (page: Page): Promise<void> =>
  page.getByRole('link', { name: 'Campaigns', exact: true }).first().click();

const saysNothingOfThem = async (page: Page): Promise<void> => {
  await expect(main(page)).not.toContainText(NOTHING);
  await expect(main(page)).not.toContainText('End of results');
  await expect(main(page)).not.toContainText('0 of 0 campaigns');
};

test.describe('campaigns without an answer', () => {
  test('campaigns that are on their way are not told as none', async ({ page }) => {
    await enter(page);
    const answer = await hold(page, START);
    await chooseCampaigns(page);
    await expect(main(page)).toContainText('Loading campaigns…');
    await expect(main(page)).toContainText('Loading campaign hierarchy…');
    await saysNothingOfThem(page);
    await page.getByRole('button', { name: 'Project timeline' }).click();
    await expect(main(page)).toContainText('Campaign discovery uses recorded activity');
    await saysNothingOfThem(page);
    await page.getByRole('button', { name: 'Agent Map' }).click();
    answer();
    await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
  });

  test('a saved name that comes before its campaign is shown', async ({ page }) => {
    await enter(page);
    const answer = await hold(page, LIST);
    const tellNames = await hold(page, NAMES);
    await chooseCampaigns(page);
    await expect(main(page)).toContainText('Loading campaigns…');
    const told = page.waitForResponse(NAMES);
    tellNames();
    await (await told).finished();
    answer();
    await showsTitles(page, ['Rebuild the parser', 'The spring release', 'Read the logs']);
  });
});

/** The browser writes to its console each request that is cut. */
base.describe('campaigns that could not be read', () => {
  base('a report that could not be read is told, for the Session of the address too', async ({ page }) => {
    await page.goto('/campaigns');
    await answersReader(page);
    await page.getByRole('button', { name: 'Open session Write the grammar' }).click();
    await expect(page).toHaveURL(A_SESSION);
    const address = page.url();

    await page.route(START, (route) => route.abort());
    await page.goto(address);
    await answersReader(page);
    await expect(main(page)).toContainText('More campaigns are unavailable.');
    await expect(main(page)).toContainText('The campaign hierarchy could not be read.');
    await expect(main(page)).toContainText(DETAILS);
    await expect(main(page)).not.toContainText('Loading');
    await saysNothingOfThem(page);

    await page.unroute(START);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
    await expect(page.getByRole('dialog')).toContainText('Write the grammar');
    await expect(main(page)).not.toContainText(DETAILS);
  });

  base('campaigns that could not be read keep their Retry while they are asked for again', async ({ page }) => {
    await page.route(LIST, (route) => route.abort());
    await page.goto('/campaigns');
    await answersReader(page);
    const retry = page.getByRole('button', { name: 'Retry campaigns' });
    await expect(retry).toBeEnabled();
    await page.unroute(LIST);
    const answer = await hold(page, LIST);
    await retry.click();
    await expect(retry).toHaveAttribute('aria-busy', 'true');
    await expect(main(page)).toContainText('More campaigns are unavailable.');
    await expect(main(page)).not.toContainText('Loading');
    await saysNothingOfThem(page);
    answer();
    await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
    await expect(retry).toHaveCount(0);
  });

  base(
    'an opening keeps what came and asks again for what failed, so that a long list comes back',
    async ({ page }) => {
      // A Session of no campaign: the page has to look it up.
      await page.goto(`/campaigns?range=all&selectedCampaign=${encodeURIComponent(RELEASE)}&selectedSession=nobody`);
      await answersReader(page);
      const list = page.locator('[data-campaign-scroll="list"]');
      await readFar(page, list);
      for (const [operation, times, startsExpected] of [
        [START, 1, 2],
        [LIST, 1, 1],
        [MEMBERS, 1, 1],
        [LOOKUP, 1, 1],
        // The page itself asks for the third time then.
        [LOOKUP, 2, 1],
      ] as const) {
        const starts: string[] = [];
        const note = (request: { url: () => string }): void => {
          if (START.test(request.url())) {
            starts.push(request.url());
          }
        };
        await cutFirst(page, operation, times);
        page.on('request', note);
        const failed = page.waitForEvent('requestfailed', (request) => operation.test(request.url()));
        await page.reload();
        await failed;
        await answersReader(page);
        await expect(list).toHaveAttribute('data-loaded-rows', String(FAR));
        await expect(page.getByRole('region', { name: 'Agent Map' })).toContainText('End of campaign · 2 sessions');
        await expect(main(page)).toContainText(
          'This session is not part of the selected campaign in this report revision.',
        );
        await expect(main(page)).not.toContainText('unavailable');
        expect(starts).toHaveLength(startsExpected);
        page.off('request', note);
      }
    },
  );

  base('a fault of the server at the opening is told, also when the next answer heals it', async ({ page }) => {
    const told: string[] = [];
    page.on('pageerror', (error) => told.push(error.message));
    const fault = { code: 'INTERNAL_SERVER_ERROR', data: null, message: 'The members could not be read.' };
    await page.route(MEMBERS, (route) => route.fulfill({ json: { error: fault }, status: 500 }), { times: 1 });
    await page.goto('/campaigns');
    await answersReader(page);
    await expect(page.getByRole('region', { name: 'Agent Map' })).toContainText('End of campaign · 4 sessions');
    await expect(main(page)).not.toContainText('unavailable');
    expect(told).toEqual([fault.message]);
  });
});
