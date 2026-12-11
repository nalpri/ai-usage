import { parseWorkThreadCommand } from '@ai-usage/report-core/work-thread';
import {
  parseWorkThreadsCommandOutput,
  parseWorkThreadsDetailOutput,
  type WorkThreadsCommandInput,
} from '@ai-usage/web-contract/work-threads';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { type BrowserFailureGate, expect, test } from './browser-test';
import { decodeRpcResponseBody, encodeRpcResponseBody } from './rpc-test-transport';

// These are the process fixture's stable seeds. Mutating journeys create their own tasks through
// the real command endpoint; browser gestures then change the same server state across tabs.
const ids = {
  payments: '12000000-0000-4000-8000-000000000001',
  analysis: '12000000-0000-4000-8000-000000000004',
  uploads: '12000000-0000-4000-8000-000000000005',
  review: '12000000-0000-4000-8000-000000000006',
  longTitle: '12000000-0000-4000-8000-000000000009',
  mergedPr: '12000000-0000-4000-8000-000000000010',
  unknownDuration: '12000000-0000-4000-8000-000000000011',
  webhookTicket: '12000000-0000-4000-8000-000000000013',
  webhookPullRequest: '12000000-0000-4000-8000-000000000014',
};
const DONE_TAB = /^Done /;
const DELEGATION_SESSION_HREF = /^\/sessions\/fixture-delegation-session-row-1\?/u;
const FOLLOWING_TAB = /^Following /;
const TIMED_SESSION_MARK = /^\d{2}:\d{2} · Claude Code · Compare retry approaches$/;
const PR_OPENED_DAY_PATTERN = /\d+ sessions?, PR #1487 opened/;
const MERGED_DAY_PATTERN = /PR #1479 merged\. Show activity\.$/;
const commandPath = '/rpc/workThreads/command';
const detailPath = '/rpc/workThreads/detail';
const prKey = 'github.example/synthetic/example-shop#1487';

const command = async (request: APIRequestContext, input: WorkThreadsCommandInput) => {
  const response = await request.post(commandPath, {
    data: encodeRpcResponseBody(input),
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
  });
  expect(response.status()).toBe(200);
  return parseWorkThreadsCommandOutput(decodeRpcResponseBody(await response.text()));
};
const detail = async (request: APIRequestContext, threadId: string) => {
  const response = await request.post(detailPath, {
    data: encodeRpcResponseBody({ threadId }),
    headers: { 'content-type': 'application/json' },
  });
  expect(response.status()).toBe(200);
  const output = parseWorkThreadsDetailOutput(decodeRpcResponseBody(await response.text()));
  if (output === null) {
    throw new Error(`Task ${threadId} was not found.`);
  }
  return output;
};
const createTask = async (
  request: APIRequestContext,
  overrides: Partial<Extract<WorkThreadsCommandInput, { readonly op: 'create' }>> = {},
) => {
  const input: Extract<WorkThreadsCommandInput, { readonly op: 'create' }> = {
    commandId: crypto.randomUUID(),
    intent: 'analysis',
    links: [],
    objective: 'Synthetic browser journey; analysis can be enough.',
    op: 'create',
    projectLabel: 'Example shop',
    title: `Browser analysis ${crypto.randomUUID().slice(0, 8)}`,
    ...overrides,
  };
  const created = await command(request, input);
  if (!created.ok) {
    throw new Error(created.message);
  }
  if (created.threadId === null) {
    throw new Error('Task creation answered without its task.');
  }
  return { threadId: created.threadId, title: input.title };
};
const hydrated = async (page: Page): Promise<void> => {
  await expect(page.locator('[data-work-threads][data-work-hydrated="true"]')).toBeVisible({ timeout: 15_000 });
};
const open = async (page: Page, threadId?: string): Promise<void> => {
  await page.goto(threadId ? `/work?task=${threadId}` : '/work');
  await hydrated(page);
};
/** The flat journal the cascade replaced; it stays behind `history=journal`. */
const openJournal = async (page: Page, threadId: string): Promise<void> => {
  await page.goto(`/work?task=${threadId}&history=journal`);
  await hydrated(page);
};
const pane = (page: Page) => page.getByRole('complementary', { name: 'Task detail', exact: true });
const endFollowUp = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'End follow-up', exact: true }).first().click();
};
const row = (page: Page, threadId: string) => page.locator(`[data-work-thread="${threadId}"]`);
/** The task detail's confirmation notice: its text is in a live container, its Undo and dismiss beside it. */
const workToast = (page: Page, text: string) => page.locator('[data-work-toast]').filter({ hasText: text });
/** Every alert but the confirmation notice's own region, which stays mounted, empty, between messages. */
const alertsOutsideToast = (scope: Page | Locator) => scope.locator('[role="alert"]:not([data-work-toast] *)');
/**
 * The box's distance from each side of the area a fixed element can use, and its width. That area is
 * measured with a fixed probe: the root keeps a stable scrollbar gutter, which
 * `document.documentElement.clientWidth` still counts.
 */
const horizontalInsets = async (page: Page, target: Locator) => {
  const box = await target.boundingBox();
  const fixedWidth = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position: fixed; inset: 0 0 auto 0; height: 1px; visibility: hidden';
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
  });
  if (box === null) {
    throw new Error('The notice has no box.');
  }
  return { left: box.x, right: fixedWidth - box.x - box.width, width: box.width };
};
const expectTargetSize = async (target: Locator): Promise<void> => {
  const box = await target.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(24);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);
};
const assertAxe = async (page: Page): Promise<void> => {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
};

test('analysis-only task ends, appears in Done, and reopens without changing source facts', async ({
  page,
  request,
}) => {
  const task = await createTask(request);
  await open(page, task.threadId);
  await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
  await expect(page.getByText('Analysis only · no branch, PR or ticket needed', { exact: true })).toBeVisible();
  await endFollowUp(page);
  await expect(
    page.getByText('No GitHub, Jira or session state was changed by ending it.', { exact: true }),
  ).toBeVisible();
  expect((await detail(request, task.threadId)).row.thread.followState).toBe('done');
  await page.getByRole('link', { name: '← Work', exact: true }).click();
  await page.getByRole('tab', { name: DONE_TAB }).click();
  await expect(page.getByRole('tab', { name: DONE_TAB })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill(task.title);
  await expect(row(page, task.threadId)).toBeVisible();
  await row(page, task.threadId)
    .getByRole('link', { name: new RegExp(task.title) })
    .first()
    .click();
  await page.getByRole('button', { name: 'Reopen', exact: true }).first().click();
  await expect(page.locator('[data-follow-state="following"]')).toBeVisible();
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({
    doneAt: null,
    followRevision: 3,
    followState: 'following',
  });
});

test('My work keeps delegation results and human acceptance reachable through session intake', async ({ page }) => {
  const finishedJob = '11111111-1111-4111-8111-111111111111';
  let acceptance: unknown = null;
  // The fixture runtime has no engine writer. Exercise the browser command contract explicitly;
  // engine persistence and operator attribution are covered by the delegation integration tests.
  await page.route('**/rpc/delegation/recordAcceptance', async (route) => {
    acceptance = decodeRpcResponseBody(route.request().postData() ?? '{}');
    await route.fulfill({
      contentType: 'application/json',
      body: encodeRpcResponseBody({ evaluationId: '55555555-5555-4555-8555-555555555555' }),
    });
  });
  await open(page);
  await expect(page.locator('[data-work-thread]')).not.toHaveCount(0);
  await expect(page.locator('[data-work-delegations]')).toHaveCount(0);
  await page.getByRole('link', { name: 'Delegation results', exact: true }).click();
  await expect(page).toHaveURL('/work/sessions#work-delegations-heading');
  const result = page.locator(`[data-work-delegation="${finishedJob}"]`);
  await expect(result).toBeVisible();
  await expect(result.locator('[data-work-delegation-frozen-scope]')).toContainText('Frozen scope');
  // The worker's own session opens from the job once the report has collected it.
  await result.locator('[data-work-delegation-detail] > summary').click();
  const workerSession = result.locator('[data-work-delegation-session]');
  await expect(workerSession).toBeVisible();
  await expect(workerSession).toHaveAccessibleName('Open session detail of delegation 11111111');
  await expect(workerSession).toHaveAttribute('href', DELEGATION_SESSION_HREF);
  await assertAxe(page);
  await result.getByLabel('Note (optional)', { exact: true }).fill('Reviewed by the operator');
  await result.locator('[data-work-delegation-verdict="accepted"]').click();
  await expect(result.getByRole('status')).toContainText('Recorded as accepted by you');
  expect(acceptance).toEqual({ jobId: finishedJob, note: 'Reviewed by the operator', verdict: 'accepted' });
  await page.goto('/work');
  await hydrated(page);
  await expect(page.locator('[data-work-delegations]')).toHaveCount(0);
});

test('ending despite remainders records the decision and Undo restores follow-up only', async ({ page, request }) => {
  const task = await createTask(request, { intent: 'change', links: [{ key: prKey, kind: 'pull-request' }] });
  const before = await detail(request, task.threadId);
  await open(page, task.threadId);
  await endFollowUp(page);
  const remaining = page.getByRole('region', { name: "What's left", exact: true });
  await expect(remaining.getByRole('heading', { name: 'These remainders will stay' })).toBeVisible();
  await expect(remaining).toContainText('2 review threads to address');
  await remaining.getByLabel('Reason (optional)').fill('Another person owns the remaining review');
  // The confirmation's live container is in the page, empty, before the action it will announce.
  const announcement = page.locator('[data-work-toast]').getByRole('status');
  await expect(announcement).toHaveCount(1);
  await expect(announcement).toHaveText('');
  await remaining.getByRole('button', { name: 'End anyway', exact: true }).click();
  await expect(announcement).toHaveText('Follow-up ended');
  const toast = workToast(page, 'Follow-up ended');
  await expect(toast).toBeVisible();
  await expectTargetSize(toast.getByRole('button', { name: 'Undo', exact: true }));
  await expectTargetSize(toast.getByRole('button', { name: 'Dismiss notification', exact: true }));
  await assertAxe(page);
  const ended = await detail(request, task.threadId);
  expect(ended.row.thread).toMatchObject({
    followState: 'done',
    doneReason: 'Another person owns the remaining review',
  });
  const event = ended.events.at(-1);
  expect(event?.kind).toBe('follow-state');
  expect(event?.acknowledgedRemainders.some((value) => value.includes('2 review threads to address'))).toBe(true);
  expect(ended.row.markers).toEqual(before.row.markers);
  expect(ended.episodes).toEqual(before.episodes);
  await toast.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('[data-follow-state="following"]')).toBeVisible();
  expect((await detail(request, task.threadId)).row.thread.followRevision).toBe(3);
});

