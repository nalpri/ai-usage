import { describe, expect, type Mock, spyOn, test } from 'bun:test';
import {
  makeCaptureWideEventSink,
  makeTestWideEventSinkLayer,
  type WideEventSinkShape,
  type WideEventSnapshot,
} from '@ai-usage/effect-runtime';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';
import { createWebReadObservabilityRuntime } from '../../../server/web-read-observability.server';
import { createWebRpcClient } from '../../rpc/client';
import {
  createWebReadObservabilityRuntimeRegistry,
  type WebReadObservabilityRuntimeRegistry,
  webReadObservabilityRuntimeRegistry,
} from '../observability/web-read-runtime-registry.server';
import { createWebRpcHttpHandler } from './handler.server';
import { createInProcessWebRpcClient } from './in-process-client.server';
import {
  observeRpcProcedure,
  observeUnexpectedServerError,
  printServerErrorLikeSvelteKit,
} from './procedure-observation.server';
import type { WebRpcRouterDependencies } from './router';
import { WorkEngineCommandError } from './work-attempts';

const PRIVATE_PATH = '/private/db.sqlite';
const CREDENTIAL = 'Bearer private-token';

const unavailable = (): Promise<never> => Promise.reject(new Error('Synthetic deep service unavailable.'));

const services = <Services>(overrides: object = {}): Services =>
  new Proxy(overrides, {
    get: (target, property) => (Reflect.has(target, property) ? Reflect.get(target, property) : unavailable),
  }) as Services;

const dependencies = (overrides: Partial<WebRpcRouterDependencies> = {}): WebRpcRouterDependencies => ({
  delegation: services(),
  report: services(),
  session: services(),
  skills: { preflight: () => ({ allowed: false, tag: 'ForbiddenDemo' }), selectCapability: () => services() },
  sync: services(),
  work: services(),
  workAttempts: services(),
  workRouting: services(),
  workThreads: services(),
  ...overrides,
});

interface RecordedResponse {
  readonly body: string;
  readonly status: number;
}

/** The browser's path: the real RPCLink against the real `/rpc` handler, recording each raw answer. */
const httpClientWith = (createDependencies: () => Promise<WebRpcRouterDependencies>) => {
  const responses: RecordedResponse[] = [];
  const handler = createWebRpcHttpHandler({ createDependencies });
  const client = createWebRpcClient({
    fetch: async (request) => {
      const headers = new Headers(request.headers);
      headers.set('host', '127.0.0.1:3000');
      headers.set('origin', 'http://127.0.0.1:3000');
      headers.set('sec-fetch-site', 'same-origin');
      const response = await handler(new Request(request, { headers }));
      responses.push({ body: await response.clone().text(), status: response.status });
      return response;
    },
    url: 'http://127.0.0.1:3000/rpc',
  });
  return { client, responses };
};

const httpClient = (routerDependencies: WebRpcRouterDependencies) =>
  httpClientWith(() => Promise.resolve(routerDependencies));

const inProcessClient = (routerDependencies: WebRpcRouterDependencies) =>
  createInProcessWebRpcClient(new Request('http://127.0.0.1:3000/', { headers: { host: '127.0.0.1:3000' } }), {
    createDependencies: () => Promise.resolve(routerDependencies),
    runtimeMode: 'live',
  });

const settle = async (call: () => Promise<unknown>): Promise<void> => {
  try {
    await call();
  } catch {
    // The answer under test is the recorded response or the event, not the client's error.
  }
};

/** Server failures are logged; a test that provokes one asserts the log instead of printing it. */
const withLoggedErrors = async (run: (logged: Mock<typeof console.error>) => Promise<void>): Promise<void> => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await run(logged);
  } finally {
    logged.mockRestore();
  }
};

const captureRuntime = async (sink: WideEventSinkShape = makeCaptureWideEventSink()) =>
  await createWebReadObservabilityRuntime(makeTestWideEventSinkLayer(sink));

