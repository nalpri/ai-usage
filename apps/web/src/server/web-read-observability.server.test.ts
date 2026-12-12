import { expect, test } from 'bun:test';
import {
  classifyExit,
  makeAiUsageWideEventResource,
  projectFailureCause,
  WideEventResourceService,
  WideEventSink,
} from '@ai-usage/effect-runtime';
import { ServedRevisionQueryError } from '@ai-usage/report-data/served-revision-query';
import { UsageEngineContractError } from '@ai-usage/usage-engine-control';
import { UsageEngineControlError } from '@ai-usage/usage-engine-control/client';
import { UsageEngineCommandCompletionError } from '@ai-usage/usage-engine-control/completion';
import { DelegationEngineConnectionError } from '@ai-usage/usage-engine-control/delegation-operations';
import { UsageEngineRendezvousError } from '@ai-usage/usage-engine-control/node';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import { ORPCError } from '@orpc/server';
import { Effect, Exit, Layer } from 'effect';
import { ReportRpcServiceError } from '../lib/server/rpc/report';
import { WorkAttentionReadError } from '../lib/server/rpc/work';
import { WorkAttemptsReadError, WorkEngineCommandError } from '../lib/server/rpc/work-attempts';
import { WorkThreadServiceUnavailableError } from '../lib/server/rpc/work-threads';
import { BoundedStdoutProcessError } from './bounded-stdout-process.server';
import {
  createWebReadObservabilityRuntime,
  WEB_ERROR_POLICY,
  webFailureCauseRules,
} from './web-read-observability.server';

test('acquires one web event sink for all reads and releases it once at shutdown', async () => {
  let acquisitions = 0;
  let releases = 0;
  const sinkLayer = Layer.effect(
    WideEventSink,
    Effect.acquireRelease(
      Effect.sync(() => {
        acquisitions += 1;
        return {
          diagnostics: () => Effect.succeed({ accepted: 0, dropped: 0, failed: 0 }),
          submit: () => Effect.void,
        };
      }),
      () =>
        Effect.sync(() => {
          releases += 1;
        }),
    ),
  );
  const resourceLayer = Layer.succeed(
    WideEventResourceService,
    makeAiUsageWideEventResource({ instanceId: 'web-read-test', nodeEnvironment: 'test', surface: 'web' }),
  );
  const runtime = await createWebReadObservabilityRuntime(Layer.merge(sinkLayer, resourceLayer));

  expect(await runtime.runEffect(WideEventSink.pipe(Effect.map(() => 'first')))).toBe('first');
  expect(await runtime.runEffect(WideEventResourceService.pipe(Effect.map(() => 'second')))).toBe('second');
  expect(acquisitions).toBe(1);
  expect(releases).toBe(0);

  await Promise.all([runtime.dispose(), runtime.dispose()]);

  expect(releases).toBe(1);
  await expect(runtime.runEffect(Effect.succeed('late'))).rejects.toThrow(
    'Web read observability has already stopped.',
  );
});

const PRIVATE_DB = '/private/db.sqlite';
const project = (value: unknown) => projectFailureCause(value, webFailureCauseRules);

test('projects each web failure class through its own closed field, never its message', () => {
  const store = project(
    new UsageStoreError({
      cause: new Error('Bearer private-token'),
      message: `readServedRevision ${PRIVATE_DB}: Bearer private-token`,
      operation: 'readServedRevision',
      reason: 'busy',
    }),
  );
  expect(store).toEqual({ code: 'busy', operation: 'readServedRevision', tag: 'UsageStoreError' });
  expect(
    project(new ServedRevisionQueryError({ message: `query ${PRIVATE_DB}`, reason: 'revision-mismatch' })),
  ).toEqual({ code: 'revision-mismatch', tag: 'ServedRevisionQueryError' });
  expect(project(new UsageEngineControlError('engine-unavailable', 'status', `No engine at ${PRIVATE_DB}`))).toEqual({
    code: 'engine-unavailable',
    tag: 'UsageEngineControlError',
  });
  expect(project(new UsageEngineContractError('protocol-mismatch', `Bad ${PRIVATE_DB}`))).toEqual({
    code: 'protocol-mismatch',
    tag: 'UsageEngineContractError',
  });
  expect(project(new UsageEngineCommandCompletionError('merge-store-failed', `Merge ${PRIVATE_DB}`))).toEqual({
    code: 'merge-store-failed',
    tag: 'UsageEngineCommandCompletionError',
  });
  expect(project(new UsageEngineRendezvousError('target-mismatch', `Rendezvous ${PRIVATE_DB}`))).toEqual({
    code: 'target-mismatch',
    tag: 'UsageEngineRendezvousError',
  });
  expect(project(new DelegationEngineConnectionError('engine-unavailable', 'No engine.'))).toEqual({
    code: 'engine-unavailable',
    tag: 'DelegationEngineConnectionError',
  });
  expect(project(new ReportRpcServiceError('Unavailable', `Report ${PRIVATE_DB}`, 'report-store-busy'))).toEqual({
    code: 'report-store-busy',
    tag: 'ReportRpcServiceError',
  });
  expect(project(new BoundedStdoutProcessError('timed-out'))).toEqual({
    code: 'timed-out',
    tag: 'BoundedStdoutProcessError',
  });
  expect(project({ _tag: 'ORPCError', code: 'Unavailable' })).toEqual({ code: 'Unavailable', tag: 'ORPCError' });
  // The Work read failures are named: their messages and causes stay out of the event.
  expect(
    project(new WorkThreadServiceUnavailableError(`Store ${PRIVATE_DB}`, { cause: new Error(PRIVATE_DB) })),
  ).toEqual({ tag: 'WorkThreadServiceUnavailableError' });
  expect(project(new WorkAttentionReadError('IncompatibleStore', `Store ${PRIVATE_DB}`))).toEqual({
    code: 'IncompatibleStore',
    tag: 'WorkAttentionReadError',
  });
  expect(
    project(new WorkAttemptsReadError('IncompatibleStore', `Store ${PRIVATE_DB}`, { cause: new Error(PRIVATE_DB) })),
  ).toEqual({ code: 'IncompatibleStore', tag: 'WorkAttemptsReadError' });
  expect(
    project(new WorkEngineCommandError('EngineUnavailable', `Engine ${PRIVATE_DB}`, { cause: new Error(PRIVATE_DB) })),
  ).toEqual({ code: 'EngineUnavailable', tag: 'WorkEngineCommandError' });
  const serialized = JSON.stringify(store);
  expect(serialized).not.toContain('/private');
  expect(serialized).not.toContain('Bearer');
});

test('projects builtins by name and anything unlisted as unclassified', () => {
  expect(project(new TypeError(`Cannot read ${PRIVATE_DB}`))).toEqual({ tag: 'TypeError' });
  expect(project(new DOMException('aborted', 'AbortError'))).toEqual({ tag: 'AbortError' });
  // An ORPCError keeps the default `name` too: only its `_tag` stand-in reaches the ORPCError row.
  expect(project(new ORPCError('Unavailable', { message: PRIVATE_DB }))).toEqual({ tag: 'Error' });
  expect(project(`failed at ${PRIVATE_DB}`)).toEqual({ tag: 'unclassified' });
});

test('the web policy projects failures that no allowlisted tag names', () => {
  expect(classifyExit(Exit.fail(new BoundedStdoutProcessError('output-limit')), WEB_ERROR_POLICY)).toEqual({
    error: { code: 'output-limit', tag: 'BoundedStdoutProcessError' },
    outcome: 'failure',
  });
});