test('on a narrow screen the confirmation keeps Undo and its dismiss on one row, inside the viewport', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const task = await createTask(request);
  await open(page, task.threadId);
  await endFollowUp(page);
  const ended = workToast(page, 'Follow-up ended');
  const undo = ended.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  const undoBox = await undo.boundingBox();
  const dismissBox = await ended.getByRole('button', { name: 'Dismiss notification', exact: true }).boundingBox();
  expect(Math.abs((undoBox?.y ?? 0) - (dismissBox?.y ?? Number.POSITIVE_INFINITY))).toBeLessThanOrEqual(1);
  // Inside the viewport and spanning it, 12 px from each side.
  const insets = await horizontalInsets(page, ended);
  expect(Math.abs(insets.left - 12)).toBeLessThanOrEqual(1);
  expect(Math.abs(insets.right - 12)).toBeLessThanOrEqual(1);
  await undo.click();
  // The restored confirmation has no Undo: its dismiss is the reference size.
  const restored = workToast(page, 'Follow-up restored');
  await expect(restored.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  const aloneBox = await restored.getByRole('button', { name: 'Dismiss notification', exact: true }).boundingBox();
  expect(dismissBox?.width ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual((aloneBox?.width ?? 0) + 1);
});

test('between the phone width and the sm breakpoint the confirmation keeps to the right at its width cap', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 600, height: 812 });
  const task = await createTask(request);
  await open(page, task.threadId);
  await endFollowUp(page);
  const ended = workToast(page, 'Follow-up ended');
  await expect(ended.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  const insets = await horizontalInsets(page, ended);
  expect(Math.abs(insets.right - 12)).toBeLessThanOrEqual(1);
  expect(Math.abs(insets.width - 420)).toBeLessThanOrEqual(1);
});

