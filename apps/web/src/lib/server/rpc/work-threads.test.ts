import { describe, expect, spyOn, test } from 'bun:test';
import { ORPCError } from '@orpc/client';
import { call } from '@orpc/server';
import { createWorkThreadsRpcRouter, WorkThreadServiceUnavailableError } from './work-threads';

const query = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;
const threadId = '10000000-0000-4000-8000-000000000001';
const router = (answer: () => Promise<unknown>) =>
  createWorkThreadsRpcRouter({
    command: answer,
    detail: answer,
    list: answer,
  });

const withLoggedErrors = async (run: (logged: ReturnType<typeof spyOn>) => Promise<void>): Promise<void> => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await run(logged);
  } finally {
    logged.mockRestore();
  }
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
  throw new Error('Expected the read to reject.');
};

/** A defined error carries the procedure's data, so it crosses the wire as `defined` and keeps its message. */
const definedUnavailable = (message: unknown) => ({ code: 'Unavailable', data: {}, defined: true, message });

describe('Work threads RPC server reads', () => {
  test('a reader’s worded failure rejects as the defined Unavailable error with its message', async () => {
    const failure = new WorkThreadServiceUnavailableError('Tasks could not be read from the usage store.', {
      cause: new Error('/private/store.sqlite is locked'),
    });
    const error = await rejection(call(router(() => Promise.reject(failure)).list, query));
    expect(error.toJSON()).toMatchObject(definedUnavailable('Tasks could not be read from the usage store.'));
    expect(error.cause).toBe(failure);
    expect(JSON.stringify(error.toJSON())).not.toContain('/private');
  });

  test('an unknown task is an answer: the detail resolves null', async () => {
    expect(await call(router(() => Promise.resolve(null)).detail, { threadId })).toBeNull();
  });

  test('a list answer is the dataset itself, never an envelope', async () => {
    await withLoggedErrors(async () => {
      const envelope = { ok: false, error: { tag: 'Unavailable', message: 'A legacy envelope.' } };
      const error = await rejection(call(router(() => Promise.resolve(envelope)).list, query));
      expect(error.toJSON()).toMatchObject(definedUnavailable(expect.stringContaining('does not fit')));
    });
  });

  test('tells a broken reader apart from an answer that does not fit the contract', async () => {
    await withLoggedErrors(async () => {
      const broken = await rejection(
        call(router(() => Promise.reject(new Error('module failed to load'))).list, query),
      );
      const misfit = await rejection(
        call(router(() => Promise.resolve({ unexpected: true })).detail, {
          threadId,
        }),
      );
      expect(broken.toJSON()).toMatchObject(definedUnavailable(expect.stringContaining('failed while reading tasks')));
      expect(misfit.toJSON()).toMatchObject(definedUnavailable(expect.stringContaining('does not fit')));
      expect(JSON.stringify(broken.toJSON())).not.toContain('module failed to load');
    });
  });

  test('logs the cause each failure answer points to', async () => {
    await withLoggedErrors(async (logged) => {
      const readerFailure = new Error('module failed to load');
      const broken = await rejection(call(router(() => Promise.reject(readerFailure)).list, query));
      expect(broken.message).toContain('its output names the cause');
      expect(broken.cause).toBe(readerFailure);
      expect(logged).toHaveBeenLastCalledWith('Work threads read failed', readerFailure);

      const misfit = await rejection(call(router(() => Promise.resolve({ unexpected: true })).detail, { threadId }));
      expect(misfit.message).toContain('its output names the cause');
      expect(logged).toHaveBeenCalledTimes(2);
      expect(logged.mock.calls[1]?.[0]).toBe('Work threads read answered outside the contract');
      expect(logged.mock.calls[1]?.[1]).toBeInstanceOf(Error);
    });
  });

  test('logs why a task command could not be recorded', async () => {
    await withLoggedErrors(async (logged) => {
      const commandFailure = new Error('engine refused the command');
      const command = {
        commandId: '10000000-0000-4000-8000-000000000002',
        note: 'A note',
        op: 'set-note',
        threadId,
      } as const;
      await expect(call(router(() => Promise.reject(commandFailure)).command, command)).rejects.toThrow(
        'could not be recorded',
      );
      expect(logged).toHaveBeenLastCalledWith('Work threads command could not be recorded', commandFailure);
    });
  });

  test('re-throws cancellation instead of answering or logging a failure', async () => {
    await withLoggedErrors(async (logged) => {
      const controller = new AbortController();
      const pending = call(
        router(() => {
          controller.abort();
          return Promise.reject(new DOMException('Aborted', 'AbortError'));
        }).list,
        query,
        { signal: controller.signal },
      );
      await expect(pending).rejects.toThrow();
      expect(logged).not.toHaveBeenCalled();
    });
  });
});
