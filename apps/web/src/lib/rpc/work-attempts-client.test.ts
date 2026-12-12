import { describe, expect, test } from 'bun:test';
import type {
  WorkAttemptsContractClient,
  WorkAttemptsListOutput,
  WorkAttemptsReleaseOutput,
} from '@ai-usage/web-contract/work-attempts';
import { createORPCClient, ORPCError } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { RPCHandler } from '@orpc/server/fetch';
import {
  createWorkAttemptsRpcRouter,
  WorkAttemptsReadError,
  type WorkAttemptsRpcDependencies,
  WorkEngineCommandError,
} from '../server/rpc/work-attempts';
import { createWorkAttemptsClient, type WorkAttemptsRpcTransport, WorkRequestError } from './work-attempts-client';

const listOutput: WorkAttemptsListOutput = {
  attempts: [],
  generatedAt: '2026-10-22T10:05:00.000Z',
  skipped: 0,
  target: null,
  truncated: false,
  unreadable: [],
};
const releaseOutput: WorkAttemptsReleaseOutput = {
  attemptId: 'a',
  evidence: 'operator-declared-ended',
  pids: [],
  releasedAt: '2026-10-22T10:05:00.000Z',
  result: 'released',
};

const startInput = {
  action: 'read-only-review' as const,
  candidateId: 'declared:["m","claude-code","a"]',
  target: { harness: 'claude', sourceSessionId: 's' },
};

