import { isRecord } from '@ai-usage/report-core/datasets';
import { test as base, expect, type Page } from '@playwright/test';

/** A page is shown before it answers to anybody, so a key or a click that comes at once is lost. */
export const answersReader = (page: Page): Promise<void> =>
  expect(page.locator('[data-hydrated="true"]').first()).toBeAttached();

/** The revision of the newest report, as the server tells it. */
export const newestRevision = async (page: Page): Promise<string> => {
  const response = await page.request.post('/api/v1/report/revisionBootstrap', { data: {} });
  const answer: unknown = await response.json();
  if (!(isRecord(answer) && isRecord(answer.bootstrap) && typeof answer.bootstrap.revision === 'string')) {
    throw new Error(`The server has no report: ${JSON.stringify(answer).slice(0, 200)}`);
  }
  return answer.bootstrap.revision;
};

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
