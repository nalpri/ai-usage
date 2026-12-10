import { describe, expect, test } from 'bun:test';
import type { WorkAttemptsListOutput } from '@ai-usage/web-contract/work-attempts';
import { ORPCError } from '@orpc/client';
import { call } from '@orpc/server';
import {
  createWorkAttemptsRpcRouter,
  WorkAttemptsReadError,
  type WorkAttemptsRpcDependencies,
  WorkEngineCommandError,
} from './work-attempts';

const emptyList: WorkAttemptsListOutput = {
  attempts: [],
  generatedAt: '2026-10-22T10:05:00.000Z',
  skipped: 0,
  target: null,
  truncated: false,
  unreadable: [],
};

const router = (dependencies: Partial<WorkAttemptsRpcDependencies>) =>
  createWorkAttemptsRpcRouter({
    stop: () => Promise.resolve({ attemptId: 'a', result: 'requested' }),
    list: () => Promise.resolve(emptyList),
    release: () =>
      Promise.resolve({ attemptId: 'a', evidence: null, pids: [4242], releasedAt: null, result: 'process-found' }),
    start: () => Promise.resolve({ data: { attemptId: 'a', reused: false, state: 'starting' }, ok: true }),
    ...dependencies,
  });

const startInput = {
  action: 'read-only-review' as const,
  candidateId: 'declared:["m","claude-code","a"]',
  target: { harness: 'claude', sourceSessionId: 's' },
};

