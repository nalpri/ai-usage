import { test as base, expect, type Page } from '@playwright/test';

/** The application in use answers operations that the static pages do not have yet, and reads the files of a Session. */
export const IS_CURRENT_APPLICATION = process.env.AI_USAGE_STATIC_E2E_APPLICATION === 'TypeScript';

/** The application in use shows a page before it answers to anybody, so a key or a click that comes at once is lost. */
export const answersReader = (page: Page): Promise<void> =>
  expect(page.locator('[data-hydrated="true"]').first()).toBeAttached();

/** Each test fails on an error that the page did not handle, or that the browser wrote to its console. */
export const test = base.extend<{ quiet: undefined }>({
  quiet: [
    async ({ page }, use) => {
      const seen: string[] = [];
      page.on('pageerror', (error) => seen.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') {
          seen.push(`${message.text()} ${message.location().url}`);
        }
      });
      await use(undefined);
      expect(seen).toEqual([]);
    },
    { auto: true },
  ],
});