test('Undo after ending a waiting task restores its exact wait through two recorded transitions', async ({
  page,
  request,
}) => {
  const task = await createTask(request, { links: [{ key: prKey, kind: 'pull-request' }] });
  await open(page, task.threadId);
  await page.getByRole('button', { name: 'Mark as waiting', exact: true }).click();
  await page.getByLabel('Waiting for', { exact: true }).fill('Human PR review');
  await page.getByRole('combobox', { name: 'Linked PR review (optional)', exact: true }).selectOption(prKey);
  await page.getByRole('button', { name: 'Wait', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Marked as waiting' })).toBeVisible();
  const waiting = (await detail(request, task.threadId)).row.thread;
  await endFollowUp(page);
  await page.getByRole('button', { name: 'End anyway', exact: true }).click();
  const endedToast = workToast(page, 'Follow-up ended');
  await expect(endedToast).toBeVisible();
  const ended = (await detail(request, task.threadId)).row.thread;
  await endedToast.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up restored' })).toBeVisible();
  await expect(page.locator('[data-follow-state="waiting"]')).toBeVisible();
  const restored = await detail(request, task.threadId);
  expect(restored.row.thread).toMatchObject({
    followState: 'waiting',
    followRevision: ended.followRevision + 2,
    waitingFor: waiting.waitingFor,
    waitingOn: waiting.waitingOn,
  });
  expect(
    restored.events
      .filter((event) => event.kind === 'follow-state')
      .slice(-2)
      .map((event) => event.toState),
  ).toEqual(['following', 'waiting']);
});

test('a waiting task can Resume following and Undo restores its wait expectation', async ({ page, request }) => {
  const task = await createTask(request, { links: [{ key: prKey, kind: 'pull-request' }] });
  await open(page, task.threadId);
  await page.getByRole('button', { name: 'Mark as waiting', exact: true }).click();
  await page.getByLabel('Waiting for', { exact: true }).fill('The requested review');
  await page.getByRole('combobox', { name: 'Linked PR review (optional)', exact: true }).selectOption(prKey);
  await page.getByRole('button', { name: 'Wait', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Marked as waiting' })).toBeVisible();
  const waiting = (await detail(request, task.threadId)).row.thread;
  await expect(page.getByRole('button', { name: 'End follow-up', exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Resume following', exact: true }).click();
  const resumedToast = workToast(page, 'Following resumed');
  await expect(resumedToast).toBeVisible();
  await expect(page.locator('[data-follow-state="following"]')).toBeVisible();
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({
    followState: 'following',
    followRevision: waiting.followRevision + 1,
    waitingFor: null,
    waitingOn: null,
  });
  await resumedToast.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up restored' })).toBeVisible();
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({
    followState: 'waiting',
    followRevision: waiting.followRevision + 2,
    waitingFor: waiting.waitingFor,
    waitingOn: waiting.waitingOn,
  });
});

test('Undo of Reopen restores the original closure reason and acknowledgements after a later note', async ({
  page,
  request,
}) => {
  const task = await createTask(request, { intent: 'change', links: [{ key: prKey, kind: 'pull-request' }] });
  await open(page, task.threadId);
  await endFollowUp(page);
  const reason = 'Payments team owns the remaining review';
  await page.getByLabel('Reason (optional)').fill(reason);
  await page.getByRole('button', { name: 'End anyway', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up ended' })).toBeVisible();
  const ended = await detail(request, task.threadId);
  const closure = ended.events.findLast((event) => event.kind === 'follow-state' && event.toState === 'done');
  expect(closure?.acknowledgedRemainders.length).toBeGreaterThan(0);
  await page.locator('summary').filter({ hasText: 'Resume note, if needed' }).click();
  await page.getByLabel('Resume note', { exact: true }).fill('Contact the payments team for any new evidence.');
  await page.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Resume note saved' })).toBeVisible();
  expect((await detail(request, task.threadId)).events.at(-1)?.kind).toBe('note');
  await page.getByRole('button', { name: 'Reopen', exact: true }).first().click();
  const reopenedToast = workToast(page, 'Follow-up reopened');
  await expect(reopenedToast).toBeVisible();
  await reopenedToast.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up restored' })).toBeVisible();
  const restored = await detail(request, task.threadId);
  expect(restored.row.thread).toMatchObject({
    followState: 'done',
    doneReason: reason,
    followRevision: ended.row.thread.followRevision + 2,
  });
  expect(
    restored.events.findLast((event) => event.kind === 'follow-state' && event.toState === 'done')
      ?.acknowledgedRemainders,
  ).toEqual(closure?.acknowledgedRemainders);
});

test('a task exists for a PR with zero sessions and keeps a dated GitHub marker', async ({ page }) => {
  await open(page);
  await expect(row(page, ids.review)).toContainText('0 linked sessions');
  await expect(
    row(page, ids.review).getByRole('link', { name: 'PR #1492 (opens in a new tab)', exact: true }),
  ).toHaveAttribute('href', 'https://github.example/synthetic/example-shop/pull/1492');
  await row(page, ids.review).getByRole('link', { name: 'Check cart rounding' }).first().click();
  await expect(page.getByText('0 linked sessions · one task', { exact: true })).toBeVisible();
  await page.locator('summary').filter({ hasText: 'GITHUB' }).click();
  await expect(
    page.getByRole('link', { name: 'Open PR #1492 on GitHub (opens in a new tab)', exact: true }),
  ).toHaveAttribute('href', 'https://github.example/synthetic/example-shop/pull/1492');
  await expect(page.getByText('An agent review is not a human approval.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sessions', exact: true }).click();
  await expect(
    page.getByText('No linked sessions. A task can exist without a local session.', { exact: true }),
  ).toBeVisible();
});

test('a task that does not exist says so instead of reading forever', async ({ page }) => {
  // A well-formed identifier no task carries: the server answers it, with nothing.
  await open(page, '12000000-0000-4000-8000-0000000000ff');
  await expect(page.getByRole('heading', { level: 1, name: 'Task not found', exact: true })).toBeVisible();
  await expect(page.getByText('This task could not be found.', { exact: true })).toBeVisible();
  await expect(page.getByText('Reading this task…')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '← Work', exact: true })).toBeVisible();
  await assertAxe(page);
});

test('a failed task read names its cause, and its Retry keeps focus until the task answers', async ({ page }) => {
  await open(page);
  let failing = true;
  let releaseRetry: (() => void) | undefined;
  const retryHeld = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  await page.route('**/rpc/workThreads/detail', async (route) => {
    if (failing) {
      failing = false;
      // The procedure's defined error, as the server answers a store it cannot read.
      await route.fulfill({
        body: encodeRpcResponseBody({
          code: 'Unavailable',
          data: {},
          defined: true,
          message: 'Tasks could not be read from the usage store.',
          status: 500,
        }),
        contentType: 'application/json',
        headers: { 'x-ai-usage-expected-error': 'shell-route' },
        status: 500,
      });
      return;
    }
    await retryHeld;
    await route.continue();
  });
  await row(page, ids.analysis).locator(':is(.wt-task-title, .wt-row-title)').first().click();
  const detailPane = pane(page);
  await expect(detailPane.getByRole('heading', { level: 2, name: 'Task unavailable', exact: true })).toBeVisible();
  await expect(detailPane.getByRole('alert')).toContainText('Tasks could not be read from the usage store.');
  // Not exact: the same button reads "Retrying…" while the read is asked again.
  const retry = detailPane.getByRole('region', { name: 'This task' }).getByRole('button', { name: 'Retry' });
  await retry.focus();
  await page.keyboard.press('Enter');
  // While the read is asked again, the failure, its region and the focused Retry stay.
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();
  await expect(detailPane.getByRole('alert')).toContainText('Tasks could not be read from the usage store.');
  releaseRetry?.();
  await expect(detailPane.getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
  await expect(alertsOutsideToast(detailPane)).toHaveCount(0);
});

const detailUnavailable = (message: string) => ({
  body: encodeRpcResponseBody({ code: 'Unavailable', data: {}, defined: true, message, status: 500 }),
  contentType: 'application/json',
  headers: { 'x-ai-usage-expected-error': 'shell-route' },
  status: 500,
});

test('a failed task Retry says nothing while it runs, then exactly once what it settled on', async ({ page }) => {
  await open(page);
  const unreadable = 'Tasks could not be read from the usage store.';
  let answer: 'answer' | 'fail' = 'fail';
  let first = true;
  let held: Promise<void> = Promise.resolve();
  let release: (() => void) | undefined;
  let requested: (() => void) | undefined;
  await page.route('**/rpc/workThreads/detail', async (route) => {
    if (first) {
      first = false;
      await route.fulfill(detailUnavailable(unreadable));
      return;
    }
    requested?.();
    await held;
    if (answer === 'fail') {
      await route.fulfill(detailUnavailable(unreadable));
      return;
    }
    await route.continue();
  });
  await row(page, ids.analysis).locator(':is(.wt-task-title, .wt-row-title)').first().click();
  const failure = pane(page).locator('[data-work-read-failure]');
  const alert = failure.getByRole('alert');
  await expect(alert).toContainText(unreadable);
  const refused = (await alert.textContent())?.trim() ?? '';
  const refusedAgain = `${refused} Retry failed.`;
  await failure.evaluate((element) => element.setAttribute('data-test-mounted', 'before-retry'));

  // A reader of a live region is given its text whenever it changes while it is not busy (the region or
  // an ancestor), and once more when it stops being busy; the region leaving the page ends what it says.
  await alert.evaluate((element) => {
    const announced: string[] = [];
    Reflect.set(globalThis, '__workRetryAnnounced', announced);
    const busyNow = (): boolean => element.closest('[aria-busy="true"]') !== null;
    const textOf = (): string => element.textContent?.trim() ?? '';
    let lastBusy = busyNow();
    let lastText = textOf();
    announced.push(lastText);
    const observer = new MutationObserver(() => {
      if (!element.isConnected) {
        announced.push('gone');
        observer.disconnect();
        return;
      }
      const busy = busyNow();
      const text = textOf();
      if (!busy && (lastBusy || text !== lastText)) {
        announced.push(text);
      }
      lastBusy = busy;
      lastText = text;
    });
    observer.observe(document.body, { attributes: true, characterData: true, childList: true, subtree: true });
  });
  const announced = (): Promise<unknown> => page.evaluate(() => Reflect.get(globalThis, '__workRetryAnnounced'));
  // Not exact: the same button reads "Retrying…" while the read is asked again.
  const retry = failure.getByRole('region', { name: 'This task' }).getByRole('button', { name: 'Retry' });
  await retry.focus();

  const steps = [
    { answer: 'fail', settled: [refused, refusedAgain] },
    { answer: 'fail', settled: [refused, refusedAgain, refusedAgain] },
    { answer: 'answer', settled: [refused, refusedAgain, refusedAgain, 'gone'] },
  ] as const;
  for (const [index, step] of steps.entries()) {
    answer = step.answer;
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked = new Promise<void>((resolve) => {
      requested = resolve;
    });
    await page.keyboard.press('Enter');
    await asked;
    // Held open: the same region, focus on its busy Retry, and nothing new given to the reader.
    await expect(retry, `Retry ${index + 1} held`).toHaveAttribute('aria-disabled', 'true');
    await expect(retry).toBeFocused();
    await expect(failure).toHaveAttribute('data-test-mounted', 'before-retry');
    expect(await announced(), `Retry ${index + 1} held`).toEqual(step.settled.slice(0, -1));
    release?.();
    if (step.answer === 'fail') {
      await expect(retry, `Retry ${index + 1} settled`).toHaveAttribute('aria-disabled', 'false');
      await expect(alert).toHaveText(refusedAgain);
      await expect(retry).toBeFocused();
      await expect(failure).toHaveAttribute('data-test-mounted', 'before-retry');
    } else {
      await expect(failure).toHaveCount(0);
    }
    // Settled: exactly one more thing given to the reader, the state this Retry ended in.
    await expect.poll(announced, { message: `Retry ${index + 1} settled` }).toEqual(step.settled);
  }
  await expect(pane(page).getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
});

test("one task's failed read is not shown while another task is read", async ({ page }) => {
  await open(page);
  let failing = true;
  let releaseNext: (() => void) | undefined;
  const nextHeld = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  await page.route('**/rpc/workThreads/detail', async (route) => {
    if (failing) {
      failing = false;
      await route.fulfill(detailUnavailable('Tasks could not be read from the usage store.'));
      return;
    }
    await nextHeld;
    await route.continue();
  });
  await row(page, ids.analysis).locator(':is(.wt-task-title, .wt-row-title)').first().click();
  const detailPane = pane(page);
  await expect(detailPane.getByRole('alert')).toContainText('Tasks could not be read from the usage store.');
  await row(page, ids.payments).locator(':is(.wt-task-title, .wt-row-title)').first().click();
  // The other task is being read: the first task's failure and its Retry are not its own.
  await expect(detailPane.getByText('Reading this task…', { exact: true })).toBeVisible();
  await expect(detailPane.getByRole('heading', { name: 'Task unavailable', exact: true })).toHaveCount(0);
  await expect(detailPane.locator('[data-work-read-failure]')).toHaveCount(0);
  releaseNext?.();
  await expect(detailPane.getByRole('heading', { name: 'Prevent duplicate payments' })).toBeVisible();
});

test('a task whose refresh fails keeps its last answer and says it may be out of date, with a Retry', async ({
  page,
}) => {
  await page.clock.install();
  await open(page, ids.analysis);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
  let failing = true;
  await page.route('**/rpc/workThreads/detail', async (route) => {
    if (failing) {
      await route.fulfill(detailUnavailable('Tasks could not be read from the usage store.'));
      return;
    }
    await route.continue();
  });
  // The collection-facts policy asks the task again once a minute.
  await page.clock.fastForward('01:05');
  const failure = main.locator('[data-work-read-failure]');
  await expect(failure.getByRole('alert')).toContainText('Tasks could not be read from the usage store.');
  await expect(failure.getByRole('alert')).toContainText('may be out of date');
  await expect(main.getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
  failing = false;
  const retry = failure.getByRole('region', { name: 'This task' }).getByRole('button', { name: 'Retry' });
  await retry.click();
  await expect(main.locator('[data-work-read-failure]')).toHaveCount(0);
  await expect(main.getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
});

test("one search's failed task list is not shown while another search is read", async ({ page }) => {
  await open(page);
  let releaseNext: (() => void) | undefined;
  const nextHeld = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  await page.route('**/rpc/workThreads/list', async (route) => {
    const input = decodeRpcResponseBody(route.request().postData() ?? '{}');
    const search = typeof input === 'object' && input !== null && 'search' in input ? input.search : null;
    if (search === 'refused search') {
      await route.fulfill(detailUnavailable('Tasks could not be read from the usage store.'));
      return;
    }
    if (search === 'payment') {
      await nextHeld;
    }
    await route.continue();
  });
  const main = page.getByRole('main');
  const searchbox = page.getByRole('searchbox', { name: 'Search tasks' });
  await searchbox.fill('refused search');
  const failure = main.locator('[data-work-read-failure]');
  await expect(failure.getByRole('alert')).toContainText('Tasks could not be read from the usage store.');
  await searchbox.fill('payment');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('payment');
  // The other search is being read: the first search's failure and its Retry are not its own.
  await expect(failure).toHaveCount(0);
  releaseNext?.();
  await expect(row(page, ids.payments)).toHaveCount(1);
  await expect(failure).toHaveCount(0);
});

test('source availability stays on one quiet line until its details are opened with the keyboard', async ({ page }) => {
  await open(page);
  const availability = page.locator('details[aria-label="Source availability"]');
  const summary = availability.locator('summary');
  await expect(summary).toContainText('Jira disabled');
  await expect(availability).not.toHaveAttribute('open');
  const diagnostics = availability.getByText('Unavailable or older evidence does not establish that nothing is left.', {
    exact: true,
  });
  await expect(diagnostics).not.toBeVisible();
  const bounds = await summary.boundingBox();
  expect(bounds?.height).toBeLessThanOrEqual(28);
  const filterBounds = await page.getByRole('combobox', { name: 'Project', exact: true }).boundingBox();
  expect(bounds?.y).toBeGreaterThan(filterBounds?.y ?? 0);
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(diagnostics).toBeVisible();
  await expect(availability).toContainText('Jira collection is disabled');
  await page.keyboard.press('Enter');
  await expect(diagnostics).not.toBeVisible();
});

test('task availability only names linked sources while My work retains global availability', async ({ page }) => {
  await open(page, ids.review);
  await expect(page.getByRole('heading', { name: 'Check cart rounding', exact: true })).toBeVisible();
  await expect(page.locator('details[aria-label="Source availability"]')).toHaveCount(0);
  await page.getByRole('link', { name: '← Work', exact: true }).click();
  await expect(page.locator('details[aria-label="Source availability"] summary')).toContainText('Jira disabled');
  // A plain click opens the task beside the list: each keeps its own availability line.
  await row(page, ids.payments).getByRole('link', { name: 'Prevent duplicate payments', exact: true }).click();
  await expect(page.locator('details[aria-label="Source availability"]')).toHaveCount(2);
  const availability = pane(page).locator('details[aria-label="Source availability"]');
  await expect(availability.locator('summary')).toContainText('Jira disabled');
  await availability.locator('summary').click();
  await expect(availability).toContainText('Jira collection is disabled');
  await open(page, ids.analysis);
  await expect(page.locator('details[aria-label="Source availability"]')).toHaveCount(0);
});

test('a long desktop task heading keeps its full title in about two lines at a smaller display size', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await open(page, ids.payments);
  const normalSize = await page
    .locator('.wt-task-head h1')
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
  const longTitle = (await detail(request, ids.longTitle)).row.thread.title;
  await open(page, ids.longTitle);
  const heading = page.getByRole('heading', { level: 1, name: longTitle, exact: true });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveAttribute('data-title-length', 'long');
  const layout = await heading.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      fontSize: Number.parseFloat(style.fontSize),
      lines: element.getBoundingClientRect().height / Number.parseFloat(style.lineHeight),
      fits: element.scrollHeight <= element.clientHeight + 1,
      clamp: style.webkitLineClamp,
    };
  });
  expect(layout.fontSize).toBeLessThan(normalSize);
  expect(layout.lines).toBeLessThanOrEqual(2.2);
  expect(layout.fits).toBe(true);
  expect(['none', ''].includes(layout.clamp)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a mixed day shows both chips and lists dated marks before opening the task', async ({ page }) => {
  await open(page);
  const task = row(page, ids.payments);
  const day = task.locator('.wt-day-button:has(.wt-milestone):has([data-harness])').first();
  // The provider mark replaces letter glyphs that read like "CI" next to check states.
  await expect(day.locator('[data-harness="claude"] svg')).toBeVisible();
  await expect(day.locator('.wt-milestone[data-milestone="pull-request-opened"]')).toBeVisible();
  await expect(day).toHaveAccessibleName(PR_OPENED_DAY_PATTERN);
  await day.focus();
  await page.keyboard.press('Enter');
  await expect(day).toHaveAttribute('aria-expanded', 'true');
  const marks = task.getByRole('region', { name: 'Activity on 2026-10-19', exact: true });
  await expect(marks.getByText(TIMED_SESSION_MARK)).toBeVisible();
  await expect(marks).toContainText('PR #1487 opened');
  await marks.getByRole('button', { name: 'Close day activity', exact: true }).click();
  await expect(day).toBeFocused();
  await day.click();
  await marks.getByRole('link', { name: 'Open task for this day →', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Prevent duplicate payments', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('day')).toBe('2026-10-19');
});

test('a task lane shows its pull request milestones up to the merge without opening a day', async ({ page }) => {
  await open(page);
  const lane = row(page, ids.uploads).locator('.wt-lane');
  expect(
    await lane.locator('.wt-milestone').evaluateAll((marks) => marks.map((mark) => mark.dataset.milestone)),
  ).toEqual([
    'pull-request-opened',
    'pull-request-ready',
    'pull-request-changes-requested',
    'pull-request-approved',
    'pull-request-merged',
  ]);
  await expect(lane.locator('.wt-day-button:has([data-milestone="pull-request-merged"])')).toHaveAccessibleName(
    MERGED_DAY_PATTERN,
  );
  // The milestones sit on one track that ends at the merge, below the sessions.
  await expect(lane.locator('.wt-pr-line[data-end="merged"]')).toHaveCount(1);
  await expect(lane.locator('.wt-pr-tail')).toHaveCount(0);
  await expect(lane.locator('.wt-pr-tag')).toHaveText('PR #1479');
});

test('episode durations and PR fact events use their own evidence dates', async ({ page }) => {
  await openJournal(page, ids.payments);
  const episode = page.locator('[data-session-key="session:fixture-machine/claude/payment-approaches"]');
  await expect(episode.locator('.wt-duration')).toContainText('14m');
  await expect(episode).toContainText('over 3 days');
  await episode.getByRole('button', { name: 'Compare retry approaches' }).click();
  await expect(episode).toContainText("14m recorded for this episode · not the task's lifetime");
  await expect(episode).toContainText('first to last activity, pauses included');
  await expect(page.locator('.wt-reason h2')).toHaveText('Address 2 review threads on #1487');
  await openJournal(page, ids.unknownDuration);
  await expect(page.locator('.wt-duration')).toHaveCount(0);
  await page.locator('.wt-session-button').first().click();
  await expect(page.locator('.wt-inspector')).toContainText('Duration not recorded');
  await openJournal(page, ids.mergedPr);
  await expect(page.locator('.wt-id')).toContainText('Since Oct 20');
  await expect(page.locator('.wt-fact-event strong')).toHaveText(['PR #1502 merged', 'PR #1502 opened']);
  await expect(page.locator('.wt-fact-event .wt-event-source')).toHaveText(['GitHub', 'GitHub']);
  await expect(page.getByText('Task created', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Source linked', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sessions', exact: true }).click();
  await expect(page.locator('.wt-fact-event')).toHaveCount(0);
});

test('delegation groups reveal five children at a time without losing keyboard focus', async ({ page }) => {
  await openJournal(page, ids.longTitle);
  const parent = page.locator('[data-session-key="session:fixture-machine/claude/ownership-design"]');
  const children = parent.locator(':scope > .wt-children > .wt-episode');
  const toggle = parent.locator(':scope > .wt-delegations');
  const all = page.getByRole('checkbox', { name: 'Expand all delegations', exact: true });
  const handoff = page.locator('[data-session-key="session:fixture-machine/claude/ownership-check"]');
  const handoffChildren = handoff.locator(':scope > .wt-children > .wt-episode');
  await expect(all).not.toBeChecked();
  await expect(children).toHaveCount(0);
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(children).toHaveCount(5);
  await expect(children.last()).toContainText('Review ownership scenario 5');
  const more = parent.getByRole('button', { name: 'Show 12 more delegated sessions', exact: true });
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(children).toHaveCount(17);
  const fewer = parent.getByRole('button', { name: 'Show fewer delegated sessions', exact: true });
  await expect(fewer).toBeFocused();
  await expect(fewer).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Space');
  await expect(children).toHaveCount(5);
  await expect(more).toBeFocused();
  await toggle.click();
  await expect(children).toHaveCount(0);

  await all.check();
  await expect(children).toHaveCount(5);
  await expect(handoffChildren).toHaveCount(1);
  await expect(more).toBeVisible();
  await all.uncheck();
  await expect(children).toHaveCount(0);
  await expect(handoffChildren).toHaveCount(0);
});

test('overnight episodes name the next day in both the row and the inspector', async ({ page }) => {
  await openJournal(page, ids.longTitle);
  const episode = page.locator('[data-session-key="session:fixture-machine/claude/ownership-check"]');
  await expect(episode.locator(':scope > .wt-session-button')).toContainText('22:06–02:19 +1d');
  await episode.locator(':scope > .wt-session-button').click();
  const range = episode.locator('.wt-inspector .wt-context > div').filter({ hasText: 'Activity range' });
  await expect(range.locator('dd')).toHaveText('22:06–02:19 +1d');
  await expect(episode).toContainText('first to last activity, pauses included');
});

test('ready-to-merge tasks show the merge-state evidence on the GitHub summary', async ({ page }) => {
  await open(page, ids.longTitle);
  await expect(page.locator('.wt-reason h2')).toHaveText('Merge #1501');
  const github = page.locator('summary').filter({ hasText: 'GITHUB' });
  await expect(github).toContainText('Mergeable');
  await expect(github).toContainText('Checks success');
  await expect(github).toContainText('0 review threads open');
});

test('links a recent served session of the project, detaches it, and can undo the detach', async ({
  page,
  request,
}) => {
  const task = await createTask(request, { projectLabel: 'ai-usage' });
  await openJournal(page, task.threadId);
  await page.getByRole('button', { name: 'Link an earlier session', exact: true }).click();
  const picker = page.getByRole('region', { name: 'Link an earlier session', exact: true });
  await expect(picker.getByRole('heading', { name: 'Recent sessions · ai-usage', exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'Link Build report UI', exact: true }).click();
  await expect(page.getByText('1 linked session · $0.42 API value · one task', { exact: true })).toBeVisible();
  const linkedEvent = page.locator('.wt-event').filter({ hasText: 'Source linked' });
  await expect(linkedEvent).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Link changes', exact: true }).check();
  await expect(linkedEvent.getByText('Build report UI · Codex', { exact: true })).toHaveAttribute(
    'title',
    'session:fixture-machine/codex/campaign-root',
  );
  await expect(linkedEvent).not.toContainText('session:fixture-machine/codex/campaign-root');
  const linked = await detail(request, task.threadId);
  expect(linked.episodes.map((entry) => entry.sourceSessionId)).toContain('campaign-root');
  const episode = page.locator('[data-session-key="session:fixture-machine/codex/campaign-root"]');
  await episode.getByRole('button', { name: 'Build report UI' }).click();
  await expect(episode.getByText("codex resume 'campaign-root'", { exact: true })).toBeVisible();
  await episode.getByRole('button', { name: 'Detach session', exact: true }).click();
  await expect(page.getByText('0 linked sessions · one task', { exact: true })).toBeVisible();
  const detachedEvent = page.locator('.wt-event').filter({ hasText: 'Source detached' });
  await expect(detachedEvent.getByText('a session (no longer readable)', { exact: true })).toHaveAttribute(
    'title',
    'session:fixture-machine/codex/campaign-root',
  );
  await expect(detachedEvent).not.toContainText('session:fixture-machine/codex/campaign-root');
  const detached = await detail(request, task.threadId);
  expect(detached.detachedLinks).toHaveLength(1);
  expect(detached.events.at(-1)?.kind).toBe('link-detached');
  await workToast(page, 'Session detached').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('1 linked session · $0.42 API value · one task', { exact: true })).toBeVisible();
  expect((await detail(request, task.threadId)).detachedLinks).toHaveLength(1);
});

test('a second tab receives a revision conflict and reloads without overwriting the first tab', async ({
  page,
  context,
  request,
}) => {
  const task = await createTask(request);
  const other = await context.newPage();
  await open(page, task.threadId);
  await open(other, task.threadId);
  await other.getByRole('button', { name: 'Mark as waiting', exact: true }).click();
  await other.getByLabel('Waiting for', { exact: true }).fill('A product decision');
  await endFollowUp(page);
  await expect(page.locator('[data-follow-state="done"]')).toBeVisible();
  const conflicted = other.waitForResponse((candidate) => new URL(candidate.url()).pathname === commandPath);
  await other.getByRole('button', { name: 'Wait', exact: true }).click();
  const response = await conflicted;
  expect(parseWorkThreadsCommandOutput(decodeRpcResponseBody(await response.text()))).toMatchObject({
    ok: false,
    failure: 'revision-conflict',
    currentRevision: 2,
  });
  await expect(alertsOutsideToast(other)).toContainText('This task changed in another tab — reloaded');
  await expect(other.locator('[data-follow-state="done"]')).toBeVisible();
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({ followRevision: 2, followState: 'done' });
  await other.close();
});

test('searches PR and session titles and preserves filters through task navigation', async ({ page }) => {
  await open(page);
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('1487');
  await expect(row(page, ids.payments)).toBeVisible();
  await expect(row(page, ids.payments)).toContainText('4 linked sessions · 1 delegated');
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('Compare retry approaches');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('Compare retry approaches');
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('Example shop');
  await expect(row(page, ids.payments)).toBeVisible();
  const listUrl = page.url();
  // A plain click shows the task beside the list, which keeps its filters; the full page is one link away.
  await row(page, ids.payments).getByRole('link', { name: 'Prevent duplicate payments' }).first().click();
  await expect(
    pane(page).getByRole('heading', { level: 2, name: 'Prevent duplicate payments', exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get('detail')).toBe('side');
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('Compare retry approaches');
  await pane(page).getByRole('link', { name: 'Open full page', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Prevent duplicate payments', exact: true })).toBeVisible();
  await expect(pane(page)).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('detail')).toBe(false);
  await expect(
    page.getByText(
      '4 linked sessions · 1 delegated · $1.68 API value · 1 of 5 sessions without token counters · one task',
      { exact: true },
    ),
  ).toBeVisible();
  // The sessions are a cascade by default; the journal is one press away and names itself in the URL.
  const history = page.locator('.wt-journal');
  await expect(history).toHaveAttribute('data-history-layout', 'cascade');
  await expect(
    history.locator('[role="treeitem"][data-session-key="session:fixture-machine/claude/payment-approaches"]'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cascade', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Journal', exact: true }).click();
  await expect(history).toHaveAttribute('data-history-layout', 'journal');
  expect(new URL(page.url()).searchParams.get('history')).toBe('journal');
  await expect(history.locator('[role="treeitem"]')).toHaveCount(0);
  await page.getByRole('button', { name: '+ 1 delegated session', exact: true }).click();
  await expect(page.getByRole('button', { name: '− 1 delegated session', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Check the retry invariant' })).toBeVisible();
  await page.getByRole('link', { name: '← Work', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('Compare retry approaches');
  await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue('Example shop');
  expect(new URL(page.url()).searchParams.get('q')).toBe(new URL(listUrl).searchParams.get('q'));
  expect(new URL(page.url()).searchParams.get('project')).toBe('Example shop');
});

test('keyboard path opens a task, ends follow-up, and operates the tablist', async ({ page, request }) => {
  const task = await createTask(request);
  await open(page);
  const search = page.getByRole('searchbox', { name: 'Search tasks' });
  await search.fill(task.title);
  const taskLink = row(page, task.threadId)
    .getByRole('link', { name: new RegExp(task.title) })
    .first();
  await taskLink.focus();
  await expect(taskLink).toBeFocused();
  // Enter shows the task beside the list; its full page is reached from the pane, still by keyboard.
  await page.keyboard.press('Enter');
  const full = pane(page).getByRole('link', { name: 'Open full page', exact: true });
  await full.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: task.title, exact: true })).toBeVisible();
  const end = page.getByRole('button', { name: 'End follow-up', exact: true }).first();
  await end.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-follow-state="done"]')).toBeVisible();
  const back = page.getByRole('link', { name: '← Work', exact: true });
  await back.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('tab', { name: FOLLOWING_TAB }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: DONE_TAB })).toBeFocused();
  await expect(page.getByRole('tab', { name: DONE_TAB })).toHaveAttribute('aria-selected', 'true');
  await expect(row(page, task.threadId)).toBeVisible();
});

test('wait records its linked PR expectation and resume note survives reload', async ({ page, request }) => {
  const task = await createTask(request, { links: [{ key: prKey, kind: 'pull-request' }] });
  await open(page, task.threadId);
  await page.getByRole('button', { name: 'Mark as waiting', exact: true }).click();
  await page.getByLabel('Waiting for', { exact: true }).fill('Human PR review');
  await page.getByRole('combobox', { name: 'Linked PR review (optional)', exact: true }).selectOption(prKey);
  await page.getByRole('button', { name: 'Wait', exact: true }).click();
  await expect(page.locator('[data-follow-state="waiting"]')).toBeVisible();
  expect((await detail(request, task.threadId)).row.thread.waitingOn).toMatchObject({
    kind: 'pull-request-review',
    linkKey: prKey,
  });
  await page.locator('summary').filter({ hasText: 'Resume note, if needed' }).click();
  await page.getByLabel('Resume note', { exact: true }).fill('Check the review response before continuing.');
  await page.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Resume note saved' })).toBeVisible();
  await page.reload();
  await hydrated(page);
  await page.locator('summary').filter({ hasText: 'Resume note, if needed' }).click();
  await expect(page.getByLabel('Resume note', { exact: true })).toHaveValue(
    'Check the review response before continuing.',
  );
});

test('session intake creates a task through the inline form and opens its linked episode', async ({
  page,
  request,
}) => {
  await page.goto('/work/sessions');
  await expect(page.locator('main[data-route-shell="work"][data-work-hydrated="true"]')).toBeVisible({
    timeout: 15_000,
  });
  const served = page.locator('details[data-work-served-roots]');
  await served.locator('> summary').click();
  const session = served.locator('[data-work-session]').filter({
    has: page.getByRole('heading', { name: 'Build report UI', exact: true }),
  });
  await session.getByRole('button', { name: 'Follow as a task', exact: true }).click();
  await expect(session.getByLabel('Task title', { exact: true })).toHaveValue('Build report UI');
  const title = `Intake analysis ${crypto.randomUUID().slice(0, 8)}`;
  await session.getByLabel('Task title', { exact: true }).fill(title);
  await session.getByRole('combobox', { name: 'Intent', exact: true }).selectOption('analysis');
  const createdResponse = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === commandPath);
  await session.getByRole('button', { name: 'Create task', exact: true }).click();
  const response = await createdResponse;
  expect(response.status()).toBe(200);
  const created = parseWorkThreadsCommandOutput(decodeRpcResponseBody(await response.text()));
  if (!created.ok || created.threadId === null) {
    throw new Error(created.ok ? 'Task creation answered without its task.' : created.message);
  }
  await expect(session.getByRole('status')).toContainText('Task created.');
  await session.getByRole('link', { name: 'Open task', exact: true }).click();
  await hydrated(page);
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('task')).toBe(created.threadId);
  await expect(page.getByText('1 linked session · $0.42 API value · one task', { exact: true })).toBeVisible();
  await expect(page.locator('[data-session-key="session:fixture-machine/codex/campaign-root"]')).toContainText(
    'Build report UI',
  );
  const saved = await detail(request, created.threadId);
  expect(saved.row.thread).toMatchObject({
    title,
    intent: 'analysis',
    projectLabel: 'ai-usage',
    followState: 'following',
  });
  expect(saved.row.links).toHaveLength(1);
  expect(saved.row.links[0]).toMatchObject({
    key: 'session:fixture-machine/codex/campaign-root',
    kind: 'session',
    detachedAt: null,
  });
  expect(saved.episodes[0]?.sourceSessionId).toBe('campaign-root');
});

for (const width of [1440, 1024, 768, 375]) {
  test(`list and task layouts are accessible without overflow at ${width} px wide`, async ({
    page,
    request,
  }, testInfo) => {
    const longTitle = (await detail(request, ids.longTitle)).row.thread.title;
    await page.setViewportSize({ width, height: 1000 });
    await open(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const taskLink = row(page, ids.longTitle).getByRole('link', { name: longTitle, exact: true });
    await expect(taskLink).toHaveAttribute('title', longTitle);
    expect(await taskLink.locator('strong').evaluate((element) => getComputedStyle(element).webkitLineClamp)).toBe('2');
    const taskBounds = await row(page, ids.longTitle).boundingBox();
    expect(taskBounds?.height).toBeLessThanOrEqual(width > 780 ? 240 : 360);
    // The timeline scrolls inside the board, today at the right edge; the page itself never does.
    const board = page.locator('.wt-board');
    const scroll = await board.evaluate((element) => ({
      left: element.scrollLeft,
      max: element.scrollWidth - element.clientWidth,
      visible: element.clientWidth,
    }));
    expect(scroll.left).toBeGreaterThanOrEqual(scroll.max - 2);
    if (width === 375) {
      const titleBounds = await row(page, ids.longTitle).locator('.wt-task-summary').boundingBox();
      const weekControl = row(page, ids.longTitle).locator('.wt-day-button').last();
      const weekBounds = await weekControl.boundingBox();
      if (!(taskBounds && titleBounds && weekBounds)) {
        throw new Error('The mobile task title and week activity must remain visible.');
      }
      expect(titleBounds.width / scroll.visible).toBeGreaterThanOrEqual(0.48);
      expect(titleBounds.width / scroll.visible).toBeLessThanOrEqual(0.65);
      expect(weekBounds.width).toBeGreaterThanOrEqual(20);
      await expect(weekControl).toBeVisible();
    }
    await assertAxe(page);
    await page.screenshot({ path: testInfo.outputPath(`work-list-${width}.png`), fullPage: true });
    await open(page, ids.payments);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await assertAxe(page);
    await page.screenshot({ path: testInfo.outputPath(`work-task-${width}.png`), fullPage: true });
    if (width === 375) {
      // The dark scheme is scanned once, on the narrowest task page, where the loop used to end.
      await page.emulateMedia({ colorScheme: 'dark' });
      await assertAxe(page);
    }
  });
}

test('work exposes artifact links and independent states, with a global recent view and reversible chronology order', async ({
  page,
}) => {
  await open(page);
  await expect(page.getByRole('checkbox', { name: 'Group by project' })).not.toBeChecked();
  await expect(
    row(page, ids.payments).getByRole('link', { name: 'PR #1487 (opens in a new tab)', exact: true }),
  ).toHaveAttribute('href', 'https://github.example/synthetic/example-shop/pull/1487');
  await expect(
    row(page, ids.payments).getByRole('link', { name: 'SHOP-2085 (opens in a new tab)', exact: true }),
  ).toHaveAttribute('href', 'https://jira.example/browse/SHOP-2085');
  await expect(row(page, ids.payments)).toContainText('Changes requested');
  await expect(row(page, ids.payments)).toContainText('Checks pass');
  // The project leads the row; the timeline and the activity order say when, so no "Updated" line.
  await expect(row(page, ids.payments).locator('.wt-project-tag')).toHaveText('Example shop');
  await expect(row(page, ids.payments)).not.toContainText('Updated');
  await open(page, ids.payments);
  const order = page.getByRole('combobox', { name: 'Order', exact: true });
  await expect(order).toHaveValue('true');
  const times = page.locator('.wt-entry-time');
  const newest = await times.first().getAttribute('datetime');
  const oldest = await times.last().getAttribute('datetime');
  expect(newest! >= oldest!).toBe(true);
  await order.selectOption({ label: 'Oldest first' });
  await expect(times.first()).toHaveAttribute('datetime', oldest!);
});

test('assigned Jira tickets wait in a folded intake until followed or dismissed', async ({ page }) => {
  await open(page);
  const intake = page.locator('details.wt-jira-intake');
  // SHOP-2085 is assigned too, but a task already follows it.
  await expect(intake.locator('summary')).toContainText('2 tickets not followed yet');
  await intake.locator('summary').click();
  const items = intake.locator('.wt-intake-item');
  await expect(items).toHaveCount(2);
  await expect(intake).not.toContainText('SHOP-2085');
  await assertAxe(page);

  const review = items.filter({ hasText: 'SHOP-3002' });
  await review.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(intake.getByRole('status')).toContainText('SHOP-3002 dismissed');
  await expect(items).toHaveCount(1);
  await intake.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(items).toHaveCount(2);

  const todo = items.filter({ hasText: 'SHOP-3001' });
  await todo.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(items).toHaveCount(1);
  const followed = page.locator('[data-work-thread]', {
    hasText: 'Synthetic: show delivery dates on the cart summary',
  });
  await expect(followed).toContainText('SHOP-3001');
});

test('tasks of one ticket combine after a preview, undo, read as one, and separate again', async ({ page }) => {
  await open(page);
  const block = page.locator('details.wt-combine');
  await expect(block.locator('summary')).toContainText('1 ticket to combine');
  await block.locator('summary').click();
  const suggestion = block.locator('.wt-intake-item', { hasText: 'SHOP-3100' });
  await expect(suggestion).toContainText('Keeps “Webhook deliveries are lost after a timeout”');
  await expect(suggestion).toContainText('Joins · (SHOP-3100) Retry webhook deliveries with backoff · #1510');
  await assertAxe(page);

  await suggestion.getByRole('button', { name: 'Combine 2 tasks', exact: true }).click();
  await expect(block.getByRole('status')).toContainText('SHOP-3100 combined into');
  await expect(row(page, ids.webhookPullRequest)).toHaveCount(0);
  await expect(row(page, ids.webhookTicket)).toContainText('combines 2 tasks');
  await expect(row(page, ids.webhookTicket)).toContainText('PR #1510');
  await block.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(row(page, ids.webhookPullRequest)).toHaveCount(1);

  await block
    .locator('.wt-intake-item', { hasText: 'SHOP-3100' })
    .getByRole('button', { name: 'Combine 2 tasks' })
    .click();
  await expect(row(page, ids.webhookPullRequest)).toHaveCount(0);
  await open(page, ids.webhookPullRequest);
  await expect(page.getByRole('note')).toContainText('This task was combined into “Webhook deliveries are lost');
  await open(page, ids.webhookTicket);
  const banner = page.locator('.wt-combined-banner');
  await expect(banner).toContainText('Combines 2 tasks for one ticket');
  await banner.getByRole('button', { name: 'Separate', exact: true }).click();
  await expect(banner).toHaveCount(0);
  await open(page);
  await expect(row(page, ids.webhookPullRequest)).toHaveCount(1);
});

test('the timeline scrolls back with the keyboard while the task and what is left stay pinned', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await open(page);
  const board = page.getByRole('region', { name: 'Tasks and their activity timeline, scrolls back in time' });
  await board.evaluate((element) => {
    element.style.setProperty('--wt-days', '120');
  });
  const before = await board.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    return element.scrollLeft;
  });
  expect(before).toBeGreaterThan(0);
  const summary = row(page, ids.payments).locator('.wt-task-summary');
  const pinned = await summary.boundingBox();
  // Focus inside the lane, as a keyboard user reaches it; the arrows then scroll the board.
  await row(page, ids.payments).locator('.wt-day-button').last().focus();
  for (let press = 0; press < 5; press++) {
    await page.keyboard.press('ArrowLeft');
  }
  await expect.poll(() => board.evaluate((element) => element.scrollLeft)).toBeLessThan(before);
  expect((await summary.boundingBox())?.x).toBe(pinned?.x);
  await expect(row(page, ids.payments).locator('.wt-next')).toBeInViewport();
});

// A Work form sends one command at a time: from the click until the command and the reads its
// success triggers have landed, every control that sends one is disabled, so neither a pointer
// nor a keyboard can reach a second submit. These tests hold the command where the browser sends
// it, check the form while it is held, then check exactly one command was sent.
interface HeldCommands {
  readonly release: () => void;
  readonly sent: readonly WorkThreadsCommandInput[];
}
/**
 * Holds every Work command the page sends until `release`. With `answer`, the held command is
 * answered here instead of reaching the fixture: the Jira intake, the combine suggestions and the
 * session intake act on seeds that other tests of this fully parallel file read and change.
 */
const holdCommands = async (
  page: Page,
  answer?: (input: WorkThreadsCommandInput) => unknown,
): Promise<HeldCommands> => {
  const sent: WorkThreadsCommandInput[] = [];
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**${commandPath}`, async (route) => {
    const input = parseWorkThreadCommand(decodeRpcResponseBody(route.request().postData() ?? '{}'));
    if (input === null) {
      throw new Error('The page sent a Work command the contract does not accept.');
    }
    sent.push(input);
    await released;
    if (answer) {
      await route.fulfill({ body: encodeRpcResponseBody(answer(input)), contentType: 'application/json' });
    } else {
      await route.continue();
    }
  });
  return { release, sent };
};
/**
 * Each disclosure step of one `openUntil` attempt (find, open, wait for the control); well below its
 * budget, so a missing seed fails only that attempt. The page load before them keeps `open`'s own
 * waits (no navigation limit, up to 15 s for hydration).
 */
const OPEN_UNTIL_STEP_MS = 2000;
/**
 * Ends before the 30 s test timeout: `toPass` stops the wait here even inside a slow page load. An
 * exhausted wait reports the assertion of the last attempt that finished, followed by the timeout
 * line; the generic `toPass` timeout appears alone only when no attempt finished at all. So a
 * disclosure assertion at this deadline can also mean the last reload was still loading.
 */
const OPEN_UNTIL_BUDGET_MS = 20_000;
/**
 * Reloads My work until `disclosure` is on the page, opens it, and `ready` is enabled: another test
 * may hold the seed it needs for a moment. The helper bounds each disclosure step itself, so no
 * caller can leave an unbounded wait on a missing seed and turn the reload into a single test timeout.
 */
const openUntil = async (page: Page, disclosure: Locator, ready: Locator): Promise<void> => {
  const summary = disclosure.locator('summary');
  await expect(async () => {
    await open(page);
    await expect(summary, 'My work shows the disclosure this row needs').toBeVisible({ timeout: OPEN_UNTIL_STEP_MS });
    await summary.click({ timeout: OPEN_UNTIL_STEP_MS });
    await expect(ready, 'the disclosure offers the enabled control this row needs').toBeEnabled({
      timeout: OPEN_UNTIL_STEP_MS,
    });
  }).toPass({ timeout: OPEN_UNTIL_BUDGET_MS });
};

test('an action on a task keeps the pane busy until its command and the task read it triggers have landed', async ({
  page,
  request,
}) => {
  const task = await createTask(request);
  await open(page, task.threadId);
  const commands = await holdCommands(page);
  const heldReads: (() => Promise<void>)[] = [];
  let holdReads = false;
  await page.route(`**${detailPath}`, async (route) => {
    if (!holdReads) {
      await route.continue();
      return;
    }
    await new Promise<void>((resolve) => {
      heldReads.push(async () => {
        await route.continue();
        resolve();
      });
    });
  });
  // The resume note is open too: its Save note is one more control that sends a command.
  await page.locator('summary').filter({ hasText: 'Resume note, if needed' }).click();
  await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeEnabled();
  const endButtons = page.getByRole('button', { name: 'End follow-up', exact: true });
  await endButtons.first().click();
  await expect.poll(() => commands.sent.length).toBe(1);
  for (const button of await endButtons.all()) {
    await expect(button).toBeDisabled();
  }
  await expect(page.getByRole('button', { name: 'Mark as waiting', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeDisabled();
  await assertAxe(page);

  holdReads = true;
  commands.release();
  // The command has answered; the pane stays busy while the task read it triggered is held.
  await expect.poll(() => heldReads.length).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeDisabled();
  holdReads = false;
  await Promise.all(heldReads.map((continueRead) => continueRead()));

  await expect(page.getByRole('status').filter({ hasText: 'Follow-up ended' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reopen', exact: true }).first()).toBeEnabled();
  expect(commands.sent).toHaveLength(1);
  expect(commands.sent[0]).toMatchObject({ op: 'set-follow-state', threadId: task.threadId, to: 'done' });
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({ followRevision: 2, followState: 'done' });
  await assertAxe(page);
});

test('a combine suggestion keeps its buttons disabled until its one command has answered', async ({ page }) => {
  const block = page.locator('details.wt-combine');
  const suggestion = block.locator('.wt-intake-item', { hasText: 'SHOP-3100' });
  await openUntil(page, block, suggestion.getByRole('button', { name: 'Combine 2 tasks', exact: true }));
  const commands = await holdCommands(page, (input) => ({
    applied: true,
    followRevision: 2,
    ok: true,
    threadId: input.op === 'combine' ? input.threadId : ids.webhookTicket,
  }));
  await suggestion.getByRole('button', { name: 'Combine 2 tasks', exact: true }).click();
  await expect.poll(() => commands.sent.length).toBe(1);
  await expect(suggestion.getByRole('button', { name: 'Combine 2 tasks', exact: true })).toBeDisabled();
  await assertAxe(page);

  commands.release();
  await expect(block.getByRole('status')).toContainText('SHOP-3100 combined into');
  await expect(block.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  expect(commands.sent).toHaveLength(1);
  expect(commands.sent[0]).toMatchObject({ op: 'combine', threadId: ids.webhookTicket });
  await expect(block.getByRole('alert')).toHaveCount(0);
  await assertAxe(page);
});

test('the Jira intake keeps every choice disabled until the one it sent has answered', async ({ page }) => {
  const intake = page.locator('details.wt-jira-intake');
  const review = intake.locator('.wt-intake-item', { hasText: 'SHOP-3002' });
  await openUntil(page, intake, review.getByRole('button', { name: 'Dismiss', exact: true }));
  const commands = await holdCommands(page, () => ({ applied: true, followRevision: 1, ok: true, threadId: null }));
  await review.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect.poll(() => commands.sent.length).toBe(1);
  for (const button of await intake.getByRole('button', { name: 'Follow', exact: true }).all()) {
    await expect(button).toBeDisabled();
  }
  for (const button of await intake.getByRole('button', { name: 'Dismiss', exact: true }).all()) {
    await expect(button).toBeDisabled();
  }
  for (const select of await intake.getByRole('combobox').all()) {
    await expect(select).toBeDisabled();
  }
  await assertAxe(page);

  commands.release();
  await expect(intake.getByRole('status')).toContainText('SHOP-3002 dismissed');
  await expect(intake.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  expect(commands.sent).toHaveLength(1);
  const [dismissal] = commands.sent;
  expect(dismissal).toMatchObject({ dismissed: true, op: 'dismiss-intake' });
  expect(dismissal?.op === 'dismiss-intake' && dismissal.key.endsWith('/SHOP-3002')).toBe(true);
  await expect(intake.getByRole('alert')).toHaveCount(0);
  await assertAxe(page);
});

test('following a session as a task keeps its form disabled until the creation has answered', async ({ page }) => {
  await page.goto('/work/sessions');
  await expect(page.locator('main[data-route-shell="work"][data-work-hydrated="true"]')).toBeVisible({
    timeout: 15_000,
  });
  const served = page.locator('details[data-work-served-roots]');
  await served.locator('> summary').click();
  const session = served.locator('[data-work-session]').filter({
    has: page.getByRole('heading', { name: 'Build report UI', exact: true }),
  });
  await session.getByRole('button', { name: 'Follow as a task', exact: true }).click();
  const commands = await holdCommands(page, () => ({
    applied: true,
    followRevision: 1,
    ok: true,
    threadId: ids.analysis,
  }));
  await session.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect.poll(() => commands.sent.length).toBe(1);
  await expect(session.getByRole('button', { name: 'Create task', exact: true })).toBeDisabled();
  await expect(session.getByLabel('Task title', { exact: true })).toBeDisabled();
  await expect(session.getByRole('combobox', { name: 'Intent', exact: true })).toBeDisabled();
  await assertAxe(page);

  commands.release();
  await expect(session.getByRole('status')).toContainText('Task created.');
  await expect(session.getByRole('link', { name: 'Open task', exact: true })).toHaveAttribute(
    'href',
    `/work?task=${ids.analysis}`,
  );
  expect(commands.sent).toHaveLength(1);
  expect(commands.sent[0]).toMatchObject({ op: 'create', title: 'Build report UI' });
  await assertAxe(page);
});

/**
 * Aborts the first Work command the page sends, as a network that fails after the click would,
 * then forwards (or, with `answer`, answers here) every later one. Records each command sent.
 */
const failFirstCommand = async (
  page: Page,
  browserFailureGate: BrowserFailureGate,
  answer?: (input: WorkThreadsCommandInput) => unknown,
): Promise<{ readonly releaseAbort: () => void; readonly sent: readonly WorkThreadsCommandInput[] }> => {
  const sent: WorkThreadsCommandInput[] = [];
  const releaseAbort = browserFailureGate.allowRequestAbortOnce({ pathname: commandPath, resourceType: 'fetch' });
  await page.route(`**${commandPath}`, async (route) => {
    const input = parseWorkThreadCommand(decodeRpcResponseBody(route.request().postData() ?? '{}'));
    if (input === null) {
      throw new Error('The page sent a Work command the contract does not accept.');
    }
    sent.push(input);
    if (sent.length === 1) {
      await route.abort('aborted');
    } else if (answer) {
      await route.fulfill({ body: encodeRpcResponseBody(answer(input)), contentType: 'application/json' });
    } else {
      await route.continue();
    }
  });
  return { releaseAbort, sent };
};
const UNCERTAIN_TASK_COMMAND = 'The task command could not be recorded. Retry this action to check its outcome.';

test('Retry after an unanswered task action sends the same command again, and it is applied once', async ({
  browserFailureGate,
  page,
  request,
}) => {
  const task = await createTask(request);
  await open(page, task.threadId);
  const commands = await failFirstCommand(page, browserFailureGate);
  await endFollowUp(page);
  const alert = page.getByRole('alert').filter({ hasText: UNCERTAIN_TASK_COMMAND });
  await expect(alert).toBeVisible();
  await assertAxe(page);

  await alert.getByRole('button', { name: 'Retry action', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up ended' })).toBeVisible();
  expect(commands.sent).toHaveLength(2);
  expect(commands.sent[0]).toMatchObject({ op: 'set-follow-state', threadId: task.threadId, to: 'done' });
  expect(commands.sent[1]?.commandId).toBe(commands.sent[0]?.commandId);
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({ followRevision: 2, followState: 'done' });
  commands.releaseAbort();
});

test('Retry after an unanswered follow-up restore sends the same restore command again', async ({
  browserFailureGate,
  page,
  request,
}) => {
  const task = await createTask(request);
  await open(page, task.threadId);
  await endFollowUp(page);
  const ended = workToast(page, 'Follow-up ended');
  await expect(ended).toBeVisible();
  const commands = await failFirstCommand(page, browserFailureGate);
  await ended.getByRole('button', { name: 'Undo', exact: true }).click();
  const alert = page
    .getByRole('alert')
    .filter({ hasText: 'Restoring the follow-up could not be confirmed. Retry to check its outcome.' });
  await expect(alert).toBeVisible();

  await alert.getByRole('button', { name: 'Retry action', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up restored' })).toBeVisible();
  expect(commands.sent).toHaveLength(2);
  expect(commands.sent[0]).toMatchObject({ op: 'set-follow-state', threadId: task.threadId, to: 'following' });
  expect(commands.sent[1]?.commandId).toBe(commands.sent[0]?.commandId);
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({
    followRevision: 3,
    followState: 'following',
  });
  commands.releaseAbort();
});

test('Retry creation after an unanswered creation sends the same create command again', async ({
  browserFailureGate,
  page,
}) => {
  await page.goto('/work/sessions');
  await expect(page.locator('main[data-route-shell="work"][data-work-hydrated="true"]')).toBeVisible({
    timeout: 15_000,
  });
  const served = page.locator('details[data-work-served-roots]');
  await served.locator('> summary').click();
  const session = served.locator('[data-work-session]').filter({
    has: page.getByRole('heading', { name: 'Build report UI', exact: true }),
  });
  await session.getByRole('button', { name: 'Follow as a task', exact: true }).click();
  // Answered here: the session is a shared seed, and a real creation would change it for other tests.
  const commands = await failFirstCommand(page, browserFailureGate, () => ({
    applied: true,
    followRevision: 1,
    ok: true,
    threadId: ids.analysis,
  }));
  await session.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(session.getByRole('alert')).toHaveText(UNCERTAIN_TASK_COMMAND);
  await assertAxe(page);

  await session.getByRole('button', { name: 'Retry creation', exact: true }).click();
  await expect(session.getByRole('status')).toContainText('Task created.');
  expect(commands.sent).toHaveLength(2);
  expect(commands.sent[0]).toMatchObject({ op: 'create', title: 'Build report UI' });
  expect(commands.sent[1]?.commandId).toBe(commands.sent[0]?.commandId);
  commands.releaseAbort();
});

// The controls are disabled from the click on, but two click events dispatched in one task reach
// the second before the page re-renders. The form then sends nothing more and says why.
/** Clicks each control in order within one task, before the page can re-render between them. */
const clickInOneTask = async (...controls: Locator[]): Promise<void> => {
  const handles = await Promise.all(controls.map((control) => control.elementHandle()));
  await controls[0]?.page().evaluate((elements) => {
    for (const element of elements) {
      (element as HTMLElement | null)?.click();
    }
  }, handles);
};
const DETAIL_BUSY = 'Another action on this task is still being recorded.';

test('a second task action in the same task as the first says the first is still being recorded, on both of its paths', async ({
  page,
  request,
}) => {
  const task = await createTask(request);
  await open(page, task.threadId);
  const ending = await holdCommands(page);
  await clickInOneTask(
    page.getByRole('button', { name: 'End follow-up', exact: true }).first(),
    page.getByRole('button', { name: 'End follow-up', exact: true }).last(),
  );
  await expect(alertsOutsideToast(page)).toHaveText(DETAIL_BUSY);
  await expect.poll(() => ending.sent.length).toBe(1);
  await assertAxe(page);
  ending.release();
  const ended = workToast(page, 'Follow-up ended');
  await expect(ended).toBeVisible();
  await expect(page.getByText(DETAIL_BUSY, { exact: true })).toHaveCount(0);
  expect(ending.sent).toHaveLength(1);
  expect(ending.sent[0]).toMatchObject({ op: 'set-follow-state', to: 'done' });

  // The follow-up restore and a task command share the pane: one refuses the other.
  await page.unroute(`**${commandPath}`);
  const restoring = await holdCommands(page);
  await clickInOneTask(
    ended.getByRole('button', { name: 'Undo', exact: true }),
    page.getByRole('button', { name: 'Reopen', exact: true }).first(),
  );
  await expect(alertsOutsideToast(page)).toHaveText(DETAIL_BUSY);
  await expect.poll(() => restoring.sent.length).toBe(1);
  restoring.release();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up restored' })).toBeVisible();
  await expect(page.getByText(DETAIL_BUSY, { exact: true })).toHaveCount(0);
  expect(restoring.sent).toHaveLength(1);
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({
    followRevision: 3,
    followState: 'following',
  });
});

test('a follow-up restore in the same task as a pending task action says the action is still being recorded', async ({
  page,
  request,
}) => {
  const task = await createTask(request);
  await open(page, task.threadId);
  await endFollowUp(page);
  const ended = workToast(page, 'Follow-up ended');
  await expect(ended.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const reopening = await holdCommands(page);
  await clickInOneTask(
    page.getByRole('button', { name: 'Reopen', exact: true }).first(),
    ended.getByRole('button', { name: 'Undo', exact: true }),
  );
  await expect(alertsOutsideToast(page)).toHaveText(DETAIL_BUSY);
  await expect.poll(() => reopening.sent.length).toBe(1);
  await assertAxe(page);

  reopening.release();
  await expect(page.getByRole('status').filter({ hasText: 'Follow-up reopened' })).toBeVisible();
  await expect(page.getByText(DETAIL_BUSY, { exact: true })).toHaveCount(0);
  expect(reopening.sent).toHaveLength(1);
  expect(reopening.sent[0]).toMatchObject({ op: 'set-follow-state', threadId: task.threadId, to: 'following' });
  expect((await detail(request, task.threadId)).row.thread).toMatchObject({
    followRevision: 3,
    followState: 'following',
  });
});

test('a second combine click in the same task as the first says combinations are still being recorded', async ({
  page,
}) => {
  const BUSY = 'Combinations are still being recorded.';
  const block = page.locator('details.wt-combine');
  const suggestion = block.locator('.wt-intake-item', { hasText: 'SHOP-3100' });
  const combineButton = suggestion.getByRole('button', { name: 'Combine 2 tasks', exact: true });
  await openUntil(page, block, combineButton);
  const commands = await holdCommands(page, (input) => ({
    applied: true,
    followRevision: 2,
    ok: true,
    threadId: input.op === 'combine' ? input.threadId : ids.webhookTicket,
  }));
  await clickInOneTask(combineButton, combineButton);
  await expect(suggestion.getByRole('alert')).toHaveText(BUSY);
  await expect.poll(() => commands.sent.length).toBe(1);
  await assertAxe(page);

  commands.release();
  await expect(block.getByRole('status')).toContainText('SHOP-3100 combined into');
  await expect(block.getByText(BUSY, { exact: true })).toHaveCount(0);
  expect(commands.sent).toHaveLength(1);
});

test('a second Jira choice in the same task as the first says a choice is still being recorded, on that item', async ({
  page,
}) => {
  const BUSY = 'A choice is still being recorded.';
  const intake = page.locator('details.wt-jira-intake');
  const review = intake.locator('.wt-intake-item', { hasText: 'SHOP-3002' });
  await openUntil(page, intake, review.getByRole('button', { name: 'Dismiss', exact: true }));
  const commands = await holdCommands(page, () => ({ applied: true, followRevision: 1, ok: true, threadId: null }));
  await clickInOneTask(
    review.getByRole('button', { name: 'Dismiss', exact: true }),
    review.getByRole('button', { name: 'Follow', exact: true }),
  );
  await expect(review.getByRole('alert')).toHaveText(BUSY);
  await expect(intake.getByRole('alert')).toHaveCount(1);
  await expect.poll(() => commands.sent.length).toBe(1);
  await assertAxe(page);

  commands.release();
  await expect(intake.getByRole('status')).toContainText('SHOP-3002 dismissed');
  await expect(intake.getByText(BUSY, { exact: true })).toHaveCount(0);
  expect(commands.sent).toHaveLength(1);
  expect(commands.sent[0]).toMatchObject({ dismissed: true, op: 'dismiss-intake' });
});

test('a second Undo of a dismissed Jira ticket says a choice is still being recorded, on that ticket', async ({
  page,
}) => {
  const BUSY = 'A choice is still being recorded.';
  const answer = () => ({ applied: true, followRevision: 1, ok: true, threadId: null });
  const intake = page.locator('details.wt-jira-intake');
  const review = intake.locator('.wt-intake-item', { hasText: 'SHOP-3002' });
  await openUntil(page, intake, review.getByRole('button', { name: 'Dismiss', exact: true }));
  const dismissing = await holdCommands(page, answer);
  dismissing.release();
  await review.getByRole('button', { name: 'Dismiss', exact: true }).click();
  const dismissed = intake.getByRole('status').filter({ hasText: 'SHOP-3002 dismissed' });
  const undo = dismissed.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeEnabled();

  await page.unroute(`**${commandPath}`);
  const restoring = await holdCommands(page, answer);
  await clickInOneTask(undo, undo);
  await expect(dismissed).toContainText(BUSY);
  await expect(intake.getByRole('alert')).toHaveCount(0);
  await expect.poll(() => restoring.sent.length).toBe(1);
  await assertAxe(page);

  restoring.release();
  await expect(dismissed).toHaveCount(0);
  await expect(intake.getByText(BUSY)).toHaveCount(0);
  expect(restoring.sent).toHaveLength(1);
  const [restore] = restoring.sent;
  expect(restore).toMatchObject({ dismissed: false, op: 'dismiss-intake' });
  expect(restore?.op === 'dismiss-intake' && restore.key.endsWith('/SHOP-3002')).toBe(true);
});

test('a second Create task in the same task as the first says the task is still being created', async ({ page }) => {
  const BUSY = 'The task is still being created.';
  await page.goto('/work/sessions');
  await expect(page.locator('main[data-route-shell="work"][data-work-hydrated="true"]')).toBeVisible({
    timeout: 15_000,
  });
  const served = page.locator('details[data-work-served-roots]');
  await served.locator('> summary').click();
  const session = served.locator('[data-work-session]').filter({
    has: page.getByRole('heading', { name: 'Build report UI', exact: true }),
  });
  await session.getByRole('button', { name: 'Follow as a task', exact: true }).click();
  const commands = await holdCommands(page, () => ({
    applied: true,
    followRevision: 1,
    ok: true,
    threadId: ids.analysis,
  }));
  const createButton = session.getByRole('button', { name: 'Create task', exact: true });
  await clickInOneTask(createButton, createButton);
  await expect(session.getByRole('alert')).toHaveText(BUSY);
  await expect.poll(() => commands.sent.length).toBe(1);
  await assertAxe(page);

  commands.release();
  await expect(session.getByRole('status')).toContainText('Task created.');
  await expect(session.getByText(BUSY, { exact: true })).toHaveCount(0);
  expect(commands.sent).toHaveLength(1);
});

// A Retry that held focus hands it to the surface that holds what came back when its failure leaves the page;
// focus the reader moved elsewhere stays there.
test.describe('focus after a task read failure leaves', () => {
  const threadsMain = (page: Page) => page.locator('main[data-work-threads]');
  /** The first read of a task opened beside the list fails; with `hold`, the read after the release waits. */
  const failTaskBeside = async (page: Page) => {
    await open(page);
    let failing = true;
    let releaseHeld: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });
    await page.route('**/rpc/workThreads/detail', async (route) => {
      if (failing) {
        failing = false;
        await route.fulfill(detailUnavailable('Tasks could not be read from the usage store.'));
        return;
      }
      await held;
      await route.continue();
    });
    await row(page, ids.analysis).locator(':is(.wt-task-title, .wt-row-title)').first().click();
    const detailPane = pane(page);
    await expect(detailPane.getByRole('heading', { level: 2, name: 'Task unavailable', exact: true })).toBeVisible();
    const retry = detailPane.getByRole('region', { name: 'This task' }).getByRole('button', { name: 'Retry' });
    return { answer: () => releaseHeld?.(), detailPane, retry };
  };

  test('a task beside the list that answers on Retry puts focus on the task pane', async ({ page }) => {
    const { answer, detailPane, retry } = await failTaskBeside(page);
    await retry.focus();
    await page.keyboard.press('Enter');
    answer();
    await expect(detailPane.getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
    await expect(detailPane).toBeFocused();
    await assertAxe(page);
  });

  test('a task beside the list that answers on Retry leaves focus where the reader moved it meanwhile', async ({
    page,
  }) => {
    const { answer, detailPane, retry } = await failTaskBeside(page);
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    const search = page.getByRole('searchbox', { name: 'Search tasks' });
    await search.focus();
    answer();
    await expect(detailPane.getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
    await expect(search).toBeFocused();
  });

  test('a full-page task whose refresh answers on Retry puts focus on the page', async ({ page }) => {
    await page.clock.install();
    await open(page, ids.analysis);
    const main = threadsMain(page);
    await expect(main.getByRole('heading', { name: 'Understand a declined payment' })).toBeVisible();
    let failing = true;
    await page.route('**/rpc/workThreads/detail', async (route) => {
      if (failing) {
        await route.fulfill(detailUnavailable('Tasks could not be read from the usage store.'));
        return;
      }
      await route.continue();
    });
    // The collection-facts policy asks the task again once a minute.
    await page.clock.fastForward('01:05');
    const failure = main.locator('[data-work-read-failure]');
    await expect(failure.getByRole('alert')).toContainText('Tasks could not be read from the usage store.');
    failing = false;
    await failure.getByRole('region', { name: 'This task' }).getByRole('button', { name: 'Retry' }).focus();
    await page.keyboard.press('Enter');
    await expect(failure).toHaveCount(0);
    await expect(main).toBeFocused();
  });

  test('a task list that answers on Retry puts focus on the page', async ({ page }) => {
    await open(page);
    let failing = true;
    await page.route('**/rpc/workThreads/list', async (route) => {
      const input = decodeRpcResponseBody(route.request().postData() ?? '{}');
      const search = typeof input === 'object' && input !== null && 'search' in input ? input.search : null;
      if (failing && search === 'refused search') {
        await route.fulfill(detailUnavailable('Tasks could not be read from the usage store.'));
        return;
      }
      await route.continue();
    });
    await page.getByRole('searchbox', { name: 'Search tasks' }).fill('refused search');
    const main = threadsMain(page);
    const failure = main.locator('[data-work-read-failure]');
    await expect(failure.getByRole('alert')).toContainText('Tasks could not be read from the usage store.');
    failing = false;
    await failure.getByRole('region', { name: 'The task list' }).getByRole('button', { name: 'Retry' }).focus();
    await page.keyboard.press('Enter');
    await expect(failure).toHaveCount(0);
    await expect(main).toBeFocused();
  });
});

/** The ancestors that clip their overflow and cut the element, and the element itself when it cuts its own text. */
const clippedBy = (target: Locator): Promise<string[]> =>
  target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const cuts: string[] = [];
    if (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1) {
      cuts.push('itself');
    }
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') {
        continue;
      }
      const frame = parent.getBoundingClientRect();
      if (
        box.left < frame.left - 1 ||
        box.right > frame.right + 1 ||
        box.top < frame.top - 1 ||
        box.bottom > frame.bottom + 1
      ) {
        cuts.push(parent.className || parent.tagName);
      }
    }
    return cuts;
  });

test('a task shows the API value of its sessions, names those without token counters, and its marker opens from the keyboard', async ({
  page,
}) => {
  await open(page);
  // The synthetic payments task: four measured sessions and one without token counters (no readable volume).
  // Its only gap is that session, so the value is exact and the sentence names it (ADR 0118): no lower bound, no
  // marker.
  const paymentsMeta = row(page, ids.payments).locator('.wt-meta');
  await expect(paymentsMeta).toContainText(
    '4 linked sessions · 1 delegated · $1.68 API value · 1 of 5 sessions without token counters',
  );
  await expect(paymentsMeta).not.toContainText('≥');
  await expect(paymentsMeta.getByRole('button')).toHaveCount(0);
  // A measured zero beside a session without counters is a known zero, named with the same sentence.
  await expect(row(page, ids.uploads).locator('.wt-meta')).toContainText(
    '2 linked sessions · $0.00 API value · 1 of 2 sessions without token counters',
  );
  // A task with no session states no value.
  await expect(row(page, ids.review).locator('.wt-meta')).not.toContainText('API value');
  await assertAxe(page);
  for (const width of [320, 375, 768, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    await paymentsMeta.scrollIntoViewIfNeeded();
    expect({ width, cuts: await clippedBy(paymentsMeta) }).toEqual({ width, cuts: [] });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  // The same task read with bounded evidence: its value becomes a lower bound and a marker names the gap.
  await page.route('**/rpc/workThreads/detail', async (route) => {
    const response = await route.fetch();
    const output = parseWorkThreadsDetailOutput(decodeRpcResponseBody(await response.text()));
    if (output === null) {
      throw new Error('The payments task was not found.');
    }
    const bounded = { ...output, row: { ...output.row, volume: { ...output.row.volume, incomplete: true } } };
    await route.fulfill({ response, body: encodeRpcResponseBody(bounded) });
  });
  await row(page, ids.payments).locator(':is(.wt-task-title, .wt-row-title)').first().click();
  const detailPane = pane(page);
  const summary = detailPane.locator('.wt-minor-ops > span');
  await expect(summary).toContainText('≥ $1.68 API value · 1 of 5 sessions without token counters');
  const marker = summary.getByRole('button', { name: 'Sessions not read', exact: true });
  // The marker sits between the summary and the next control: one Shift+Tab from that control reaches it.
  await detailPane.getByRole('button', { name: 'Link an earlier session', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(marker).toBeFocused();
  await page.keyboard.press('Enter');
  const explanation = page.getByRole('dialog', { name: 'Sessions not read', exact: true });
  await expect(explanation).toContainText('Some sessions of this task were not reached by the read');
  await page.keyboard.press('Escape');
  await expect(explanation).toBeHidden();
  await expect(marker).toBeFocused();
  await page.keyboard.press('Space');
  await expect(explanation).toBeVisible();
  await page.keyboard.press('Escape');
  await assertAxe(page);
  for (const width of [320, 375, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    await summary.scrollIntoViewIfNeeded();
    expect({ width, cuts: await clippedBy(summary) }).toEqual({ width, cuts: [] });
  }
});
