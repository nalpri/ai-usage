import { expect, type Locator, type Page } from '@playwright/test';
import { cards, showsTitles, titlesFromStartToEnd } from './campaign-list';
import { answersReader, test } from './quiet-page';
import { NAMED_CAMPAIGNS, ROUTINE_CAMPAIGNS, STEPS } from './report-fixture';
import { IS_CURRENT_APPLICATION } from './web-program';

const PARSER = 'machine-one:codex:parser';
const RELEASE = 'machine-two:claude-code:release';
const MIGRATION = 'machine-one:codex:migration';
const LOGS = 'machine-one:opencode:logs';
const FILTER = 'Filter sessions by title, project, model, provider, or harness';
const OF_RELEASE = /[?&]selectedCampaign=machine-two(?::|%3A)claude-code(?::|%3A)release\b/;
const REPORT_START = /\/report\/revisionBootstrap\b/;
const OF_A_CAMPAIGN = /[?&]selectedCampaign=/;
const OF_A_SESSION = /[?&]selectedSession=/;

const campaigns = (page: Page) => page.getByRole('region', { name: 'Recent campaigns' });
const card = (page: Page, key: string) => page.locator(`[data-campaign-card][data-campaign-key="${key}"]`);
const agents = (page: Page) => page.getByRole('region', { name: 'Agent Map' });
const drawer = (page: Page) => page.getByRole('dialog');

const open = async (page: Page, address = '/campaigns'): Promise<void> => {
  const response = await page.goto(address);
  await answersReader(page);
  expect(response?.status()).toBe(200);
  await expect(page.locator('main[data-route-shell="campaigns"]')).toHaveAttribute(
    'data-report-revision',
    'revision-one',
  );
};

const choosePeriod = async (page: Page, name: string): Promise<void> => {
  await page.locator('.period summary').click();
  await page.getByRole('region', { name: 'Report period' }).getByRole('button', { name, exact: true }).click();
};

/** With the wheel, as a reader does it: a list asks for a little more after each gesture, and never by itself. */
const wheelUntilLoaded = async (page: Page, list: Locator, count: number): Promise<void> => {
  await list.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 1_000_000);
    await expect
      .poll(async () => Number(await list.getAttribute('data-loaded-rows')), { timeout: 100 })
      .toBeGreaterThanOrEqual(count);
  }).toPass({ intervals: [0], timeout: 150_000 });
};

test('Campaigns opens at its address with the newest first, and the map of the first', async ({ page }) => {
  await open(page);
  await expect(page).toHaveTitle('Campaigns · ai-usage');
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
  await expect(campaigns(page)).toContainText('End of results · 3 campaigns');
  await showsTitles(page, ['Rebuild the parser', 'The spring release', 'Read the logs']);
  await expect(card(page, PARSER)).toHaveAttribute('aria-pressed', 'true');
  await expect(card(page, PARSER)).toContainText('atlas · Codex');
  await expect(card(page, LOGS)).toContainText('≥');

  await expect(agents(page).getByRole('heading', { name: 'Rebuild the parser' })).toBeVisible();
  await expect(agents(page)).toContainText('4 / 4');
  await expect(agents(page)).toContainText('Peak overlap 3 sessions');
  await expect(agents(page)).toContainText('End of campaign · 4 sessions');
  const members = agents(page).locator('[data-campaign-node]');
  await expect(members).toHaveCount(4);
  await expect(members.locator('button', { hasText: 'Open session' })).toContainText([
    'Rebuild the parser',
    'Write the lexer',
    'Write the grammar',
    'Judge the change',
  ]);
  expect(await members.evaluateAll((all) => all.map((one) => one.getAttribute('data-depth')))).toEqual([
    '0',
    '1',
    '2',
    '1',
  ]);
});

test('the period chooses the campaigns, and stays in the address', async ({ page }) => {
  await open(page);
  await choosePeriod(page, '90d');
  await expect(page).toHaveURL('/campaigns?range=90d');
  await expect(campaigns(page)).toContainText('End of results · 4 campaigns');
  await showsTitles(page, ['Rebuild the parser', 'The spring release', 'Read the logs', 'Move the store']);

  await page.reload();
  await answersReader(page);
  await expect(campaigns(page)).toContainText('4 of 4 campaigns · most recent first');
  await page.goBack();
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
  await page.goForward();
  await expect(campaigns(page)).toContainText('4 of 4 campaigns · most recent first');
});

/** So many days before a day, both written as 2026-12-24. */
const dayBefore = (day: string, days: number): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
};