/** Installs a capturing runtime in the process-wide slot both RPC callers read, for one test only. */
const withProcessEvents = async (run: (events: () => readonly WideEventSnapshot[]) => Promise<void>) => {
  const sink = makeCaptureWideEventSink();
  const runtime = await captureRuntime(sink);
  const installed = webReadObservabilityRuntimeRegistry.install(runtime);
  try {
    if (installed !== runtime) {
      throw new Error('Another web observability runtime is still installed; its events would hide these.');
    }
    await run(() => sink.events());
  } finally {
    webReadObservabilityRuntimeRegistry.remove(runtime);
    await runtime.dispose();
  }
};

/** A private registry for direct calls, so a test never depends on the process-wide slot. */
const withLocalEvents = async (
  run: (registry: WebReadObservabilityRuntimeRegistry, events: () => readonly WideEventSnapshot[]) => Promise<void>,
) => {
  const sink = makeCaptureWideEventSink();
  const runtime = await captureRuntime(sink);
  const registry = createWebReadObservabilityRuntimeRegistry();
  registry.install(runtime);
  try {
    await run(registry, () => sink.events());
  } finally {
    await runtime.dispose();
  }
};

const leakedPrivateText = (events: readonly WideEventSnapshot[]): string[] => {
  const serialized = JSON.stringify(events);
  return [PRIVATE_PATH, '/private', 'Bearer', 'private-token', 'http://', '?secret'].filter((leaked) =>
    serialized.includes(leaked),
  );
};

const storeRejection = (): UsageStoreError =>
  new UsageStoreError({
    cause: new Error(CREDENTIAL),
    message: `readServedRevision ${PRIVATE_PATH}: ${CREDENTIAL}`,
    operation: 'readServedRevision',
    reason: 'busy',
  });

