import { describe, expect, test } from 'bun:test';
import { ORPCError } from '@orpc/client';
import { QueryClient } from '@tanstack/svelte-query';
import { dehydrateWebQueryClient } from '../client';
import { prefetchWorkThreadRoute, workThreadDetailKey } from './work-threads';

const query = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;
const threadId = '10000000-0000-4000-8000-000000000001';
const unavailable = () =>
  new ORPCError('Unavailable', { data: {}, defined: true, message: 'Tasks could not be read from the usage store.' });

describe('the task route’s server read', () => {
  test('a failed read leaves the page to ask again: nothing failed is dehydrated, the load still renders', async () => {
    const queryClient = new QueryClient();
    try {
      await prefetchWorkThreadRoute(
        queryClient,
        {
          detail: () => Promise.resolve(null),
          list: () => Promise.reject(unavailable()),
        },
        { cursors: [null], query, threadId },
      );
      const hydration = dehydrateWebQueryClient(queryClient);
      // The unknown task is an answer (null) and is kept; the failed list is not, so the browser reads it.
      expect(hydration.dehydratedState.queries.map((entry) => entry.queryKey)).toEqual([workThreadDetailKey(threadId)]);
      expect(hydration.dehydratedState.queries[0]?.state.data).toBeNull();
    } finally {
      queryClient.clear();
    }
  });

  test('an abort still ends the load', async () => {
    const queryClient = new QueryClient();
    try {
      await expect(
        prefetchWorkThreadRoute(
          queryClient,
          {
            detail: () => Promise.resolve(null),
            list: () => Promise.reject(new DOMException('The load was aborted.', 'AbortError')),
          },
          { cursors: [null], query, threadId: null },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      queryClient.clear();
    }
  });
});
