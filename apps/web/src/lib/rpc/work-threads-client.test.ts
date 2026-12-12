import { describe, expect, test } from 'bun:test';
import { parseWorkThreadsListOutput, type WorkThreadsContractClient } from '@ai-usage/web-contract/work-threads';
import { createORPCClient, ORPCError } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { StandardRPCJsonSerializer, StandardRPCSerializer } from '@orpc/client/standard';
import { createWorkThreadsClient, WorkThreadsReadError } from './work-threads-client';

const query = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;
const transport = (answer: () => Promise<unknown>) =>
  createWorkThreadsClient({
    command: () => Promise.reject(new Error('command is not part of this test')),
    detail: answer,
    list: answer,
  } as unknown as WorkThreadsContractClient);

const rejectionOf = async (read: Promise<unknown>): Promise<Error> => {
  try {
    await read;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the read to reject; no failure is ever answered as a value.');
};

const message = async (answer: () => Promise<unknown>): Promise<string> =>
  (await rejectionOf(transport(answer).list(query))).message;

const serializer = new StandardRPCSerializer(new StandardRPCJsonSerializer());

describe('Work threads browser client reads', () => {
  test('answers the data itself, and a null detail for a task that does not exist', async () => {
    const list = parseWorkThreadsListOutput({
      combineSuggestions: { items: [], truncated: false },
      counts: { done: 0, open: 0 },
      generatedAt: '2026-10-24T10:00:00.000Z',
      jiraIntake: { items: [], truncated: false },
      machineId: 'test',
      nextCursor: null,
      projects: [],
      rows: [],
      skippedEvents: 0,
      sources: [],
    });
    expect(await transport(() => Promise.resolve(list)).list(query)).toEqual(list);
    expect(await transport(() => Promise.resolve(null)).detail({ threadId: 'x' })).toBeNull();
  });

  test('a defined server error rejects the call with its code and message, unchanged', async () => {
    const defined = new ORPCError('Unavailable', {
      defined: true,
      message: 'The usage store has not been upgraded.',
      status: 503,
    });
    expect(await rejectionOf(transport(() => Promise.reject(defined)).list(query))).toBe(defined);
    expect(await rejectionOf(transport(() => Promise.reject(defined)).detail({ threadId: 'x' }))).toBe(defined);
  });

  test('a legacy failure envelope is not an answer: it rejects as unreadable', async () => {
    const envelope = { ok: false, error: { tag: 'Unavailable', message: 'The usage store has not been upgraded.' } };
    const failure = await rejectionOf(transport(() => Promise.resolve(envelope)).list(query));
    expect(failure).toBeInstanceOf(WorkThreadsReadError);
    expect(failure.message).toContain('reload the page');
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

  test('through the real RPC link, a defined error arrives defined, with its code and message', async () => {
    const body = serializer.serialize({
      code: 'Unavailable',
      data: {},
      defined: true,
      message: 'Tasks could not be read from the usage store.',
      status: 503,
    });
    const link = new RPCLink({
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, status: 503 }),
        ),
      url: 'http://127.0.0.1/rpc',
    });
    const failure = await rejectionOf(
      createWorkThreadsClient(createORPCClient<WorkThreadsContractClient>(link)).list(query),
    );
    expect(failure).toBeInstanceOf(ORPCError);
    expect(failure instanceof ORPCError && [failure.code, failure.defined]).toEqual(['Unavailable', true]);
    expect(failure.message).toBe('Tasks could not be read from the usage store.');
  });

  test('through the real RPC link, tells an unreachable server from an answer this page cannot decode', async () => {
    const throughLink = async (fetch: () => Promise<Response>): Promise<string> => {
      const link = new RPCLink({ fetch, url: 'http://127.0.0.1/rpc' });
      return (await rejectionOf(createWorkThreadsClient(createORPCClient<WorkThreadsContractClient>(link)).list(query)))
        .message;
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
    const result = await message(() => Promise.resolve({ unexpected: true }));
    expect(result).toContain('reload the page');
  });

  test('re-throws cancellation instead of reporting a failure', async () => {
    const controller = new AbortController();
    const pending = transport(() => {
      controller.abort();
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }).list(query, { signal: controller.signal });
    const failure = await rejectionOf(pending);
    expect(failure).not.toBeInstanceOf(WorkThreadsReadError);
  });
});
