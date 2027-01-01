import { isRecord } from '@ai-usage/report-core/datasets';
import { type APIResponse, expect, type Locator, type Page, type Response } from '@playwright/test';
import { ENGINES, type Machine } from './machine';
import { test as machineTest, quietMachineTest as test } from './machine-test';
import { answersReader } from './quiet-page';
import { staticSessions } from './report-fixture';
import { IS_CURRENT_APPLICATION } from './web-program';
import { sessionLink } from './work-fixture';

/** Longer than an engine that has just started needs before it takes a command. */
const SOON_ENOUGH = { timeout: 45_000 };
const COMMAND = /\/workThreads\/command\b/u;
const HOUR = 60;
/** As the report names it: these Sessions are not of the machine in the settings. */
const PROJECT = 'atlas — Machine one';
const PAYMENTS = 'Prevent duplicate payments';
const RECEIPTS = 'Write one receipt';
const TICKET = { key: 'jira:default/SHOP-12', kind: 'jira-issue' } as const;

test.setTimeout(120_000);
machineTest.setTimeout(120_000);

const task = (page: Page, title: string): Locator =>
  page.locator('[data-work-thread]').filter({ has: page.getByRole('link', { exact: true, name: title }) });
const pane = (page: Page): Locator => page.getByRole('complementary', { exact: true, name: 'Task detail' });
const button = (page: Page, name: string): Locator => pane(page).getByRole('button', { exact: true, name });
const state = (page: Page, name: 'done' | 'following' | 'waiting'): Locator =>
  pane(page).locator(`.wt-follow-controls [data-follow-state="${name}"]`);
const undo = (page: Page): Locator => page.locator('[data-work-toast]').getByRole('button', { name: 'Undo' });

const follow = async (machine: Machine): Promise<void> => {
  const sessions = (now: Date) => staticSessions(now).slice(0, 7);
  // The engine makes its report of what was collected. Until then the page has this one.
  await machine.collect(sessions);
  await machine.publish('revision-one', sessions);
  await machine.follow([
    {
      created: 4 * HOUR,
      links: [TICKET, sessionLink('parser'), sessionLink('lexer')],
      project: PROJECT,
      title: PAYMENTS,
    },
    { created: 3 * HOUR, links: [TICKET], project: PROJECT, title: RECEIPTS },
  ]);
};

/** The page with the first task beside the list. */
const open = async (page: Page): Promise<void> => {
  await page.goto('/work');
  await answersReader(page);
  await expect(page.locator('[data-work-hydrated="true"]')).toBeVisible();
  await task(page, PAYMENTS).getByRole('link', { exact: true, name: PAYMENTS }).first().click();
  await expect(pane(page).getByRole('heading', { exact: true, level: 2, name: PAYMENTS })).toBeVisible();
};

const press = async (page: Page, control: Locator): Promise<void> => {
  // A control that waits for an answer takes no key, and says nothing of it.
  await expect(control).toBeEnabled();
  await control.focus();
  await page.keyboard.press('Enter');
};

const waitFor = async (page: Page, what: string): Promise<void> => {
  await press(page, button(page, 'Mark as waiting'));
  await pane(page).getByLabel('Waiting for').fill(what);
  await page.keyboard.press('Enter');
};

interface Answer {
  readonly body: Readonly<Record<string, unknown>>;
  readonly status: number;
}

/** What a page or the server says. The application in use puts it in an envelope. */
const bodyOf = (text: string | null): Answer['body'] => {
  const said: unknown = JSON.parse(text ?? 'null');
  const body = IS_CURRENT_APPLICATION && isRecord(said) ? said.json : said;
  if (!isRecord(body)) {
    throw new Error(`Neither a command nor an answer: ${text}`);
  }
  return body;
};

const answerOf = async (response: APIResponse | Response): Promise<Answer> => ({
  body: bodyOf(await response.text()),
  status: response.status(),
});

