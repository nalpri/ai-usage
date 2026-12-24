import { expect, type Locator, type Page } from '@playwright/test';
import { answersReader, test } from './quiet-page';

const FILTER = 'Filter sessions by title, project, model, provider, or harness';
const HARNESSES = /Claude Code\s*52%\s*\$0\.90\s*Codex\s*43%\s*\$0\.75\s*OpenCode\s*4\.6%\s*\$0\.08/;
const MODELS =
  /claude-opus-4-6\s*90,000 tokens\s*\$0\.90\s*gpt-5\.4\s*75,000 tokens\s*\$0\.75\s*kimi-k2\s*8,000 tokens\s*\$0\.08/;
const VALUE_OF_A_DAY = /API value: \$(\d+\.\d\d)/;
const VALUES_OF_A_DAY = /(Claude Code|Codex|OpenCode)\s*\$(\d+\.\d\d)\s*· \d/g;
const PROJECTS = [/Project.*Sessions.*Fresh/, /beacon.*2.*90,000/, /atlas.*5.*83,000/];
const OF_CAMPAIGN = /\/campaigns\/machine-two(?::|%3A)claude-code(?::|%3A)release\b/;

const report = (page: Page) => page.locator('main[data-route-shell="report"]');
const summary = (page: Page) => page.getByRole('region', { name: 'Executive overview' });
const activity = (page: Page) => page.getByRole('region', { name: 'Activity', exact: true });
const table = (page: Page) => page.getByRole('region', { name: 'Sessions', exact: true }).getByRole('table');
const panel = (page: Page) => page.getByRole('dialog');
const breakdown = (page: Page) => page.getByRole('region', { name: 'Model comparison by value' });

const open = async (page: Page, address = '/'): Promise<void> => {
  const response = await page.goto(address);
  await answersReader(page);
  expect(response?.status()).toBe(200);
  await expect(report(page)).toContainText(' / 5,000 sessions');
};

const choosePeriod = async (page: Page, name: string): Promise<void> => {
  await page.locator('.period summary').click();
  await page.getByRole('region', { name: 'Report period' }).getByRole('button', { name, exact: true }).click();
};

/** What the activity says of each day, from the last one to the first, as the keyboard goes through them. */
const toldDays = async (page: Page): Promise<string[]> => {
  const timeline = activity(page).getByRole('button', { name: 'Inspect activity timeline' });
  const told = activity(page).getByRole('status');
  const days: string[] = [];
  await timeline.press('End');
  for (let day = await told.innerText(); day !== days.at(-1); day = await told.innerText()) {
    days.push(day);
    await timeline.press('ArrowLeft');
  }
  await timeline.press('Home');
  await expect(told).toHaveText(days.at(-1) ?? '', { useInnerText: true });
  return days;
};

/** The names of the first cells of a table, in the order of the page. */
const firstCells = (rows: Locator): Promise<string[]> =>
  rows.evaluateAll((all) => all.map((row) => row.querySelector('th, td')?.textContent?.trim() ?? ''));

test('the Overview opens at its address with the figures of the last 30 days', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Usage overview' })).toBeVisible();
  await expect(page).toHaveTitle('Overview · ai-usage');
  await expect(report(page)).toContainText('7 / 5,000 sessions');
  await expect(summary(page)).toContainText('$1.73');
  await expect(summary(page)).toContainText('64% lower than the previous equal-length period.');
  await expect(summary(page)).toContainText('173,000 processed tokens');
  await expect(summary(page)).toContainText('7,000 output tokens');
  await expect(summary(page)).toContainText('100% fully priced');
  await expect(page.getByRole('region', { name: 'API value by harness' })).toContainText(HARNESSES);
  await expect(page.getByRole('region', { name: 'Top models' })).toContainText(MODELS);
  await expect(
    page.getByRole('region', { name: 'Investigate' }).getByRole('button', { name: 'Open details for' }),
  ).toContainText(['Rebuild the parser', 'The spring release', 'Rebuild the parser', 'Read the logs']);
});