test("a period of one's own is written, then moved with the brush, by the keyboard", async ({ page }) => {
  await open(page);
  await choosePeriod(page, 'Choose a custom report period');
  const from = page.getByLabel('From', { exact: true });
  await expect(from).toBeFocused();
  // The page writes the first day of the last thirty there. Every day of the test follows from it.
  const written = await from.inputValue();
  await from.fill(dayBefore(written, 17));
  await page.keyboard.press('Tab');
  await expect(campaigns(page)).toContainText('4 of 4 campaigns · most recent first');

  const start = page.getByRole('slider').first();
  await start.focus();
  for (let day = 0; day < 5; day += 1) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(from).toHaveValue(dayBefore(written, 12));
  await expect(page).toHaveURL(new RegExp(`[?&]range=${dayBefore(written, 12)}\\.\\.`));
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
  await expect(start).toBeFocused();
});

test('a search finds the campaigns of the Sessions, and names these', async ({ page }) => {
  await open(page);
  await page.keyboard.press('/');
  const filter = page.getByRole('combobox', { name: FILTER });
  await expect(filter).toBeFocused();
  await filter.fill('check the notes');
  await filter.press('Enter');
  await expect(page).toHaveURL('/campaigns?q=check+the+notes');
  await expect(campaigns(page)).toContainText('1 of 1 campaigns · most recent first');
  await expect(card(page, RELEASE)).toContainText('1 of 2 sessions · 30,000 recorded tokens in filter');
  await expect(page.getByRole('main')).toContainText(
    '1 of 2 sessions match the list filters. Map scope: full campaign.',
  );
  await expect(agents(page)).toContainText('End of campaign · 2 sessions');
  const matching = page.getByRole('region', { name: 'Matching sessions' });
  await expect(matching).toContainText('1 matching sessions in the selected campaign');
  await expect(matching.getByRole('button')).toHaveText('Open matching session Check the notes');

  await filter.fill('nothing has this');
  await filter.press('Enter');
  await expect(page.getByRole('main')).toContainText(
    'No campaigns match this period and search. Try a wider period or clear the search.',
  );
  await expect(cards(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
});

test('the filters of the address choose the campaigns, and each can be taken away', async ({ page }) => {
  await open(page, '/campaigns?range=90d&machine=machine-two');
  await expect(campaigns(page)).toContainText('1 of 1 campaigns · most recent first');
  await showsTitles(page, ['The spring release']);
  await page.getByRole('button', { name: 'Machine: Machine two ×' }).click();
  await expect(campaigns(page)).toContainText('4 of 4 campaigns · most recent first');

  await open(page, '/campaigns?harness=OpenCode');
  await showsTitles(page, ['Read the logs']);
  await open(page, `/campaigns?range=90d&filters=${encodeURIComponent('{"project":"cellar"}')}`);
  await expect(campaigns(page)).toContainText('1 of 1 campaigns · most recent first');
  await showsTitles(page, ['Move the store']);
});

test('a campaign is chosen by hand or by its address, and back returns to the one before', async ({ page }) => {
  await open(page);
  await card(page, RELEASE).click();
  await expect(page).toHaveURL(OF_RELEASE);
  await expect(agents(page).getByRole('heading', { name: 'The spring release' })).toBeVisible();
  await expect(agents(page)).toContainText('2 / 2');
  await expect(card(page, RELEASE)).toHaveAttribute('aria-pressed', 'true');

  await page.reload();
  await answersReader(page);
  await expect(agents(page).getByRole('heading', { name: 'The spring release' })).toBeVisible();
  await page.goBack();
  await expect(agents(page).getByRole('heading', { name: 'Rebuild the parser' })).toBeVisible();
  await expect(card(page, PARSER)).toHaveAttribute('aria-pressed', 'true');
});

test('an address that names what the report does not have says so', async ({ page }) => {
  const main = page.getByRole('main');
  await open(page, `/campaigns?selectedCampaign=${encodeURIComponent('machine-one:codex:nobody')}`);
  await expect(main).toContainText('This campaign is unavailable in the current served revision.');
  await open(page, '/campaigns?selectedCampaign=');
  await expect(main).toContainText('The campaign link is invalid. Showing recent campaigns.');
  await main.getByRole('button', { name: 'Clear selection' }).click();
  await expect(page).toHaveURL('/campaigns');

  await open(page, '/campaigns?selectedSession=nobody');
  await expect(main).toContainText('This session is not part of the selected campaign in this report revision.');
  await main.getByRole('button', { name: 'Close session details' }).click();
  await expect(page).toHaveURL('/campaigns');
});

test('a Session opens from the map with the keyboard, and gives the focus back', async ({ page }) => {
  await open(page);
  const grammar = agents(page).getByRole('button', { name: 'Open session Write the grammar' });
  await grammar.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(OF_A_SESSION);
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page)).toContainText('Write the grammar');
  if (!IS_CURRENT_APPLICATION) {
    await expect(drawer(page)).toContainText('This server does not answer session.detail yet.');
  }
  const address = page.url();
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(OF_A_SESSION);
  await expect(grammar).toBeFocused();

  await page.goto(address);
  await answersReader(page);
  await expect(drawer(page)).toContainText('Write the grammar');
});

