import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { answersReader, test } from './quiet-page';
import { IS_CURRENT_APPLICATION } from './web-program';
import { BACKLOG, PULL_REQUEST } from './work-fixture';

const FOLLOWING = /^Following /u;
const DONE = /^Done /u;
const DETAIL = /\/workThreads\/detail\b/u;
const LIST = /\/workThreads\/list\b/u;
const PAGE = 50;
const PAYMENTS = 'Prevent duplicate payments';

const tasks = (page: Page): Locator => page.locator('[data-work-thread]');
const task = (page: Page, title: string): Locator =>
  tasks(page).filter({ has: page.getByRole('link', { exact: true, name: title }) });
const titleOf = (page: Page, title: string): Locator =>
  task(page, title).getByRole('link', { exact: true, name: title }).first();
const pane = (page: Page): Locator => page.getByRole('complementary', { exact: true, name: 'Task detail' });
const search = (page: Page): Locator => page.getByRole('searchbox', { name: 'Search tasks' });
const parameter = (page: Page, name: string): string | null => new URL(page.url()).searchParams.get(name);

const open = async (page: Page, address = '/work'): Promise<void> => {
  await page.goto(address);
  await answersReader(page);
  await expect(page.locator('[data-work-hydrated="true"]')).toBeVisible();
};

/** The page asks for its next tasks once the end of the list is in view, and what is pressed at that moment is lost. */
const reached = async (page: Page, title: string): Promise<Locator> => {
  const link = titleOf(page, title);
  await link.scrollIntoViewIfNeeded();
  await expect(tasks(page)).toHaveCount(BACKLOG + 2);
  return link;
};

test('Work opens at its address with what is followed, and its other tab with what is done', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Work' })).toBeVisible();
  await expect(page.getByRole('tab', { name: FOLLOWING })).toContainText(String(BACKLOG + 2));
  await expect(page.getByRole('tab', { name: DONE })).toContainText('1');
  await expect(task(page, PAYMENTS)).toContainText(`#${PULL_REQUEST}`);
  await expect(task(page, PAYMENTS)).toContainText('SHOP-12');
  await expect(task(page, 'Announce the release')).toContainText('The words of the team');
  await expect(task(page, 'Remove the old parser')).toHaveCount(0);

  await page.getByRole('tab', { name: FOLLOWING }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: DONE })).toBeFocused();
  await expect(page.getByRole('tab', { name: DONE })).toHaveAttribute('aria-selected', 'true');
  await expect(tasks(page)).toHaveCount(1);
  await expect(task(page, 'Remove the old parser')).toBeVisible();
  expect(parameter(page, 'tab')).toBe('done');
});

test('a search and a project choose the tasks, and stay in the address', async ({ page }) => {
  await open(page);
  // The words of a Session, which the task does not have.
  await search(page).fill('rebuild THE parser');
  await expect(tasks(page)).toHaveCount(1);
  await expect(task(page, PAYMENTS)).toBeVisible();
  await expect.poll(() => parameter(page, 'q')).toBe('rebuild THE parser');

  await search(page).fill('');
  // What is chosen before the page is there is lost too.
  await expect.poll(() => parameter(page, 'q')).toBeNull();
  await expect(task(page, 'Announce the release')).toBeVisible();
  await page.getByRole('combobox', { exact: true, name: 'Project' }).selectOption('beacon');
  await expect(tasks(page)).toHaveCount(1);
  await expect(task(page, 'Announce the release')).toBeVisible();
  await page.reload();
  await expect(tasks(page)).toHaveCount(1);

  await search(page).fill('nothing has these words');
  await expect(tasks(page)).toHaveCount(0);
});

test('the list goes on when it is scrolled, and each task is there once', async ({ page }) => {
  await open(page, '/work?project=backlog');
  await expect(tasks(page)).toHaveCount(PAGE);
  await page.locator('.wt-more').scrollIntoViewIfNeeded();
  await expect(tasks(page)).toHaveCount(BACKLOG);
  const names = await tasks(page).evaluateAll((rows) => rows.map((row) => row.getAttribute('data-work-thread')));
  expect(new Set(names).size).toBe(BACKLOG);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await page.reload();
  await expect(tasks(page)).toHaveCount(BACKLOG);
});

test('a task opens beside the list by the keyboard, and Escape gives the focus back', async ({ page }) => {
  await open(page);
  await (await reached(page, PAYMENTS)).focus();
  await page.keyboard.press('Enter');
  await expect(pane(page).getByRole('heading', { exact: true, level: 2, name: PAYMENTS })).toBeVisible();
  expect(parameter(page, 'detail')).toBe('side');
  await expect(task(page, 'Announce the release')).toBeVisible();

  // The selection follows to the next task.
  await titleOf(page, PAYMENTS).focus();
  const first = parameter(page, 'task');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => parameter(page, 'task')).not.toBe(first);
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => parameter(page, 'task')).toBe(first);

  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  await expect(titleOf(page, PAYMENTS)).toBeFocused();
  expect(parameter(page, 'task')).toBeNull();
});

