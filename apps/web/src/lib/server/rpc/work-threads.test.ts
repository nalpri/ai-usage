import { describe, expect, spyOn, test } from 'bun:test';
import type { WorkThreadsDetailOutput, WorkThreadsListOutput } from '@ai-usage/web-contract/work-threads';
import { call } from '@orpc/server';
import { createWorkThreadsRpcRouter } from './work-threads';

const query = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;
const threadId = '10000000-0000-4000-8000-000000000001';
const router = (answer: () => Promise<unknown>) =>
  createWorkThreadsRpcRouter({
    command: answer,
    detail: answer,
    list: answer,
  });

const messageOf = (output: WorkThreadsListOutput | WorkThreadsDetailOutput): string | null =>
  output.ok ? null : output.error.message;

const withLoggedErrors = async (run: (logged: ReturnType<typeof spyOn>) => Promise<void>): Promise<void> => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await run(logged);
  } finally {
    logged.mockRestore();
  }
};

describe('Work threads RPC server reads', () => {
  test('forwards the reader’s own typed failure', async () => {
    const failure = { ok: false, error: { tag: 'NotFound', message: 'This task could not be found.' } } as const;
    expect(await call(router(() => Promise.resolve(failure)).list, query)).toEqual(failure);
  });

  test('tells a broken reader apart from an answer that does not fit the contract', async () => {
    await withLoggedErrors(async () => {
      const broken = await call(router(() => Promise.reject(new Error('module failed to load'))).list, query);
      const misfit = await call(router(() => Promise.resolve({ ok: true, data: { unexpected: true } })).detail, {
        threadId,
      });
      expect(messageOf(broken)).toContain('failed while reading tasks');
      expect(messageOf(misfit)).toContain('does not fit');
      expect(JSON.stringify(broken)).not.toContain('module failed to load');
    });
  });

  test('logs the cause each failure answer points to', async () => {
    await withLoggedErrors(async (logged) => {
      const readerFailure = new Error('module failed to load');
      const broken = await call(router(() => Promise.reject(readerFailure)).list, query);
      expect(messageOf(broken)).toContain('its output names the cause');
      expect(logged).toHaveBeenLastCalledWith('Work threads read failed', readerFailure);

      const misfit = await call(router(() => Promise.resolve({ ok: true, data: { unexpected: true } })).detail, {
        threadId,
      });
      expect(messageOf(misfit)).toContain('its output names the cause');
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