test('a period is chosen, and back returns to the one before', async ({ page }) => {
  await open(page);
  await choosePeriod(page, 'All time');
  await expect(page).toHaveURL('/?range=all');
  await expect(report(page)).toContainText('5,000 / 5,000 sessions');
  await expect(summary(page)).toContainText('$103.24');
  await expect(summary(page)).toContainText('10,324,000 processed tokens');
  await expect(summary(page)).toContainText('No previous period exists before the full recorded range.');

  await page.reload();
  await answersReader(page);
  await expect(summary(page)).toContainText('$103.24');
  await page.goBack();
  await expect(report(page)).toContainText('7 / 5,000 sessions');
  await expect(summary(page)).toContainText('$1.73');
});

test('the activity changes its measure, and tells its days to the keyboard', async ({ page }) => {
  await open(page);
  const measures = activity(page).getByRole('group', { name: 'Activity metric' });
  await expect(measures.getByRole('button', { name: 'API value' })).toHaveAttribute('aria-pressed', 'true');
  // On which day a Session of this store began depends on the hour. What all the days hold together does not.
  const days = await toldDays(page);
  const cents = (values: readonly (string | undefined)[]): number =>
    values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0);
  expect(cents(days.map((day) => VALUE_OF_A_DAY.exec(day)?.[1]))).toBe(173);
  const parts = days.flatMap((day) => [...day.matchAll(VALUES_OF_A_DAY)]);
  for (const [harness, value] of [
    ['Claude Code', 90],
    ['Codex', 75],
    ['OpenCode', 8],
  ] as const) {
    expect(cents(parts.filter(([, name]) => name === harness).map(([, , amount]) => amount))).toBe(value);
  }
  const [dayOfTheLogs = 'no day'] = days.find((day) => day.includes('OpenCode'))?.split('\n') ?? [];
  await expect(page.getByRole('button', { name: 'Open details for Read the logs' })).toContainText(dayOfTheLogs);
  await measures.getByRole('button', { name: 'Tokens' }).press('Enter');
  await expect(activity(page)).toContainText('173,000 tokens');
  await measures.getByRole('button', { name: 'Sessions' }).press('Enter');
  await expect(activity(page)).toContainText('7 sessions');
  await expect(activity(page).getByRole('button', { name: 'Codex 57%' })).toBeVisible();
});

test('a value of the list of filters leaves its Sessions, and is taken away', async ({ page }) => {
  await open(page);
  const filter = page.getByRole('combobox', { name: FILTER });
  await filter.click();
  await filter.pressSequentially('beac');
  await page.getByRole('listbox', { name: 'Session filters' }).getByRole('option', { name: 'beacon' }).click();
  await expect(report(page)).toContainText('2 / 5,000 sessions');
  await expect(summary(page)).toContainText('90,000 processed tokens');
  const filtered = page.url();

  await page.goto(filtered);
  await answersReader(page);
  await expect(summary(page)).toContainText('90,000 processed tokens');
  await report(page).getByRole('button', { name: 'Clear filters' }).click();
  await expect(report(page)).toContainText('7 / 5,000 sessions');
  await expect(page).toHaveURL('/');
});

test('a search that finds nothing says so', async ({ page }) => {
  await open(page, '/?q=nothing-of-that-name');
  await expect(report(page)).toContainText('0 / 5,000 sessions');
  await expect(report(page)).toContainText('No sessions match these filters');
  await expect(summary(page)).toHaveCount(0);
});

