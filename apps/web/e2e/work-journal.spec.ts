import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './browser-test';

// The e2e runtime reads the disposable fixture home of work-journal-e2e-fixture.server.ts, re-stamped
// relative to each read, so the live session is always inside the Now window.
const LIVE_TITLE = 'Fixture journal: port the reader';
const LIVE_ACTION = 'Approve the fixture merge';
const SUB_AGENT = 'Fixture sub-agent: write the tests';
const TERMINAL_PROMPT = 'Fixture terminal: rebuild the flake';
const WRITTEN_AGO = /^written \d+ s ago$/;
const DAY_HEADING = /^(Today|Yesterday) \(\d+\)$/;
const WORKERS = /^Workers launched by other sessions \(1\)$/;
const JOURNAL_LINK = /Journal/;
const PULL_REQUEST_LINK = /^#4242 open/;
const BACK_TO_WORK = /Work$/;
const NOW_REGION = /^Now/;

test('the Journal shows what was written now, then by day, with each source accounted for', async ({ page }) => {
  await page.goto('/work');
  await page.getByRole('link', { exact: false, name: JOURNAL_LINK }).first().click();
  await expect(page).toHaveURL('/work/journal');
  await expect(page.getByRole('heading', { level: 1, name: 'Journal' })).toBeVisible();

  const now = page.getByRole('region', { name: NOW_REGION });
  const card = now.getByRole('article', { name: LIVE_TITLE });
  await expect(card).toBeVisible();
  await expect(card.getByText(WRITTEN_AGO)).toBeVisible();
  await expect(card.getByText(`Your move: ${LIVE_ACTION}`)).toBeVisible();
  await expect(card.getByRole('link', { name: PULL_REQUEST_LINK })).toHaveAttribute(
    'href',
    'https://github.com/fixture/ai-usage/pull/4242',
  );
  await expect(card.getByText('1 merged')).toBeVisible();
  await expect(card.getByRole('list', { name: 'Sub-agents written in the last three minutes' })).toContainText(
    SUB_AGENT,
  );
  await expect(page.getByText('running', { exact: false })).toHaveCount(0);

  await expect(page.getByRole('heading', { level: 2, name: DAY_HEADING }).first()).toBeVisible();
  await expect(page.getByText(TERMINAL_PROMPT)).toBeVisible();

  const workers = page.getByText(WORKERS);
  await expect(workers).toBeVisible();
  await workers.click();

  const sources = page.getByRole('region', { name: 'Sources' });
  await expect(sources.locator('[data-journal-source="claude-desktop"]')).toContainText(
    'Claude Desktop: 2 session files read, 2 in the last 14 days',
  );
  await expect(sources.locator('[data-journal-source="codex"]')).toContainText('Codex: not read.');
  await expect(sources.locator('[data-journal-source="opencode"]')).toContainText('OpenCode: not read.');

  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(results.violations.map(({ id, nodes }) => ({ id, targets: nodes.flatMap(({ target }) => target) }))).toEqual(
    [],
  );

  await page.getByRole('link', { name: BACK_TO_WORK }).first().click();
  await expect(page).toHaveURL('/work');
});