const rejectionOf = async (call: Promise<unknown>): Promise<Error> => {
  try {
    await call;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the call to reject.');
};

const failing = (failure: () => Promise<never>): WorkAttemptsRpcTransport => ({
  list: failure,
  release: failure,
  start: failure,
  stop: failure,
});

/** Every call of the client, with the fixed text it says when the server gave no declared error. */
const calls = (client: ReturnType<typeof createWorkAttemptsClient>) =>
  [
    ['list', () => client.list({}), 'Review attempts are unavailable.'],
    ['release', () => client.release({ attemptId: 'a' }), 'The release could not be recorded.'],
    ['start', () => client.start(startInput), 'The review could not be started.'],
    ['stop', () => client.stop({ attemptId: 'a' }), 'The stop request did not complete.'],
  ] as const;

/** The browser's path: the real RPC link against the real router, so the wire decides `defined`. */
const throughTheWire = (dependencies: Partial<WorkAttemptsRpcDependencies>) => {
  const handler = new RPCHandler(
    createWorkAttemptsRpcRouter({
      list: () => Promise.resolve(listOutput),
      release: () => Promise.resolve(releaseOutput),
      start: () => Promise.resolve({ data: { attemptId: 'a', reused: false, state: 'starting' }, ok: true }),
      stop: () => Promise.resolve({ attemptId: 'a', result: 'requested' }),
      ...dependencies,
    }),
  );
  const link = new RPCLink({
    fetch: async (request) => {
      const { matched, response } = await handler.handle(request as Request, { context: {}, prefix: '/rpc' });
      return matched ? response : new Response('not found', { status: 404 });
    },
    url: 'http://127.0.0.1/rpc',
  });
  return createWorkAttemptsClient(createORPCClient<WorkAttemptsContractClient>(link));
};

describe('Work attempts browser client', () => {
  test('answers each data and the start refusal, and forwards inputs and the caller signal', async () => {
    const controller = new AbortController();
    const seen: unknown[] = [];
    const refusal = {
      error: { message: 'add routing.reviewTargets for /x', reason: 'target-not-allowed', tag: 'Refused' },
      ok: false,
    } as const;
    const client = createWorkAttemptsClient({
      stop: (input, options) => {
        seen.push(['stop', input, options?.signal]);
        return Promise.resolve({ attemptId: 'a', result: 'requested' });
      },
      list: (input, options) => {
        seen.push(['list', input, options?.signal]);
        return Promise.resolve(listOutput);
      },
      release: (input, options) => {
        seen.push(['release', input, options?.signal]);
        return Promise.resolve(releaseOutput);
      },
      start: (input, options) => {
        seen.push(['start', input, options?.signal]);
        return Promise.resolve(refusal);
      },
    });
    expect(await client.list({ limit: 20 }, { signal: controller.signal })).toEqual(listOutput);
    expect(await client.start(startInput, { signal: controller.signal })).toEqual(refusal);
    expect(await client.release({ attemptId: 'a' }, { signal: controller.signal })).toEqual(releaseOutput);
    expect(await client.stop({ attemptId: 'a' }, { signal: controller.signal })).toEqual({
      attemptId: 'a',
      result: 'requested',
    });
    expect(seen).toEqual([
      ['list', { limit: 20 }, controller.signal],
      ['start', startInput, controller.signal],
      ['release', { attemptId: 'a' }, controller.signal],
      ['stop', { attemptId: 'a' }, controller.signal],
    ]);
  });

  test('a defined error rejects as itself, with its code and message', async () => {
    const client = createWorkAttemptsClient(
      failing(() =>
        Promise.reject(new ORPCError('ForbiddenDemo', { data: {}, defined: true, message: 'Demo mode.', status: 500 })),
      ),
    );
    for (const [, call] of calls(client)) {
      const failure = await rejectionOf(call());
      expect(failure).toBeInstanceOf(ORPCError);
      expect(failure instanceof ORPCError && [failure.code, failure.defined, failure.message]).toEqual([
        'ForbiddenDemo',
        true,
        'Demo mode.',
      ]);
    }
  });

  test('an undefined error, a network failure or an unreadable answer rejects with the fixed text', async () => {
    const privatePath = '/private/store.sqlite';
    const transports = [
      failing(() => Promise.reject(new ORPCError('INTERNAL_SERVER_ERROR', { message: privatePath, status: 500 }))),
      failing(() => Promise.reject(new TypeError('Failed to fetch'))),
      failing(() => Promise.resolve({ databasePath: privatePath }) as never),
    ];
    for (const transport of transports) {
      for (const [, call, fallback] of calls(createWorkAttemptsClient(transport))) {
        const failure = await rejectionOf(call());
        expect(failure).toBeInstanceOf(WorkRequestError);
        expect(failure.message).toBe(fallback);
        expect((failure as WorkRequestError).tag).toBe('Unavailable');
        expect(failure.cause).toBeDefined();
      }
    }
  });

  test('through the real RPC link, a server failure arrives as the defined error the procedure declares', async () => {
    const list = await rejectionOf(
      throughTheWire({
        list: () =>
          Promise.reject(new WorkAttemptsReadError('IncompatibleStore', 'The usage store is not compatible.')),
      }).list({}),
    );
    expect(list instanceof ORPCError && [list.code, list.defined, list.message, list.data]).toEqual([
      'IncompatibleStore',
      true,
      'The usage store is not compatible.',
      {},
    ]);
    const engineDown = () =>
      Promise.reject(new WorkEngineCommandError('EngineUnavailable', 'The engine could not start the review.'));
    const client = throughTheWire({ release: engineDown, start: engineDown, stop: engineDown });
    for (const [name, call] of calls(client)) {
      if (name === 'list') {
        continue;
      }
      const failure = await rejectionOf(call());
      expect(failure instanceof ORPCError && [failure.code, failure.defined, failure.message]).toEqual([
        'EngineUnavailable',
        true,
        'The engine could not start the review.',
      ]);
    }
    // A refusal the engine decided crosses the wire as the answer.
    expect(
      await throughTheWire({
        start: () =>
          Promise.resolve({
            error: { message: 'the policy said pool-busy', reason: 'pool-busy', tag: 'Refused' },
            ok: false,
          }),
      }).start(startInput),
    ).toEqual({ error: { message: 'the policy said pool-busy', reason: 'pool-busy', tag: 'Refused' }, ok: false });
  });

  test('re-throws cancellation instead of reporting it as unavailable', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = createWorkAttemptsClient({
      stop: () => Promise.resolve({ attemptId: 'a', result: 'requested' }),
      list: () => Promise.resolve(listOutput),
      release: () => Promise.resolve(releaseOutput),
      start: () => Promise.resolve({ data: { attemptId: 'a', reused: false, state: 'starting' }, ok: true }),
    });
    for (const call of [
      () => client.stop({ attemptId: 'a' }, { signal: controller.signal }),
      () => client.list({}, { signal: controller.signal }),
      () => client.release({ attemptId: 'a' }, { signal: controller.signal }),
      () => client.start(startInput, { signal: controller.signal }),
    ]) {
      const failure = await rejectionOf(call());
      expect(failure).not.toBeInstanceOf(WorkRequestError);
      expect(failure.name).toBe('AbortError');
    }
    const abort = new DOMException('aborted', 'AbortError');
    const aborting = createWorkAttemptsClient(failing(() => Promise.reject(abort)));
    expect(await rejectionOf(aborting.list({}))).toBe(abort);
  });
});
