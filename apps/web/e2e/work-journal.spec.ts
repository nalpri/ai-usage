import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './browser-test';

// The e2e runtime reads the disposable fixture home of work-journal-e2e-fixture.server.ts, re-stamped
// relative to each read, so the live session is always inside the Now window.
const LIVE_TITLE = 'Fixture journal: port the reader';
const LIVE_ACTION = 'Approve the fixture merge';
const SUB_AGENT = 'Fixture sub-agent: write the tests';
const TERMINAL_PROMPT = 'Fixture terminal: rebuild the flake';
const DAY_HEADING = /^(Today|Yesterday) \d+$/;
const WORKERS = /^Workers launched by other sessions \(1\)$/;
const JOURNAL_LINK = /Journal/;
const PULL_REQUEST_LINK = /^#4242/;
const BACK_TO_WORK = /Work$/;
const NOW_REGION = /^Now/;
const YOUR_MOVE_FILTER = /^Your move/;
const RESUME_COMMAND = /claude --resume /;
const SESSION_CARD = 'What the report holds about this session';
const CARD_PULL_REQUEST = 'draft, checks failing, 2 unresolved threads';
const PEER = 'Fixture peer: review the reader';
const LAUNCHED = 'Fixture side session: write the ADR';
const FILTERED_TALLY = /^\s*1\s+of\s+\d+\s+sessions shown\./;

test('the Journal shows what was written now, then by day; a row opens, filters narrow, sources are accounted for', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/work');
  await page.getByRole('link', { exact: false, name: JOURNAL_LINK }).first().click();
  await expect(page).toHaveURL('/work/journal');
  await expect(page.getByRole('heading', { level: 1, name: 'Journal' })).toBeVisible();

  const now = page.getByRole('region', { name: NOW_REGION });
  const row = now.locator('[data-journal-entry]').filter({ hasText: LIVE_TITLE });
  await expect(row).toBeVisible();
  await expect(row.getByText('just now', { exact: true })).toBeVisible();
  await expect(row.getByText(`Your move: ${LIVE_ACTION}`)).toBeVisible();
  await expect(row.getByText('1 open, 1 merged', { exact: true })).toBeVisible();
  await expect(page.getByText('running', { exact: false })).toHaveCount(0);

  await row.locator('summary').click();
  await expect(row.getByRole('link', { name: PULL_REQUEST_LINK })).toHaveAttribute(
    'href',
    'https://github.com/fixture/ai-usage/pull/4242',
  );
  await expect(row.getByRole('list', { name: 'Sub-agents with a record in the last three minutes' })).toContainText(
    SUB_AGENT,
  );
  // The card is read from the report when the row opens: volume, branches with their pull requests
  // in words, the other sessions on a branch and the sessions launched from this one.
  const card = row.getByRole('region', { name: SESSION_CARD });
  await expect(card.getByText('31,000', { exact: true })).toBeVisible();
  await expect(card.getByText('$12.50 at API prices', { exact: false })).toBeVisible();
  await expect(card.getByText('fixture/port-the-reader', { exact: true })).toBeVisible();
  await expect(card.getByText(CARD_PULL_REQUEST, { exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: PEER })).toHaveAttribute('href', '/sessions/e2e-journal-peer-row');
  await expect(card.getByText(LAUNCHED)).toBeVisible();
  await expect(card.getByRole('link', { name: 'Open this session in the report' })).toHaveAttribute(
    'href',
    '/sessions/e2e-journal-live-row',
  );
  await expect(row.locator('code')).toContainText(RESUME_COMMAND);
  await row.getByRole('button', { name: 'Copy resume command' }).click();
  await expect(page.getByText('Resume command copied. Nothing was run.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(RESUME_COMMAND);

  await expect(page.getByRole('heading', { level: 2, name: DAY_HEADING }).first()).toBeVisible();
  await expect(page.getByText(TERMINAL_PROMPT)).toBeVisible();

  const yourMove = page.getByRole('button', { name: YOUR_MOVE_FILTER });
  await yourMove.click();
  await expect(yourMove).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-journal-tally]')).toContainText(FILTERED_TALLY);
  await expect(page.getByText(TERMINAL_PROMPT)).toHaveCount(0);
  await yourMove.click();

  const search = page.getByRole('searchbox', { name: 'Search sessions' });
  await search.fill('no session is called this');
  await expect(page.getByText('No session matches.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Show every session' }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByText(TERMINAL_PROMPT)).toBeVisible();

  const workers = page.getByText(WORKERS);
  await expect(workers).toBeVisible();
  await workers.click();

  await page.getByText('What was read, and what “written” means').click();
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
