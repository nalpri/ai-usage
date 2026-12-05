import { expect, test } from 'bun:test';
import { sourceControlBounds } from '@ai-usage/report-core/source-control';
import {
  executeUsageEngineCommandToCompletion,
  USAGE_ENGINE_COMMAND_COMPLETION_TIMEOUT_MS,
  usageEngineCommandCompletionCeilingMs,
} from './completion';
import { parseUsageEngineCommandResult, parseUsageEngineEvent, USAGE_ENGINE_PROTOCOL_VERSION } from './contracts';
import { fixtureInstanceId, fixtureStatus } from './test-fixtures';
import { createInMemoryUsageEngineControlClient } from './testing';

test('subscribes before admission and returns the exact completion without a later status read', async () => {
  let adapter: ReturnType<typeof createInMemoryUsageEngineControlClient>;
  adapter = createInMemoryUsageEngineControlClient({
    execute: (command, commandId) => {
      adapter.publish(
        parseUsageEngineEvent({
          completion: {
            command: command.command,
            commandId,
            completedAt: '2026-07-30T10:00:01.000Z',
            output: { kind: 'none' },
            state: 'succeeded',
          },
          event: 'command-completed',
          eventId: 'completion:1',
          instanceId: fixtureInstanceId,
          sequence: 1,
        }),
      );
      return parseUsageEngineCommandResult({
        admission: 'accepted',
        commandId,
        instanceId: fixtureInstanceId,
        ok: true,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      });
    },
    status: fixtureStatus(),
  });

  const completion = await executeUsageEngineCommandToCompletion(
    adapter.client,
    { command: 'replace-project-aliases', projectAliases: [] },
    { commandId: 'exact-command', expectedStoreSchemaVersion: 1 },
  );

  expect(completion).toMatchObject({ commandId: 'exact-command', state: 'succeeded' });
  adapter.dispose();
});

test('best-effort cancels the exact admitted command when completion times out', async () => {
  const adapter = createInMemoryUsageEngineControlClient({ status: fixtureStatus() });

  await expect(
    executeUsageEngineCommandToCompletion(
      adapter.client,
      { command: 'publish' },
      { commandId: 'timed-command', expectedStoreSchemaVersion: 1, timeoutMs: 10 },
    ),
  ).rejects.toMatchObject({ code: 'timeout' });
  expect(adapter.cancellations).toEqual(['timed-command']);
  adapter.dispose();
});

test('does not let cancellation failure mask the original caller abort', async () => {
  const adapter = createInMemoryUsageEngineControlClient({
    cancelCommand: () => {
      throw new Error('synthetic cancellation failure');
    },
    status: fixtureStatus(),
  });
  const controller = new AbortController();
  const completion = executeUsageEngineCommandToCompletion(
    adapter.client,
    { command: 'publish' },
    { commandId: 'aborted-command', expectedStoreSchemaVersion: 1, signal: controller.signal },
  );
  await Promise.resolve();
  controller.abort();

  await expect(completion).rejects.toMatchObject({ code: 'aborted' });
  expect(adapter.cancellations).toEqual(['aborted-command']);
  adapter.dispose();
});

test('aborts a non-cooperative cancellation request at the best-effort deadline', async () => {
  const adapter = createInMemoryUsageEngineControlClient({ status: fixtureStatus() });
  let cancellationSignal: AbortSignal | undefined;
  const control = {
    ...adapter.client,
    cancelCommand: (_commandId: string, options: { readonly signal?: AbortSignal } = {}) =>
      new Promise<never>((_resolve, reject) => {
        cancellationSignal = options.signal;
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
      }),
  };
  const startedAt = Date.now();

  await expect(
    executeUsageEngineCommandToCompletion(
      control,
      { command: 'publish' },
      { commandId: 'bounded-cancellation', expectedStoreSchemaVersion: 1, timeoutMs: 10 },
    ),
  ).rejects.toMatchObject({ code: 'timeout' });

  expect(cancellationSignal?.aborted).toBe(true);
  expect(Date.now() - startedAt).toBeLessThan(2500);
  adapter.dispose();
});

/** A fake control that completes every admitted command at once. */
const completingControl = () => {
  let adapter: ReturnType<typeof createInMemoryUsageEngineControlClient>;
  adapter = createInMemoryUsageEngineControlClient({
    execute: (command, commandId) => {
      adapter.publish(
        parseUsageEngineEvent({
          completion: {
            command: command.command,
            commandId,
            completedAt: '2026-07-30T10:00:01.000Z',
            output: { kind: 'none' },
            state: 'succeeded',
          },
          event: 'command-completed',
          eventId: `completion:${commandId}`,
          instanceId: fixtureInstanceId,
          sequence: 1,
        }),
      );
      return parseUsageEngineCommandResult({
        admission: 'accepted',
        commandId,
        instanceId: fixtureInstanceId,
        ok: true,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      });
    },
    status: fixtureStatus(),
  });
  return adapter;
};

test('a collection command may wait longer than one source run; every other command keeps five minutes', () => {
  for (const command of [
    { command: 'run-source', sourceId: 'claude.sessions' },
    { command: 'run-all-enabled' },
    { command: 'collect-fresh-report', harness: null, includeCursor: false },
    { command: 'detect-all' },
  ] as const) {
    expect(usageEngineCommandCompletionCeilingMs(command)).toBeGreaterThan(sourceControlBounds.sourceRunTimeoutMs);
  }
  expect(usageEngineCommandCompletionCeilingMs({ command: 'run-source', sourceId: 'claude.sessions' })).toBe(
    sourceControlBounds.sourceRunTimeoutMs + 2 * 60_000,
  );
  expect(usageEngineCommandCompletionCeilingMs({ command: 'publish' })).toBe(5 * 60_000);
  expect(usageEngineCommandCompletionCeilingMs({ command: 'set-machine-label', label: 'Desk' })).toBe(
    USAGE_ENGINE_COMMAND_COMPLETION_TIMEOUT_MS,
  );
});

test('accepts a completion timeout beyond five minutes for a collection command only', async () => {
  const adapter = completingControl();
  const completion = await executeUsageEngineCommandToCompletion(
    adapter.client,
    { command: 'run-source', sourceId: 'claude.sessions' },
    { commandId: 'long-collection', expectedStoreSchemaVersion: 1, timeoutMs: 11 * 60_000 },
  );
  expect(completion).toMatchObject({ commandId: 'long-collection', state: 'succeeded' });

  await expect(
    executeUsageEngineCommandToCompletion(
      adapter.client,
      { command: 'set-machine-label', label: 'Desk' },
      { commandId: 'long-label', expectedStoreSchemaVersion: 1, timeoutMs: 11 * 60_000 },
    ),
  ).rejects.toThrow('options are invalid');
  adapter.dispose();
});