describe('web.rpc procedure events', () => {
  test('a successful procedure emits one event per call on both callers', async () => {
    const routerDependencies = dependencies({
      report: services({ getReportPerfEnabled: () => Promise.resolve(true) }),
    });
    await withProcessEvents(async (events) => {
      expect(await httpClient(routerDependencies).client.runtime.reportPerfEnabled({})).toBe(true);
      expect(await (await inProcessClient(routerDependencies)).runtime.reportPerfEnabled({})).toBe(true);

      expect(
        events().map(({ annotations, boundary, error, outcome }) => ({ annotations, boundary, error, outcome })),
      ).toEqual([
        {
          annotations: { caller: 'http', procedure: '/runtime/reportPerfEnabled', transport: 'query' },
          boundary: 'web.rpc',
          error: null,
          outcome: 'success',
        },
        {
          annotations: { caller: 'in-process', procedure: '/runtime/reportPerfEnabled', transport: 'query' },
          boundary: 'web.rpc',
          error: null,
          outcome: 'success',
        },
      ]);
    });
  });

  test('a mapped service rejection keeps its response bytes and carries the projected cause', async () => {
    const routerDependencies = dependencies({
      report: services({ getReportRevisionManifest: () => Promise.reject(storeRejection()) }),
    });
    const unobserved = httpClient(routerDependencies);
    await settle(() => unobserved.client.report.revisionManifest({}));

    await withProcessEvents(async (events) => {
      const observed = httpClient(routerDependencies);
      await settle(() => observed.client.report.revisionManifest({}));

      const expected = {
        body: '{"json":{"defined":true,"code":"Unavailable","status":500,"message":"The report manifest is temporarily unavailable.","data":{}}}',
        status: 500,
      };
      expect(unobserved.responses).toEqual([expected]);
      expect(observed.responses).toEqual([expected]);
      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({
        annotations: {
          caller: 'http',
          procedure: '/report/revisionManifest',
          rpcErrorCode: 'Unavailable',
          status: 500,
          transport: 'query',
        },
        boundary: 'web.rpc',
        error: { code: 'busy', operation: 'readServedRevision', tag: 'UsageStoreError' },
        outcome: 'degraded',
      });
      expect(leakedPrivateText(events())).toEqual([]);
    });
  });

  const storeRejectedReads: readonly {
    readonly body: string;
    readonly call: (client: ReturnType<typeof httpClient>['client']) => Promise<unknown>;
    readonly dependencies: Partial<WebRpcRouterDependencies>;
    readonly name: string;
    readonly procedure: string;
  }[] = [
    {
      body: '{"json":{"defined":true,"code":"Unavailable","status":500,"message":"Session detail could not be read safely.","data":{"reason":"session-detail-unavailable"}}}',
      call: (client) => client.session.detail({ revision: 'revision-1', rowId: 'row-1' }),
      dependencies: { session: services({ getDetail: () => Promise.reject(storeRejection()) }) },
      name: 'session detail',
      procedure: '/session/detail',
    },
    {
      body: '{"json":{"defined":true,"code":"Unavailable","status":500,"message":"Sync fleet data could not be read safely.","data":{"reason":"sync-fleet-unavailable"}}}',
      call: (client) => client.sync.fleet({}),
      dependencies: { sync: services({ getFleet: () => Promise.reject(storeRejection()) }) },
      name: 'sync fleet',
      procedure: '/sync/fleet',
    },
    {
      body: '{"json":{"defined":true,"code":"Unavailable","status":500,"message":"Delegation settings could not be read safely.","data":{"reason":"delegation-settings-unavailable"}}}',
      call: (client) => client.delegation.settings({}),
      dependencies: { delegation: services({ readSettings: () => Promise.reject(storeRejection()) }) },
      name: 'delegation settings',
      procedure: '/delegation/settings',
    },
    {
      body: '{"json":{"defined":true,"code":"Unavailable","status":500,"message":"Review routing context could not be read safely.","data":{"reason":"work-routing-context-unavailable"}}}',
      call: (client) => client.workRouting.context({}),
      dependencies: {
        workRouting: services({
          isDemo: () => Promise.resolve(false),
          readContext: () => Promise.reject(storeRejection()),
        }),
      },
      name: 'work-routing context',
      procedure: '/workRouting/context',
    },
  ];

  for (const read of storeRejectedReads) {
    test(`a ${read.name} read the store refuses keeps its response bytes and carries the projected cause`, async () => {
      const routerDependencies = dependencies(read.dependencies);
      const unobserved = httpClient(routerDependencies);
      await settle(() => read.call(unobserved.client));

      await withProcessEvents(async (events) => {
        const observed = httpClient(routerDependencies);
        await settle(() => read.call(observed.client));

        const expected = { body: read.body, status: 500 };
        expect(unobserved.responses).toEqual([expected]);
        expect(observed.responses).toEqual([expected]);
        expect(events()).toHaveLength(1);
        expect(events()[0]).toMatchObject({
          annotations: { caller: 'http', procedure: read.procedure, rpcErrorCode: 'Unavailable', status: 500 },
          boundary: 'web.rpc',
          error: { code: 'busy', operation: 'readServedRevision', tag: 'UsageStoreError' },
          outcome: 'degraded',
        });
        expect(leakedPrivateText(events())).toEqual([]);
      });
    });
  }

  test('an engine command that cannot run answers EngineUnavailable and carries its projected cause', async () => {
    const routerDependencies = dependencies({
      workAttempts: services({
        start: () =>
          Promise.reject(
            new WorkEngineCommandError(
              'EngineUnavailable',
              'The engine could not start the review; it may be stopped or busy.',
              { cause: storeRejection() },
            ),
          ),
      }),
    });
    await withProcessEvents(async (events) => {
      const observed = httpClient(routerDependencies);
      await settle(() =>
        observed.client.workAttempts.start({
          action: 'read-only-review',
          candidateId: 'declared:["m","claude-code","a"]',
          target: { harness: 'claude', sourceSessionId: 's' },
        }),
      );

      expect(observed.responses).toEqual([
        {
          body: '{"json":{"defined":true,"code":"EngineUnavailable","status":500,"message":"The engine could not start the review; it may be stopped or busy.","data":{}}}',
          status: 500,
        },
      ]);
      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({
        annotations: {
          caller: 'http',
          procedure: '/workAttempts/start',
          rpcErrorCode: 'EngineUnavailable',
          status: 500,
          transport: 'mutation',
        },
        boundary: 'web.rpc',
        error: { code: 'EngineUnavailable', tag: 'WorkEngineCommandError' },
        outcome: 'degraded',
      });
      expect(leakedPrivateText(events())).toEqual([]);
    });
  });

  test('a declared error thrown without a cause names its code and public reason', async () => {
    const routerDependencies = dependencies({ workRouting: services({ isDemo: () => Promise.resolve(true) }) });
    await withProcessEvents(async (events) => {
      await settle(async () => (await inProcessClient(routerDependencies)).workRouting.context({}));

      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({
        annotations: {
          caller: 'in-process',
          procedure: '/workRouting/context',
          rpcErrorCode: 'ForbiddenDemo',
          rpcErrorReason: 'demo-read-only',
          status: 500,
        },
        error: { code: 'ForbiddenDemo', tag: 'ORPCError' },
        outcome: 'degraded',
      });
    });
  });

  test('an undeclared throw keeps its 500 answer and records only the builtin name', async () => {
    const routerDependencies = dependencies({
      // The demo check runs outside the procedure's own catch, so its failure reaches oRPC raw.
      workRouting: services({ isDemo: () => Promise.reject(new Error(`${PRIVATE_PATH} ${CREDENTIAL}`)) }),
    });
    await withLoggedErrors(async (logged) => {
      const unobserved = httpClient(routerDependencies);
      await settle(() => unobserved.client.workRouting.context({}));

      await withProcessEvents(async (events) => {
        const observed = httpClient(routerDependencies);
        await settle(() => observed.client.workRouting.context({}));

        expect(observed.responses).toEqual(unobserved.responses);
        expect(observed.responses[0]?.status).toBe(500);
        expect(events()).toHaveLength(1);
        expect(events()[0]).toMatchObject({
          annotations: { caller: 'http', procedure: '/workRouting/context', status: 500 },
          error: { tag: 'Error' },
          outcome: 'failure',
        });
        expect(events()[0]?.annotations).not.toHaveProperty('rpcErrorCode');
        expect(leakedPrivateText(events())).toEqual([]);
      });
      // The named server-output line of each procedure failure is unchanged.
      expect(logged.mock.calls.map(([message]) => message)).toEqual([
        'RPC procedure workRouting.context failed',
        'RPC procedure workRouting.context failed',
      ]);
    });
  });

  test('an in-process mutation refused before it runs emits no event', async () => {
    let writes = 0;
    const routerDependencies = dependencies({
      sync: services({
        setMachineLabel: () => {
          writes += 1;
          return Promise.resolve({});
        },
      }),
    });
    await withProcessEvents(async (events) => {
      await settle(async () => (await inProcessClient(routerDependencies)).sync.setMachineLabel({ label: 'Desk' }));
      expect(writes).toBe(0);
      expect(events()).toEqual([]);
    });
  });

  test('without a runtime the procedure answers unobserved and its own failure passes through intact', async () => {
    const registry = createWebReadObservabilityRuntimeRegistry();
    const observe = observeRpcProcedure('http', { registry });
    const failure = new Error('procedure failure');

    expect(await observe({ next: () => Promise.resolve('answer'), path: ['runtime', 'reportPerfEnabled'] })).toBe(
      'answer',
    );
    await expect(observe({ next: () => Promise.reject(failure), path: ['runtime', 'reportPerfEnabled'] })).rejects.toBe(
      failure,
    );
  });

  test('an observed procedure failure reaches oRPC as the same value', async () => {
    await withLocalEvents(async (registry, events) => {
      const failure = new Error('procedure failure');
      await expect(
        observeRpcProcedure('http', { registry })({
          next: () => Promise.reject(failure),
          path: ['runtime', 'reportPerfEnabled'],
        }),
      ).rejects.toBe(failure);
      expect(events()).toHaveLength(1);
    });
  });

  test('a stopped runtime runs the procedure once, unobserved', async () => {
    const runtime = await captureRuntime();
    const registry = createWebReadObservabilityRuntimeRegistry();
    registry.install(runtime);
    await runtime.dispose();
    let calls = 0;

    const answer = await observeRpcProcedure('in-process', { registry })({
      next: () => {
        calls += 1;
        return Promise.resolve('answer');
      },
      path: ['runtime', 'reportPerfEnabled'],
    });

    expect(answer).toBe('answer');
    expect(calls).toBe(1);
  });

  test('a procedure cancelled by its caller is interrupted, not failed', async () => {
    await withLocalEvents(async (registry, events) => {
      const controller = new AbortController();
      await settle(() =>
        observeRpcProcedure('http', { registry })({
          next: () => {
            controller.abort();
            return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
          },
          path: ['workRouting', 'context'],
          signal: controller.signal,
        }),
      );
      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({ error: null, outcome: 'interrupted' });
    });
  });

  test('an unknown procedure path is recorded as unknown', async () => {
    await withLocalEvents(async (registry, events) => {
      await observeRpcProcedure('in-process', { registry })({
        next: () => Promise.resolve(null),
        path: ['not', 'declared'],
      });
      expect(events()[0]?.annotations).toEqual({ caller: 'in-process', procedure: 'unknown', transport: 'unknown' });
    });
  });
});

