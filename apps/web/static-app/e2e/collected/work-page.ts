import { parseWorkAttentionOutput } from '@ai-usage/web-contract/work';
import { type APIRequestContext, expect } from '@playwright/test';
import { ask } from './api';

/** An engine needs this long at most until it has read a home and looked at what it names. */
export const COLLECTION_TIMEOUT_MS = 60_000;

/** The report has the history of this Session of Claude Desktop. */
export const waitForJoinedRoot = async (request: APIRequestContext, rootId: string): Promise<void> => {
  await expect
    .poll(
      async () => {
        const response = await ask(request, 'work/attention', { limit: 100 });
        if (!response.ok()) {
          return false;
        }
        const output = parseWorkAttentionOutput(JSON.parse(await response.text()));
        return output.roots.some((root) => root.desktopSessionId === rootId && root.session !== null);
      },
      { timeout: COLLECTION_TIMEOUT_MS },
    )
    .toBe(true);
};