test('a Session far in a campaign opens from its address, before the ones around it', async ({ page }) => {
  await open(page, `/campaigns?range=90d&selectedCampaign=${encodeURIComponent(MIGRATION)}`);
  await wheelUntilLoaded(page, page.locator('[data-campaign-scroll="map"]'), STEPS + 1);
  await expect(agents(page)).toContainText(`End of campaign · ${STEPS + 1} sessions`);
  await page.mouse.wheel(0, 1_000_000);
  await agents(page)
    .getByRole('button', { name: `Open session Step ${STEPS}` })
    .click();
  await expect(page).toHaveURL(OF_A_SESSION);

  // From elsewhere, for a reload brings back what was loaded. The first hundred are there then.
  const address = page.url();
  await page.goto('/quotas');
  await page.goto(address);
  await answersReader(page);
  await expect(drawer(page).getByText(`Step ${STEPS}`, { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
  await expect(agents(page)).toContainText(`101 / ${STEPS + 1}`);
});

test('a branch of the map closes and opens with the keyboard', async ({ page }) => {
  await open(page);
  const members = agents(page).locator('[data-campaign-node]');
  await agents(page).getByRole('button', { name: 'Collapse descendants of Write the lexer' }).press('Enter');
  await expect(members).toHaveCount(3);
  const branch = agents(page).getByRole('button', { name: 'Expand descendants of Write the lexer' });
  await expect(branch).toBeFocused();
  await expect(branch).toHaveAttribute('aria-expanded', 'false');
  await branch.press('Enter');
  await expect(members).toHaveCount(4);
});

test('the timeline has the same campaigns by project, and the address keeps the view', async ({ page }) => {
  // High enough for all its projects.
  await page.setViewportSize({ height: 1600, width: 1280 });
  await open(page);
  await page
    .getByRole('navigation', { name: 'Campaign view' })
    .getByRole('button', { name: 'Project timeline' })
    .click();
  await expect(page).toHaveURL('/campaigns?campaignView=timeline');
  const timeline = page.getByRole('region', { name: 'Project timeline' });
  await expect(timeline.getByRole('button', { name: 'Collapse project atlas 2 campaigns shown here' })).toBeVisible();
  await expect(timeline.getByRole('button', { name: 'Collapse project beacon 1 campaign shown here' })).toBeVisible();
  await expect(timeline.locator('[data-timeline-campaign]')).toHaveCount(3);
  await expect(page.getByRole('main')).toContainText('3 of 3 campaigns loaded.');
  await timeline.getByRole('button', { name: 'Select campaign timing The spring release' }).click();
  await expect(page).toHaveURL(OF_RELEASE);
  await page.reload();
  await answersReader(page);
  await expect(page.getByRole('button', { name: 'Project timeline' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Agent Map' }).click();
  await expect(agents(page).getByRole('heading', { name: 'The spring release' })).toBeVisible();
});

test('the list of thousands goes to its end, in order, with few of them in the page', async ({ page }) => {
  test.setTimeout(180_000);
  const count = NAMED_CAMPAIGNS + ROUTINE_CAMPAIGNS;
  await open(page, '/campaigns?range=all');
  await expect(campaigns(page)).toContainText(`40 of ${count} campaigns · most recent first`);
  const list = page.locator('[data-campaign-scroll="list"]');
  await wheelUntilLoaded(page, list, count);
  await list.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect(list).toContainText(`End of results · ${count} campaigns`);
  await expect(cards(page).last()).toContainText(`Routine ${ROUTINE_CAMPAIGNS}`);
  expect(await cards(page).count()).toBeLessThan(60);

  // A higher window has fewer places to stop at.
  await page.setViewportSize({ height: 6000, width: 1280 });
  expect(await titlesFromStartToEnd(list)).toEqual([
    'Rebuild the parser',
    'The spring release',
    'Read the logs',
    'Move the store',
    ...Array.from({ length: ROUTINE_CAMPAIGNS }, (_, index) => `Routine ${String(index + 1).padStart(4, '0')}`),
  ]);
});

test('a list that was read far comes back whole after a reload, with the campaign that is open', async ({ page }) => {
  await open(page, `/campaigns?range=all&selectedCampaign=${encodeURIComponent(PARSER)}`);
  const list = page.locator('[data-campaign-scroll="list"]');
  const loaded = async (): Promise<number> => {
    await page.waitForLoadState('networkidle');
    return Number(await list.getAttribute('data-loaded-rows'));
  };
  // The application restores 32 pages of 40 after the first ones. A gesture asks for two at most.
  await wheelUntilLoaded(page, list, 1120);
  await list.hover();
  while ((await loaded()) < 1280) {
    await page.mouse.wheel(0, 1_000_000);
  }
  const before = await loaded();
  await page.reload();
  await answersReader(page);
  await expect(list).toHaveAttribute('data-loaded-rows', String(before));
  await expect(agents(page).getByRole('heading', { name: 'Rebuild the parser' })).toBeVisible();
  await expect(agents(page)).toContainText('End of campaign · 4 sessions');
  await expect(page.locator('main')).not.toContainText('unavailable');
});

test('campaigns that are on their way are not told as none', async ({ page }) => {
  let answer = (): void => undefined;
  const isAnswered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(REPORT_START, async (route) => {
    await isAnswered;
    await route.continue();
  });
  await page.goto('/skills');
  await answersReader(page);
  await page.getByRole('link', { name: 'Campaigns', exact: true }).first().click();
  const main = page.locator('main');
  await expect(main).toContainText('Loading campaigns…');
  await expect(main).toContainText('Loading campaign hierarchy…');
  await expect(main).not.toContainText('No campaigns match');
  await expect(main).not.toContainText('End of results');
  answer();
  await expect(campaigns(page)).toContainText('3 of 3 campaigns · most recent first');
});

test('back returns to the place in the list that was left', async ({ page }) => {
  await open(page, '/campaigns?range=all');
  const list = page.locator('[data-campaign-scroll="list"]');
  await wheelUntilLoaded(page, list, 200);
  await list.evaluate((element) => element.scrollTo({ top: element.scrollHeight / 2 }));
  const middle = (): Promise<string | undefined> =>
    list.evaluate((element) => {
      const { height, width, x, y } = element.getBoundingClientRect();
      const shown = document.elementFromPoint(x + width / 2, y + height / 2);
      return shown?.closest<HTMLElement>('[data-campaign-card]')?.dataset.campaignKey;
    });
  // What was in the page before the jump is still there for a moment.
  await expect(async () => {
    await card(page, (await middle()) ?? '').click({ timeout: 500 });
  }).toPass();
  await expect(page).toHaveURL(OF_A_CAMPAIGN);
  const there = card(page, new URL(page.url()).searchParams.get('selectedCampaign') ?? '');
  await expect(there).toHaveAttribute('aria-pressed', 'true');
  // The last gesture can have asked for more than the 200.
  await page.waitForLoadState('networkidle');
  const loaded = Number(await list.getAttribute('data-loaded-rows'));
  expect(loaded).toBeGreaterThanOrEqual(200);
  await page.getByRole('link', { name: 'Sources', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
  await page.goBack();
  await expect(list).toHaveAttribute('data-loaded-rows', String(loaded));
  await expect(there).toBeInViewport();
  await expect(there).toHaveAttribute('aria-pressed', 'true');
});

for (const [name, viewport] of [
  ['a phone', { height: 844, width: 390 }],
  ['a tablet', { height: 1024, width: 820 }],
] as const) {
  test(`on ${name} the list and the map take turns`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page);
    await expect(campaigns(page)).toBeVisible();
    await expect(agents(page)).toBeHidden();
    await page.getByRole('button', { name: 'View selected campaign' }).click();
    await expect(agents(page)).toBeVisible();
    await expect(campaigns(page)).toBeHidden();
    await page.getByRole('button', { name: 'Back to campaigns' }).click();
    await card(page, RELEASE).click();
    await expect(agents(page).getByRole('heading', { name: 'The spring release' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test('on a screen of 1080 px that stands, the list and the map are side by side', async ({ page }) => {
  await page.setViewportSize({ height: 1920, width: 1080 });
  await open(page);
  await expect(campaigns(page)).toBeVisible();
  await expect(agents(page)).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
