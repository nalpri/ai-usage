import { describe, expect, test } from 'bun:test';
import type {
  WorkRoutingContext,
  WorkRoutingContractClient,
  WorkRoutingQualification,
} from '@ai-usage/web-contract/work-routing';
import { createORPCClient, ORPCError } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { RPCHandler } from '@orpc/server/fetch';
import { WorkEngineCommandError } from '../server/rpc/work-attempts';
import { createWorkRoutingRpcRouter, type WorkRoutingRpcDependencies } from '../server/rpc/work-routing';
import { WorkRequestError } from './work-attempts-client';
import {
  createWorkRoutingClient,
  createWorkRoutingQualifyClient,
  type WorkRoutingQualifyTransport,
  type WorkRoutingRpcTransport,
} from './work-routing-client';

const context: WorkRoutingContext = {
  configPath: null,
  declarationErrors: [],
  declarations: [],
  executorObservations: [],
  generatedAt: '2026-10-21T21:05:00.000Z',
  machineId: null,
  observationRead: { skipped: 0, truncated: false },
};

const qualification = {
  candidates: [],
  chosenCandidateId: null,
  executors: { outcome: 'success', refreshed: true },
  omittedCandidates: 0,
  qualifiedAt: '2026-10-22T08:00:00.000Z',
  reasons: ['Simulation only: no harness is started and no permission is granted.'],
  recommendation: { candidateId: null, kind: 'none', missing: null },
} satisfies WorkRoutingQualification;

const input = { target: { desktopSessionId: null, harness: 'claude', sourceSessionId: 'session-a' } };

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

/** The browser's path: the real RPC link against the real router, so the wire decides `defined`. */
const throughTheWire = (dependencies: Partial<WorkRoutingRpcDependencies>) => {
  const handler = new RPCHandler(
    createWorkRoutingRpcRouter({
      isDemo: () => Promise.resolve(false),
      qualify: () => Promise.resolve(qualification),
      readContext: () => Promise.resolve(context),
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
  const transport = createORPCClient<WorkRoutingContractClient>(link);
  return { context: createWorkRoutingClient(transport), qualify: createWorkRoutingQualifyClient(transport) };
};

/** A failure every request can meet before the server answers with a declared error. */
const undeclaredFailures = (privatePath: string) => [
  () => Promise.reject(new ORPCError('INTERNAL_SERVER_ERROR', { message: privatePath, status: 500 })),
  () => Promise.reject(new TypeError('Failed to fetch')),
  () => Promise.resolve({ databasePath: privatePath }),
];

describe('Work routing browser client', () => {
  test('answers the context and forwards the caller signal', async () => {
    const controller = new AbortController();
    let receivedInput: unknown;
    let receivedSignal: AbortSignal | undefined;
    const client = createWorkRoutingClient({
      context: (value, options) => {
        receivedInput = value;
        receivedSignal = options?.signal;
        return Promise.resolve(context);
      },
    });
    expect(await client.getContext({ signal: controller.signal })).toEqual(context);
    expect(receivedInput).toEqual({});
    expect(receivedSignal).toBe(controller.signal);
  });

  test('a defined error rejects as itself; anything else rejects with the fixed text', async () => {
    const demo = createWorkRoutingClient({
      context: () =>
        Promise.reject(new ORPCError('ForbiddenDemo', { data: {}, defined: true, message: 'Demo mode.', status: 500 })),
    });
    const defined = await rejectionOf(demo.getContext());
    expect(defined instanceof ORPCError && [defined.code, defined.defined, defined.message]).toEqual([
      'ForbiddenDemo',
      true,
      'Demo mode.',
    ]);
    const privatePath = '/private/store';
    for (const failingContext of undeclaredFailures(privatePath)) {
      const failure = await rejectionOf(
        createWorkRoutingClient({ context: failingContext } as unknown as WorkRoutingRpcTransport).getContext(),
      );
      expect(failure).toBeInstanceOf(WorkRequestError);
      expect(failure.message).toBe('Review routing context is unavailable.');
      expect(failure.message).not.toContain(privatePath);
    }
  });

  test('through the real RPC link, a context the server cannot read arrives as the defined Unavailable error', async () => {
    const failure = await rejectionOf(
      throughTheWire({ readContext: () => Promise.reject(new Error('/private/config refused')) }).context.getContext(),
    );
    expect(failure instanceof ORPCError && [failure.code, failure.defined, failure.message, failure.data]).toEqual([
      'Unavailable',
      true,
      'Review routing context could not be read safely.',
      { reason: 'work-routing-context-unavailable' },
    ]);
  });

  test('re-throws cancellation instead of reporting it as unavailable', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = createWorkRoutingClient({ context: () => Promise.resolve(context) });
    const failure = await rejectionOf(client.getContext({ signal: controller.signal }));
    expect(failure).not.toBeInstanceOf(WorkRequestError);
    expect(failure.name).toBe('AbortError');
  });
});

describe('Work routing qualification browser client (ADR 0057)', () => {
  test('posts each request to the engine path and answers the decision', async () => {
    const received: unknown[] = [];
    const client = createWorkRoutingQualifyClient({
      qualify: (value) => {
        received.push(value);
        return Promise.resolve(qualification);
      },
    });
    expect(await client.qualify(input)).toEqual(qualification);
    expect(await client.qualify(input)).toEqual(qualification);
    // No cache: two clicks are two engine qualifications.
    expect(received).toEqual([input, input]);

    const controller = new AbortController();
    controller.abort();
    expect((await rejectionOf(client.qualify(input, { signal: controller.signal }))).name).toBe('AbortError');
  });

  test('a defined error rejects as itself; anything else rejects with the fixed text', async () => {
    const demo = createWorkRoutingQualifyClient({
      qualify: () =>
        Promise.reject(new ORPCError('ForbiddenDemo', { data: {}, defined: true, message: 'Demo mode.', status: 500 })),
    });
    const defined = await rejectionOf(demo.qualify(input));
    expect(defined instanceof ORPCError && [defined.code, defined.message]).toEqual(['ForbiddenDemo', 'Demo mode.']);
    const privatePath = '/private/engine.sock';
    for (const qualify of [
      ...undeclaredFailures(privatePath),
      () => Promise.resolve({ ...qualification, windows: [] }),
    ]) {
      const failure = await rejectionOf(
        createWorkRoutingQualifyClient({ qualify } as unknown as WorkRoutingQualifyTransport).qualify(input),
      );
      expect(failure).toBeInstanceOf(WorkRequestError);
      expect(failure.message).toBe('The routing could not be qualified.');
    }
  });

  test('through the real RPC link, an engine that cannot qualify arrives as the defined EngineUnavailable error', async () => {
    const failure = await rejectionOf(
      throughTheWire({
        qualify: () =>
          Promise.reject(new WorkEngineCommandError('EngineUnavailable', 'The engine could not qualify the routing.')),
      }).qualify.qualify(input),
    );
    expect(failure instanceof ORPCError && [failure.code, failure.defined, failure.message]).toEqual([
      'EngineUnavailable',
      true,
      'The engine could not qualify the routing.',
    ]);
  });
});
