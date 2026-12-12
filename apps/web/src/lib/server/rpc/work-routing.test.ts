import { describe, expect, test } from 'bun:test';
import type { WorkRoutingContext, WorkRoutingQualification } from '@ai-usage/web-contract/work-routing';
import { ORPCError } from '@orpc/client';
import { call } from '@orpc/server';
import { WorkEngineCommandError } from './work-attempts';
import { createWorkRoutingRpcRouter, type WorkRoutingRpcDependencies } from './work-routing';

const context: WorkRoutingContext = {
  configPath: '/home/operator/.config/ai-usage/config.json',
  declarationErrors: [],
  declarations: [],
  executorObservations: [],
  generatedAt: '2026-10-21T21:05:00.000Z',
  machineId: 'machine-a',
  observationRead: { skipped: 0, truncated: false },
};

const router = (dependencies: Partial<WorkRoutingRpcDependencies>) =>
  createWorkRoutingRpcRouter({
    isDemo: () => Promise.resolve(false),
    qualify: () => Promise.reject(new Error('qualify is not part of this test')),
    readContext: () => Promise.resolve(context),
    ...dependencies,
  });

const catchError = async (operation: Promise<unknown>): Promise<unknown> => {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error('Expected operation to fail.');
};

describe('Work routing RPC server adapter', () => {
  test('returns the exact bounded context and forwards cancellation', async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    const routes = router({
      readContext: (signal) => {
        receivedSignal = signal;
        return Promise.resolve(context);
      },
    });
    expect(await call(routes.context, {}, { signal: controller.signal })).toEqual(context);
    expect(receivedSignal).toBe(controller.signal);
  });

  test('rejects demo mode before reading anything', async () => {
    let reads = 0;
    const routes = router({
      isDemo: () => Promise.resolve(true),
      readContext: () => {
        reads += 1;
        return Promise.resolve(context);
      },
    });
    const error = await catchError(call(routes.context, {}));
    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe('ForbiddenDemo');
    expect(reads).toBe(0);
  });

  test('relays the engine qualification and turns failures into declared errors (ADR 0057)', async () => {
    const qualification: WorkRoutingQualification = {
      candidates: [],
      chosenCandidateId: null,
      executors: { outcome: 'success', refreshed: true },
      omittedCandidates: 0,
      qualifiedAt: '2026-10-22T08:00:00.000Z',
      reasons: ['Simulation only: no harness is started and no permission is granted.'],
      recommendation: { candidateId: null, kind: 'none', missing: null },
    };
    const inputs: unknown[] = [];
    const input = { target: { harness: 'claude', sourceSessionId: 'session-a' } };
    const routes = router({
      qualify: (value) => {
        inputs.push(value);
        return Promise.resolve(qualification);
      },
    });
    expect(await call(routes.qualify, input)).toEqual(qualification);
    expect(inputs).toEqual([input]);
    const thrown = new Error('/private/engine.sock refused');
    for (const qualify of [() => Promise.reject(thrown), () => Promise.resolve({ ...qualification, windows: [] })]) {
      const error = await catchError(call(router({ qualify }).qualify, input));
      expect(error).toBeInstanceOf(ORPCError);
      const failure = error as ORPCError<string, unknown>;
      expect(failure.toJSON()).toMatchObject({
        code: 'EngineUnavailable',
        data: {},
        defined: true,
        message: 'The routing could not be qualified.',
      });
      expect(failure.cause).toBeDefined();
      expect(JSON.stringify(failure.toJSON())).not.toContain('/private');
    }
    for (const tag of ['EngineUnavailable', 'ForbiddenDemo'] as const) {
      const worded = new WorkEngineCommandError(tag, `Qualify: ${tag}.`, { cause: thrown });
      const error = (await catchError(
        call(router({ qualify: () => Promise.reject(worded) }).qualify, input),
      )) as ORPCError<string, unknown>;
      expect(error.toJSON()).toMatchObject({ code: tag, data: {}, defined: true, message: `Qualify: ${tag}.` });
      expect(error.cause).toBe(worded);
    }
    const controller = new AbortController();
    const abort = new DOMException('aborted', 'AbortError');
    const cancelled = await catchError(
      call(
        router({
          qualify: () => {
            controller.abort(abort);
            return Promise.reject(abort);
          },
        }).qualify,
        input,
        { signal: controller.signal },
      ),
    );
    expect(cancelled).toBe(abort);
  });

  test('sanitizes malformed or failed reads without leaking paths, and keeps the cause on the server', async () => {
    const privatePath = '/private/usage-store.sqlite';
    const thrown = new Error(`Invalid ai-usage config: ${privatePath}`);
    for (const readContext of [
      () => Promise.resolve({ ...context, databasePath: privatePath }),
      () => Promise.reject(thrown),
    ]) {
      const error = await catchError(call(router({ readContext }).context, {}));
      expect(error).toBeInstanceOf(ORPCError);
      const failure = error as ORPCError<string, unknown>;
      expect(failure.toJSON()).toMatchObject({
        code: 'Unavailable',
        data: { reason: 'work-routing-context-unavailable' },
        defined: true,
        message: 'Review routing context could not be read safely.',
      });
      expect(failure.cause).toBeDefined();
      expect(JSON.stringify(failure.toJSON())).not.toContain(privatePath);
    }
    const failure = (await catchError(
      call(router({ readContext: () => Promise.reject(thrown) }).context, {}),
    )) as ORPCError<string, unknown>;
    expect(failure.cause).toBe(thrown);
  });
});
