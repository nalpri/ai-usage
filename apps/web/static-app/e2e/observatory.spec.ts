import { expect, type Page } from '@playwright/test';
import { answersReader, test } from './quiet-page';

const FILTER = 'Filter sessions by title, project, model, provider, or harness';

const flow = (page: Page) => page.getByRole('region', { name: 'Token flow', exact: true });
const values = (page: Page) => page.getByRole('table', { name: 'Observed tokens for each project and model' });

const open = async (page: Page, address = '/observatory'): Promise<void> => {
  const response = await page.goto(address);
  await answersReader(page);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Observatory' })).toBeVisible();
};

/** Every row of the table under the drawing, as its cells say it. */
const rows = (page: Page): Promise<string[][]> =>
  values(page)
    .locator('tbody tr')
    .evaluateAll((all) =>
      all.map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent?.trim() ?? '')),
    );

test('the Observatory opens at its address and draws where the tokens went', async ({ page }) => {
  await open(page);
  await expect(page).toHaveTitle('Observatory · ai-usage');
  await expect(flow(page)).toContainText('173k observed tokens across 7 sessions.');
  await expect(flow(page)).toContainText('1 sessions have incomplete usage.');
  await page.getByText('Exact flow values', { exact: true }).press('Enter');
  await expect(values(page)).toBeVisible();
  expect(await rows(page)).toEqual([
    ['atlas', 'gpt-5.4', '71000', '0', '0', '4000', '75000'],
    ['atlas', 'kimi-k2', '7000', '0', '0', '1000', '8000'],
    ['beacon', 'claude-opus-4-6', '88000', '0', '0', '2000', '90000'],
  ]);
});

test('the period and the filters of the address choose the tokens', async ({ page }) => {
  await open(page, '/observatory?range=all');
  await expect(flow(page)).toContainText('10.3M observed tokens across 5000 sessions.');
  await page.getByRole('combobox', { name: FILTER }).fill('step');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/observatory?q=step&range=all');
  await expect(flow(page)).toContainText('480k observed tokens across 160 sessions.');
  await page.reload();
  await answersReader(page);
  await expect(flow(page)).toContainText('480k observed tokens across 160 sessions.');
  await page.getByTitle('Clear Query filter').click();
  await expect(flow(page)).toContainText('10.3M observed tokens across 5000 sessions.');
});

test('the Observatory leads to the campaigns of the same period', async ({ page }) => {
  await open(page, '/observatory?range=90d');
  await expect(flow(page)).toContainText('observed tokens across 168 sessions.');
  await page.getByRole('link', { name: 'Explore campaigns' }).click();
  await expect(page).toHaveURL('/campaigns?range=90d');
  await expect(page.getByRole('region', { name: 'Recent campaigns' })).toContainText('4 of 4 campaigns');
  await page.goBack();
  await expect(flow(page)).toContainText('observed tokens across 168 sessions.');
});

test('on a phone the drawing moves in its own place, by the keyboard too', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await open(page, '/observatory?range=all');
  const drawing = page.getByRole('region', { name: 'Scrollable token flow diagram' });
  await drawing.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => drawing.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});