test('the whole page of a task has its Sessions and its history, and back returns to the list', async ({ page }) => {
  await open(page);
  await (await reached(page, PAYMENTS)).click();
  await pane(page).getByRole('link', { exact: true, name: 'Open full page' }).click();
  await expect(page.getByRole('heading', { exact: true, level: 1, name: PAYMENTS })).toBeVisible();
  await expect(pane(page)).toHaveCount(0);
  const history = page.locator('.wt-journal');
  await expect(history.getByRole('treeitem').filter({ hasText: 'Rebuild the parser' }).first()).toBeVisible();
  await expect(history).toContainText(`PR #${PULL_REQUEST} opened`);
  await page.getByRole('button', { exact: true, name: 'Journal' }).click();
  await expect(history).toHaveAttribute('data-history-layout', 'journal');
  expect(parameter(page, 'history')).toBe('journal');

  await page.getByRole('link', { exact: true, name: '← Work' }).click();
  await expect(titleOf(page, PAYMENTS)).toBeFocused();
});

test('a task opens from its address, and the browser goes back to the one before', async ({ page }) => {
  await open(page);
  const address = await titleOf(page, 'Announce the release').getAttribute('href');
  await open(page, address ?? '');
  await expect(page.getByRole('heading', { exact: true, level: 1, name: 'Announce the release' })).toBeVisible();
  await expect(page.locator('[data-follow-state="waiting"]')).toBeVisible();
  await page.goBack();
  await expect(titleOf(page, 'Announce the release')).toBeVisible();
});

test('an address that names no task says so', async ({ page }) => {
  await open(page, '/work?task=12000000-0000-4000-8000-0000000000ff');
  await expect(page.getByRole('heading', { exact: true, level: 1, name: 'Task not found' })).toBeVisible();
  await expect(page.getByText('This task could not be found.')).toBeVisible();
  await open(page, '/work?task=nonsense');
  await expect(page.getByRole('alert')).toContainText('Invalid task identifier.');
  await page.getByRole('link', { exact: true, name: '← Work' }).click();
  await expect(titleOf(page, PAYMENTS)).toBeVisible();
});

test('each lens has the tasks, and the timeline those of both tabs', async ({ page }) => {
  await open(page);
  const views = page.getByRole('navigation', { name: 'Work views' });
  await views.getByRole('link', { name: 'Pilot' }).click();
  await expect(tasks(page).filter({ hasText: PAYMENTS }).first()).toBeVisible();
  await views.getByRole('link', { name: 'Disk' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Checkouts on this machine' })).toBeVisible();
  await expect(page.locator('.wd-scope')).toContainText(`${BACKLOG + 3} of ${BACKLOG + 3} tasks read.`);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await views.getByRole('link', { name: 'Timeline' }).click();
  await expect(page.getByRole('main')).toContainText(
    `${BACKLOG + 2} of ${BACKLOG + 2} followed tasks loaded · 1 of 1 ended follow-up`,
  );
  await page.getByRole('button', { name: 'Expand all' }).click();
  await page.getByRole('link', { name: PAYMENTS }).first().click();
  await expect(page.getByRole('heading', { exact: true, level: 1, name: PAYMENTS })).toBeVisible();
});

if (!IS_CURRENT_APPLICATION) {
  const addressOf = async (page: Page, title: string): Promise<string> => {
    await open(page);
    return (await titleOf(page, title).getAttribute('href')) ?? '';
  };

  base('a task that cannot be read once while its address opens is there all the same', async ({ page }) => {
    const address = await addressOf(page, PAYMENTS);
    await page.route(DETAIL, (route) => route.abort(), { times: 1 });
    const failed = page.waitForEvent('requestfailed', (request) => DETAIL.test(request.url()));
    await open(page, address);
    await failed;
    await expect(page.getByRole('heading', { exact: true, level: 1, name: PAYMENTS })).toBeVisible();
    // The page keeps one that is empty.
    await expect(page.getByRole('alert')).toHaveText('');
  });

  test('a task beside a list that comes late gives the focus to its row when it is closed', async ({ page }) => {
    const address = await addressOf(page, PAYMENTS);
    const { promise: isAsked, resolve: answer } = Promise.withResolvers<void>();
    await page.route(LIST, async (route) => {
      await isAsked;
      await route.continue();
    });
    const detail = page.waitForResponse((response) => DETAIL.test(response.url()));
    await page.goto(`${address}&detail=side`);
    await detail;
    await expect(page.getByRole('main')).toHaveCount(0);
    answer();
    await expect(pane(page).getByRole('heading', { exact: true, level: 2, name: PAYMENTS })).toBeVisible();
    await answersReader(page);
    await pane(page).focus();
    await page.keyboard.press('Escape');
    await expect(pane(page)).toHaveCount(0);
    await expect(titleOf(page, PAYMENTS)).toBeFocused();
  });

  base('an answer that this page cannot read says that the page is to be loaded again', async ({ page }) => {
    const address = await addressOf(page, PAYMENTS);
    await page.route(DETAIL, (route) => route.fulfill({ json: { episodes: [{}] } }));
    await open(page, address);
    await expect(page.getByRole('alert')).toContainText('sent an answer this page cannot read; reload the page');
  });

  test('what changes a task says that nothing was recorded', async ({ page }) => {
    await open(page);
    await (await reached(page, PAYMENTS)).click();
    await pane(page).getByRole('button', { exact: true, name: 'End follow-up' }).first().click();
    await pane(page).getByRole('button', { exact: true, name: 'End anyway' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'could not be recorded' }).first()).toBeVisible();
    await expect(pane(page).locator('[data-follow-state="following"]').first()).toBeVisible();
  });
}