const errorEvent = (url: string) => ({
  request: new Request(url, { method: 'POST' }),
  route: { id: '/sessions/[sessionId]' },
  url: new URL(url),
});

describe('web.unexpected-error events', () => {
  const PRIVATE_URL = `http://127.0.0.1:3000/sessions/private-session?secret=${encodeURIComponent(CREDENTIAL)}`;

  test('an unknown server error emits one event with the route pattern and no URL or message', async () => {
    await withLocalEvents(async (registry, events) => {
      await observeUnexpectedServerError(
        { error: new TypeError(`${PRIVATE_PATH} ${CREDENTIAL}`), event: errorEvent(PRIVATE_URL), kind: 'unknown' },
        { registry },
      );
      await observeUnexpectedServerError(
        { error: 'thrown string', event: { ...errorEvent(PRIVATE_URL), route: { id: null } }, kind: 'unknown' },
        { registry },
      );

      expect(
        events().map(({ annotations, boundary, error, outcome }) => ({ annotations, boundary, error, outcome })),
      ).toEqual([
        {
          annotations: { method: 'POST', routeId: '/sessions/[sessionId]', status: 500 },
          boundary: 'web.unexpected-error',
          error: { tag: 'TypeError' },
          outcome: 'failure',
        },
        {
          annotations: { method: 'POST', routeId: 'unmatched', status: 500 },
          boundary: 'web.unexpected-error',
          error: { tag: 'unclassified' },
          outcome: 'failure',
        },
      ]);
      expect(leakedPrivateText(events())).toEqual([]);
      expect(JSON.stringify(events())).not.toContain('private-session');
    });
  });

  test('a request whose router dependencies cannot be created answers 500 as before and emits one event', async () => {
    const failingSetup = () => Promise.reject(storeRejection());
    await withLoggedErrors(async (logged) => {
      const unobserved = httpClientWith(failingSetup);
      await settle(() => unobserved.client.report.revisionManifest({}));

      await withProcessEvents(async (events) => {
        const observed = httpClientWith(failingSetup);
        await settle(() => observed.client.report.revisionManifest({}));

        const expected = {
          body: '{"error":{"message":"The RPC operation is temporarily unavailable.","tag":"Unavailable"},"ok":false}',
          status: 500,
        };
        expect(unobserved.responses).toEqual([expected]);
        expect(observed.responses).toEqual([expected]);
        expect(
          events().map(({ annotations, boundary, error, outcome }) => ({ annotations, boundary, error, outcome })),
        ).toEqual([
          {
            annotations: { method: 'GET', routeId: '/rpc/[...rest]', status: 500 },
            boundary: 'web.unexpected-error',
            error: { code: 'busy', operation: 'readServedRevision', tag: 'UsageStoreError' },
            outcome: 'failure',
          },
        ]);
        expect(leakedPrivateText(events())).toEqual([]);
      });
      // The server-output line that names the cause is unchanged.
      expect(logged.mock.calls.map(([message]) => message)).toEqual([
        'RPC request failed before it could answer',
        'RPC request failed before it could answer',
      ]);
    });
  });

  test('framework, app and validation errors emit nothing', async () => {
    await withLocalEvents(async (registry, events) => {
      const event = errorEvent(PRIVATE_URL);
      await observeUnexpectedServerError(
        { error: { message: 'Not Found', status: 404 }, event, kind: 'framework' },
        {
          registry,
        },
      );
      await observeUnexpectedServerError({ error: { message: 'Gone' }, event, kind: 'app' }, { registry });
      await observeUnexpectedServerError(
        { error: { message: 'Bad', status: 400 }, event, kind: 'validation' },
        {
          registry,
        },
      );
      expect(events()).toEqual([]);
    });
  });

  test('a throwing sink, a stopped runtime or no runtime still resolve', async () => {
    const throwingSink: WideEventSinkShape = {
      diagnostics: () => Effect.succeed({ accepted: 0, dropped: 0, failed: 0 }),
      submit: () => {
        throw new Error('sink failure');
      },
    };
    const throwingRuntime = await captureRuntime(throwingSink);
    const throwingRegistry = createWebReadObservabilityRuntimeRegistry();
    throwingRegistry.install(throwingRuntime);
    const stoppedRegistry: WebReadObservabilityRuntimeRegistry = {
      ...createWebReadObservabilityRuntimeRegistry(),
      hasRuntime: () => true,
      runEffect: () => Promise.reject(new Error('Web read observability has already stopped.')),
    };
    const input = { error: new Error('boom'), event: errorEvent(PRIVATE_URL), kind: 'unknown' } as const;
    try {
      await expect(observeUnexpectedServerError(input, { registry: throwingRegistry })).resolves.toBeUndefined();
      await expect(observeUnexpectedServerError(input, { registry: stoppedRegistry })).resolves.toBeUndefined();
      await expect(
        observeUnexpectedServerError(input, { registry: createWebReadObservabilityRuntimeRegistry() }),
      ).resolves.toBeUndefined();
    } finally {
      await throwingRuntime.dispose();
    }
  });
});

describe('server error console output', () => {
  test('prints every stack of an unknown error chain, then a non-Error tail, as SvelteKit does', async () => {
    await withLoggedErrors((logged) => {
      const root = new Error('root failure', { cause: 'tail value' });
      const outer = new Error('outer failure', { cause: root });
      printServerErrorLikeSvelteKit({ error: outer, kind: 'unknown' });
      expect(logged.mock.calls).toEqual([[outer.stack], [root.stack], ['tail value']]);
      return Promise.resolve();
    });
  });

  test('prints validation issues and stays silent for app and framework errors', async () => {
    await withLoggedErrors((logged) => {
      const issues = [{ message: 'Expected a string', path: ['label'] }];
      printServerErrorLikeSvelteKit({ error: { message: 'Bad Request', status: 400 }, issues, kind: 'validation' });
      printServerErrorLikeSvelteKit({ error: { message: 'Not Found', status: 404 }, kind: 'framework' });
      printServerErrorLikeSvelteKit({ error: { message: 'Gone' }, kind: 'app' });
      expect(logged.mock.calls).toEqual([['Remote function schema validation failed:', issues]]);
      return Promise.resolve();
    });
  });
});