const rejection = async (operation: Promise<unknown>): Promise<ORPCError<string, unknown>> => {
  try {
    await operation;
  } catch (error) {
    if (error instanceof ORPCError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the call to reject.');
};

const PRIVATE = '/private/usage.sqlite';

/** Each engine command, called through its handler with the dependency under test. */
const commands = {
  release: (failing: () => Promise<unknown>) => call(router({ release: failing }).release, { attemptId: 'a' }),
  start: (failing: () => Promise<unknown>) => call(router({ start: failing }).start, startInput),
  stop: (failing: () => Promise<unknown>) => call(router({ stop: failing }).stop, { attemptId: 'a' }),
} as const;

const fallbacks = {
  release: 'The release could not be recorded.',
  start: 'The review could not be started.',
  stop: 'The stop request did not complete.',
} as const;

describe('Work attempts RPC server adapter', () => {
  test('relays each command answer and forwards inputs and cancellation', async () => {
    const controller = new AbortController();
    const seen: unknown[] = [];
    const routes = router({
      list: (input, signal) => {
        seen.push({ input, signal });
        return Promise.resolve(emptyList);
      },
      start: (input, signal) => {
        seen.push({ input, signal });
        return Promise.resolve({
          error: { message: 'add routing.reviewTargets for /x', reason: 'target-not-allowed', tag: 'Refused' },
          ok: false,
        });
      },
      stop: (input, signal) => {
        seen.push({ input, signal });
        return Promise.resolve({ attemptId: 'a', result: 'not-owned' });
      },
    });
    expect(await call(routes.list, { limit: 5 }, { signal: controller.signal })).toEqual(emptyList);
    // A refusal is the engine's decision: it stays the answer, never an error.
    expect(await call(routes.start, startInput, { signal: controller.signal })).toEqual({
      error: { message: 'add routing.reviewTargets for /x', reason: 'target-not-allowed', tag: 'Refused' },
      ok: false,
    });
    expect(await call(routes.stop, { attemptId: 'a' }, { signal: controller.signal })).toEqual({
      attemptId: 'a',
      result: 'not-owned',
    });
    expect(await call(routes.release, { attemptId: 'a' })).toEqual({
      attemptId: 'a',
      evidence: null,
      pids: [4242],
      releasedAt: null,
      result: 'process-found',
    });
    expect(seen).toEqual([
      { input: { limit: 5 }, signal: controller.signal },
      { input: startInput, signal: controller.signal },
      { input: { attemptId: 'a' }, signal: controller.signal },
    ]);
  });

  test('a worded list failure rejects as the declared error of its tag, with its message and cause', async () => {
    for (const tag of ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable'] as const) {
      const failure = new WorkAttemptsReadError(tag, `Review attempts: ${tag}.`, { cause: new Error(PRIVATE) });
      const error = await rejection(call(router({ list: () => Promise.reject(failure) }).list, {}));
      expect(error.code).toBe(tag);
      expect(error.defined).toBe(true);
      expect(error.message).toBe(`Review attempts: ${tag}.`);
      expect(error.cause).toBe(failure);
      expect(error.toJSON()).toMatchObject({ code: tag, data: {}, defined: true });
      expect(JSON.stringify(error.toJSON())).not.toContain('/private');
    }
  });

  test('an unexpected list failure or a drifting list is Unavailable with the fixed message, cause kept', async () => {
    const thrown = new Error(`cannot open ${PRIVATE}`);
    for (const list of [() => Promise.reject(thrown), () => Promise.resolve({ data: emptyList, ok: true })]) {
      const error = await rejection(call(router({ list }).list, {}));
      expect(error.toJSON()).toMatchObject({
        code: 'Unavailable',
        data: {},
        defined: true,
        message: 'Review attempts are unavailable.',
      });
      expect(error.cause).toBeDefined();
      expect(JSON.stringify(error.toJSON())).not.toContain('/private');
    }
    const error = await rejection(call(router({ list: () => Promise.reject(thrown) }).list, {}));
    expect(error.cause).toBe(thrown);
  });

  test('a worded command failure rejects as EngineUnavailable or ForbiddenDemo, with its message and cause', async () => {
    for (const [name, run] of Object.entries(commands)) {
      for (const tag of ['EngineUnavailable', 'ForbiddenDemo'] as const) {
        const failure = new WorkEngineCommandError(tag, `${name}: ${tag}.`, { cause: new Error(PRIVATE) });
        const error = await rejection(run(() => Promise.reject(failure)));
        expect(error.code).toBe(tag);
        expect(error.defined).toBe(true);
        expect(error.message).toBe(`${name}: ${tag}.`);
        expect(error.cause).toBe(failure);
        expect(error.toJSON()).toMatchObject({ code: tag, data: {}, defined: true });
        expect(JSON.stringify(error.toJSON())).not.toContain('/private');
      }
    }
  });

  test('an unexpected command failure or a drifting answer is EngineUnavailable with the fixed message', async () => {
    const drifting = {
      release: { attemptId: 'a', result: 'killed' },
      start: { data: { attemptId: 'a', pid: 1, reused: false, state: 'starting' }, ok: true },
      stop: { attemptId: 'a', result: 'all-descendants-stopped' },
    } as const;
    for (const name of ['release', 'start', 'stop'] as const) {
      const thrown = new Error(`engine at ${PRIVATE}`);
      const failed = await rejection(commands[name](() => Promise.reject(thrown)));
      expect(failed.toJSON()).toMatchObject({
        code: 'EngineUnavailable',
        data: {},
        defined: true,
        message: fallbacks[name],
      });
      expect(failed.cause).toBe(thrown);
      expect(JSON.stringify(failed.toJSON())).not.toContain('/private');
      const drifted = await rejection(commands[name](() => Promise.resolve(drifting[name])));
      expect(drifted.toJSON()).toMatchObject({ code: 'EngineUnavailable', defined: true, message: fallbacks[name] });
      expect(drifted.cause).toBeDefined();
    }
  });

  // Plan 148 packet B4: recorded before the Effect Schema conversion; the public answer stays equal.
  test('an invalid input and a refused answer keep their status, code and public message', async () => {
    const invalid = await rejection(call(router({}).list, { limit: 0 }));
    expect([invalid.status, invalid.code, invalid.defined, invalid.message]).toEqual([
      400,
      'BAD_REQUEST',
      false,
      'Input validation failed',
    ]);
    const invalidStart = await rejection(call(router({}).start, { ...startInput, force: true } as never));
    expect([invalidStart.status, invalidStart.code, invalidStart.defined, invalidStart.message]).toEqual([
      400,
      'BAD_REQUEST',
      false,
      'Input validation failed',
    ]);
    const refusedList = await rejection(
      call(router({ list: () => Promise.resolve({ ...emptyList, unreadable: [{ attemptId: 'x' }] }) }).list, {}),
    );
    expect([refusedList.status, refusedList.code, refusedList.defined, refusedList.message]).toEqual([
      500,
      'Unavailable',
      true,
      'Review attempts are unavailable.',
    ]);
    const refusedStart = await rejection(
      call(router({ start: () => Promise.resolve({ data: { attemptId: 'a' }, ok: true }) }).start, startInput),
    );
    expect([refusedStart.status, refusedStart.code, refusedStart.defined, refusedStart.message]).toEqual([
      500,
      'EngineUnavailable',
      true,
      'The review could not be started.',
    ]);
  });

  test('rejects malformed inputs at the contract and re-throws cancellation', async () => {
    const routes = router({});
    await expect(call(routes.list, { limit: 0 })).rejects.toThrow();
    await expect(call(routes.start, { ...startInput, action: 'write' } as never)).rejects.toThrow();
    const inputs = { list: {}, release: { attemptId: 'a' }, start: startInput, stop: { attemptId: 'a' } } as const;
    for (const name of ['list', 'start', 'stop', 'release'] as const) {
      const controller = new AbortController();
      const abort = new DOMException('aborted', 'AbortError');
      const cancelling = () => {
        controller.abort(abort);
        return Promise.reject(abort);
      };
      const cancelled = router({ [name]: cancelling });
      const error = await call(cancelled[name] as never, inputs[name] as never, { signal: controller.signal }).catch(
        (reason: unknown) => reason,
      );
      expect(error).not.toBeInstanceOf(ORPCError);
      expect(error).toBe(abort);
    }
  });
});