for (const kind of ENGINES) {
  test.describe(`beside the ${kind} engine`, () => {
    test.beforeEach(async ({ machine, page }) => {
      await follow(machine);
      await machine.startEngine(kind);
      await open(page);
    });

    test('a task waits, is followed again and ends, and what was done last is taken back', async ({ page }) => {
      await waitFor(page, 'The words of the team');
      await expect(state(page, 'waiting')).toBeVisible(SOON_ENOUGH);
      await expect(pane(page)).toContainText('The words of the team');

      await press(page, button(page, 'Resume following'));
      await expect(state(page, 'following')).toBeVisible();
      await press(page, undo(page));
      await expect(state(page, 'waiting')).toBeVisible();
      await expect(page.getByText('Follow-up restored')).toBeVisible();

      await press(page, button(page, 'End follow-up'));
      await press(page, button(page, 'End anyway').or(state(page, 'done')));
      await expect(state(page, 'done')).toBeVisible();
      await page.reload();
      await expect(state(page, 'done')).toBeVisible();
      await press(page, button(page, 'Reopen').first());
      await expect(state(page, 'following')).toBeVisible();
    });

    test('a task keeps its note, and gets an earlier Session', async ({ page }) => {
      await pane(page).getByText('Resume note, if needed').click();
      await pane(page)
        .getByRole('textbox', { name: 'Resume note' })
        .fill('  Begin with the second order.\nThen “ship”. ');
      await press(page, button(page, 'Save note'));
      await expect(page.getByText('Resume note saved')).toBeVisible(SOON_ENOUGH);

      await press(page, button(page, 'Link an earlier session'));
      await press(page, button(page, 'Link Read the logs'));
      await expect(page.getByText('Session linked to this task')).toBeVisible();
      await expect(pane(page)).toContainText('Read the logs');

      await page.reload();
      await expect(pane(page)).toContainText('Read the logs');
      await pane(page).getByText('Resume note, if needed').click();
      await expect(pane(page).getByRole('textbox', { name: 'Resume note' })).toHaveValue(
        'Begin with the second order.\nThen “ship”.',
      );
    });

    test('two tasks for one ticket become one, and two again', async ({ page }) => {
      await page.getByText('Same ticket, several tasks').click();
      await press(page, page.getByRole('button', { exact: true, name: 'Combine 2 tasks' }));
      await expect(page.getByRole('status').filter({ hasText: `combined into “${PAYMENTS}”` })).toBeVisible(
        SOON_ENOUGH,
      );
      await expect(task(page, RECEIPTS)).toHaveCount(0);
      await expect(pane(page)).toContainText(`Combines 2 tasks for one ticket: “${RECEIPTS}”`);
      await press(page, button(page, 'Separate'));
      await expect(page.locator('[data-work-toast]').getByText('Tasks separated').first()).toBeVisible();
      await expect(task(page, RECEIPTS)).toHaveCount(1);
    });
  });
}

test('a change waits for an engine that is not there yet', async ({ machine, page }) => {
  await follow(machine);
  await open(page);
  await waitFor(page, 'The words of the team');
  await expect(button(page, 'Wait')).toBeDisabled();
  await expect(state(page, 'following')).toBeVisible();
  await machine.startEngine('Rust');
  await expect(state(page, 'waiting')).toBeVisible(SOON_ENOUGH);
});

machineTest('a change whose answer is lost is done once when it is tried again', async ({ machine, page }) => {
  await follow(machine);
  await machine.startEngine('Rust');
  await open(page);
  const asked: Answer['body'][] = [];
  page.on('request', (request) => {
    if (COMMAND.test(request.url())) {
      asked.push(bodyOf(request.postData()));
    }
  });
  const lost = Promise.withResolvers<Answer>();
  await page.route(
    COMMAND,
    async (route) => {
      lost.resolve(await answerOf(await route.fetch()));
      await route.abort();
    },
    { times: 1 },
  );
  await waitFor(page, 'The words of the team');
  const failure = pane(page).getByRole('alert').filter({ hasText: 'The task command could not be recorded.' });
  await expect(failure).toBeVisible(SOON_ENOUGH);
  await expect(state(page, 'following')).toBeVisible();
  // The engine did it, and only the page does not know.
  const first = await lost.promise;
  expect(first).toMatchObject({ body: { applied: true, followRevision: 2, ok: true }, status: 200 });

  const second = page.waitForResponse(COMMAND);
  await press(page, button(page, 'Retry action'));
  expect(await answerOf(await second)).toEqual({ body: { ...first.body, applied: false }, status: 200 });
  await expect(state(page, 'waiting')).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(pane(page).getByText('The words of the team', { exact: true })).toHaveCount(1);
  const [command = {}] = asked;
  expect(asked).toEqual([command, command]);
  expect(machine.recordOf(String(command.commandId))).toEqual({
    answers: [first.body],
    changes: [expect.objectContaining({ fromState: 'following', toState: 'waiting' })],
    revisions: [2],
  });
});
