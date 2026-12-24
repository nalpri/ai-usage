import { test as base, expect } from '@playwright/test';

/** The application in use answers operations that the static pages do not have yet, and reads the files of a Session. */
export const IS_CURRENT_APPLICATION = process.env.AI_USAGE_STATIC_E2E_APPLICATION === 'TypeScript';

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
