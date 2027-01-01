import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';
import { Machine } from './machine';
import { answersReader } from './quiet-page';
import { staticSessions } from './report-fixture';
import { REVIEW_SETTINGS, storeReviews } from './review-fixture';
import { REPOSITORY_DIRECTORY } from './web-program';
import { storeTasks } from './work-fixture';

/** A demo beside all that an operator has. What the two demos have in common is in `e2e/demo-isolation.spec.ts`. */

const DEMO_DATA = { exact: true, name: 'Demo data' } as const;
/** A Session that the operator has, and one that only the demo has. */
const STORED = 'Rebuild the parser';
const MADE_UP = 'Build report UI';
/** The same, for the tasks. */
const STORED_TASK = 'Announce the release';
const MADE_UP_TASK = 'Draft the notification preferences';
/** What a demo is asked for, and all of it is about its own tasks. */
const ANSWERED = ['/api/v1/workThreads/command', '/api/v1/workThreads/detail', '/api/v1/workThreads/list'];

/** It notes when a file is read, which the disk of a Linux host is often told not to do. Another host has none. */
const MEMORY_DISK = existsSync('/dev/shm') ? '/dev/shm' : undefined;

const test = base.extend<{ machine: Machine }>({
  // Playwright reads the fixtures a fixture needs from this pattern.
  // biome-ignore lint/correctness/noEmptyPattern: it needs none.
  machine: async ({}, use) => {
    const machine = await Machine.create(MEMORY_DISK);
    try {
      await machine.configure(REVIEW_SETTINGS);
      await machine.publish('revision-one', staticSessions);
      await machine.store(storeTasks);
      await machine.store(storeReviews);
      await use(machine);
    } finally {
      await machine.dispose();
    }
  },
  baseURL: async ({ machine }, use) => {
    await use(machine.origin);
  },
});

/** What the page asks the server for, beside its own files. */
const questionsOf = (page: Page): readonly string[] => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (['eventsource', 'fetch', 'xhr'].includes(request.resourceType())) {
      asked.push(new URL(request.url()).pathname);
    }
  });
  return asked;
};

const operations = async (): Promise<readonly string[]> => {
  const description = await readFile(path.join(REPOSITORY_DIRECTORY, 'packages/api-client/openapi.json'), 'utf8');
  return Object.keys((JSON.parse(description) as { readonly paths: Readonly<Record<string, unknown>> }).paths);
};

test('a demo opens nothing that the operator has, whatever is asked of it', async ({ machine, page, request }) => {
  await machine.belongings();
  const before = await machine.belongings();
  await machine.startDemo();

  const asked = questionsOf(page);
  for (const address of ['/', '/?range=all', '/?tab=sessions', '/campaigns', '/observatory', '/work/sessions']) {
    await page.goto(address);
    await answersReader(page);
    await expect(page.getByRole('banner').getByText(DEMO_DATA.name, { exact: true })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(STORED);
  }
  expect(asked).toEqual([]);

  await page.goto('/work');
  await answersReader(page);
  await expect(page.getByRole('link', { exact: true, name: MADE_UP_TASK }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(STORED_TASK);
  expect(asked.filter((address) => !ANSWERED.includes(address))).toEqual([]);

  const known = await operations();
  expect(known).toEqual(expect.arrayContaining(ANSWERED));
  for (const operation of known.filter((address) => !ANSWERED.includes(address))) {
    const answer = await request.post(operation, { data: {} });
    expect([operation, answer.status(), await answer.text()]).toEqual([operation, 404, '']);
    expect(answer.headers()['cache-control']).toBe('no-store');
  }
  await machine.stopWeb();
  expect(await machine.belongings()).toEqual(before);
});

test('a demo keeps what is done with its tasks until it ends', async ({ machine, page }) => {
  await machine.belongings();
  const before = await machine.belongings();
  await machine.startDemo();
  const pane = page.getByRole('complementary', { exact: true, name: 'Task detail' });
  const open = async () => {
    await page.goto('/work');
    await answersReader(page);
    await expect(page.locator('[data-work-hydrated="true"]')).toBeVisible();
    await page.getByRole('link', { exact: true, name: MADE_UP_TASK }).first().click();
    await expect(pane.getByRole('heading', { exact: true, level: 2, name: MADE_UP_TASK })).toBeVisible();
  };
  const state = (name: 'following' | 'waiting') => pane.locator(`.wt-follow-controls [data-follow-state="${name}"]`);

  await open();
  await pane.getByRole('button', { exact: true, name: 'Mark as waiting' }).click();
  await pane.getByLabel('Waiting for').fill('A synthetic answer');
  await page.keyboard.press('Enter');
  await expect(state('waiting')).toBeVisible();
  await open();
  await expect(state('waiting')).toBeVisible();

  await machine.stopWeb();
  await machine.startDemo();
  await open();
  await expect(state('following')).toBeVisible();
  await machine.stopWeb();
  expect(await machine.belongings()).toEqual(before);
});

test('a page that a demo leaves out leads back to the report, also from a page that is open', async ({
  machine,
  page,
}) => {
  await machine.startDemo();
  await page.goto('/campaigns');
  await answersReader(page);
  const asked = questionsOf(page);
  const documents: string[] = [];
  page.on('request', (opened) => {
    if (opened.isNavigationRequest()) {
      documents.push(opened.url());
    }
  });
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/skills/global';
    document.querySelector('main')?.append(link);
    link.click();
  });
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Usage overview' })).toBeVisible();
  expect({ asked, documents }).toEqual({ asked: [], documents: [] });
});

test('a server that is no demo shows what is stored, whatever the address says', async ({ machine, page }) => {
  await machine.startWeb();
  const asked = questionsOf(page);
  await page.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-mode': 'demo' });
  await page.goto('/?mode=demo&demo=1&runtimeMode=demo');
  await answersReader(page);
  await expect(page.getByRole('main')).toContainText(STORED);
  await expect(page.locator('body')).not.toContainText(DEMO_DATA.name);
  await expect(page.locator('body')).not.toContainText(MADE_UP);
  expect(asked).toContain('/api/v1/report/revisionBootstrap');
});
