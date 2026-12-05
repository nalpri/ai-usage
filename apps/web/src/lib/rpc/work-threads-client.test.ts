import { describe, expect, test } from 'bun:test';
import type { WorkThreadsContractClient } from '@ai-usage/web-contract/work-threads';
import { createORPCClient, ORPCError } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { createWorkThreadsClient } from './work-threads-client';

const query = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;
const transport = (answer: () => Promise<unknown>) =>
  createWorkThreadsClient({
    command: () => Promise.reject(new Error('command is not part of this test')),
    detail: answer,
    list: answer,
  } as unknown as WorkThreadsContractClient);

const message = async (answer: () => Promise<unknown>): Promise<string | null> => {
  const result = await transport(answer).list(query);
  return result.ok ? null : result.error.message;
};

describe('Work threads browser client reads', () => {
  test('passes a typed read failure through unchanged', async () => {
    const failure = {
      ok: false,
      error: { tag: 'Unavailable', message: 'The usage store has not been upgraded.' },
    } as const;
    expect(await transport(() => Promise.resolve(failure)).list(query)).toEqual(failure);
    expect(await transport(() => Promise.resolve(failure)).detail({ threadId: 'x' })).toEqual(failure);
  });

  test('names a server that cannot be reached, apart from one that answered an error', async () => {
    const unreachable = await message(() => Promise.reject(new TypeError('Failed to fetch')));
    const crashed = await message(() =>
      Promise.reject(new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Internal server error', status: 500 })),
    );
    const defined = await message(() =>
      Promise.reject(
        new ORPCError('Unavailable', { defined: true, message: 'The engine is not running.', status: 503 }),
      ),
    );
    expect(unreachable).toContain('could not be reached');
    expect(crashed).toContain('HTTP 500');
    expect(defined).toBe('The engine is not running.');
  });

  test('through the real RPC link, tells an unreachable server from an answer this page cannot decode', async () => {
    const throughLink = async (fetch: () => Promise<Response>): Promise<string | null> => {
      const link = new RPCLink({ fetch, url: 'http://127.0.0.1/rpc' });
      const result = await createWorkThreadsClient(createORPCClient<WorkThreadsContractClient>(link)).list(query);
      return result.ok ? null : result.error.message;
    };
    const html = (status: number) => () =>
      Promise.resolve(new Response('<html>Vite error</html>', { headers: { 'content-type': 'text/html' }, status }));
    const malformedJson = () =>
      Promise.resolve(new Response('{"json":', { headers: { 'content-type': 'application/json' }, status: 200 }));

    const unreachable = await throughLink(() => Promise.reject(new TypeError('Failed to fetch')));
    const htmlOk = await throughLink(html(200));
    const htmlCrash = await throughLink(html(500));
    const malformed = await throughLink(malformedJson);

    expect(unreachable).toContain('could not be reached');
    for (const unreadable of [htmlOk, malformed]) {
      expect(unreadable).toContain('reload the page');
      expect(unreadable).not.toContain('could not be reached');
    }
    expect(htmlCrash).toContain('HTTP 500');
    expect(htmlCrash).toContain('output names the cause');
  });

  test('counts only a network-shaped TypeError as an unreachable server', async () => {
    const decodeFailure = await message(() => Promise.reject(new Error('Invalid RPC response format.')));
    const otherTypeError = await message(() => Promise.reject(new TypeError('body.json is not a function')));
    for (const unreadable of [decodeFailure, otherTypeError]) {
      expect(unreadable).toContain('reload the page');
      expect(unreadable).not.toContain('could not be reached');
    }
  });

  test('does not point a refused request to server output, and offers a way out of a refused URL', async () => {
    const refused = await message(() =>
      Promise.reject(new ORPCError('FORBIDDEN', { message: 'Forbidden', status: 403 })),
    );
    expect(refused).toContain('HTTP 403');
    expect(refused).not.toContain('output names the cause');
    // Reloading resends the same URL, so the advice also leaves it.
    expect(refused).toContain('open Work again from the navigation');
  });

  test('names an answer this page cannot read, apart from a transport failure', async () => {
    const result = await message(() => Promise.resolve({ ok: true, data: { unexpected: true } }));
    expect(result).toContain('reload the page');
  });

  test('re-throws cancellation instead of reporting a failure', async () => {
    const controller = new AbortController();
    const pending = transport(() => {
      controller.abort();
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }).list(query, { signal: controller.signal });
    await expect(pending).rejects.toThrow();
  });
});