test('the Sessions are in their order, and take another one', async ({ page }) => {
  await open(page, '/?tab=sessions');
  await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible();
  const names = table(page).locator('[data-session-row-id]');
  await expect(names).toContainText(['Rebuild the parser', 'The spring release', 'Read the logs']);
  await expect(names).toHaveCount(3);
  await table(page).getByRole('button', { name: 'API value' }).click();
  await expect(names).toContainText(['The spring release', 'Rebuild the parser', 'Read the logs']);
  await page.reload();
  await answersReader(page);
  await expect(names).toContainText(['The spring release', 'Rebuild the parser', 'Read the logs']);
  await table(page).getByRole('button', { name: 'Expand campaign Rebuild the parser' }).click();
  await expect(table(page)).toContainText('Write the lexer');
});

test('thousands of Sessions are read as far as the reader goes', async ({ page }) => {
  await open(page, '/?tab=sessions&range=all');
  await expect(report(page)).toContainText('200 of 4,836 campaign rows loaded');
  await expect(table(page)).toContainText('Rebuild the parser');
  await table(page).hover();
  await expect(async () => {
    await page.mouse.wheel(0, 20_000);
    await expect(report(page)).toContainText('800 of 4,836 campaign rows loaded', { timeout: 200 });
  }).toPass();
});

test('the panel of a campaign opens from the list, and gives the focus back', async ({ page }) => {
  await open(page, '/?tab=sessions');
  const row = table(page).locator('[data-session-row-id]', { hasText: 'The spring release' });
  await row.focus();
  await row.press('Enter');
  await expect(panel(page)).toContainText('The spring release');
  await expect(panel(page)).toContainText('90,000');
  await expect(page).toHaveURL(OF_CAMPAIGN);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL('/?tab=sessions');
  await expect(row).toBeFocused();
});

test('the analysis compares models, harnesses and projects', async ({ page }) => {
  await open(page, '/?tab=models');
  await expect(breakdown(page).getByRole('listitem')).toContainText(['claude-opus-4-6', 'gpt-5.4', 'kimi-k2']);
  const values = page.getByRole('table', { name: 'Model API-value analysis' }).locator('tbody tr');
  expect(await firstCells(values)).toEqual(['claude-opus-4-6', 'gpt-5.4', 'kimi-k2']);
  await page.getByRole('radio', { name: 'Sessions' }).click();
  await expect(page.getByRole('tabpanel').getByRole('listitem')).toContainText([
    'gpt-5.4',
    'claude-opus-4-6',
    'kimi-k2',
  ]);
  await page.getByRole('tab', { name: 'Projects' }).click();
  const projects = page.getByRole('tabpanel').getByRole('row');
  await expect(projects).toContainText(PROJECTS);
  await page.getByRole('tab', { name: 'Harnesses & providers' }).click();
  await expect(page.getByRole('tabpanel')).toContainText('Claude Code');
});

test('a model leads to its Sessions', async ({ page }) => {
  await open(page, '/?tab=models');
  await page.getByRole('button', { name: 'Filter sessions by model kimi-k2' }).click();
  await expect(report(page)).toContainText('1 / 5,000 sessions');
});

test('a reload gives back the place in the page', async ({ page }) => {
  await open(page);
  await expect(summary(page)).toContainText('$1.73');
  await page.mouse.move(640, 500);
  await page.mouse.wheel(0, 1600);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(1600);
  await page.reload();
  await answersReader(page);
  await expect(summary(page)).toContainText('$1.73');
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(1600);
});

test('an address that names what the report does not have opens the report', async ({ page }) => {
  for (const address of ['/campaigns/nobody', '/sessions/nobody']) {
    await open(page, address);
    await expect(summary(page)).toContainText('$1.73');
    await expect(panel(page)).toHaveCount(0);
  }
});

for (const [name, viewport] of [
  ['a phone', { height: 844, width: 390 }],
  ['a small phone', { height: 667, width: 375 }],
  ['a screen of 1080 px that stands', { height: 1920, width: 1080 }],
] as const) {
  test(`on ${name} the Overview keeps its width`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page);
    await expect(summary(page)).toContainText('$1.73');
    await expect(page.getByRole('region', { name: 'Investigate' })).toContainText('The spring release');
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
}
