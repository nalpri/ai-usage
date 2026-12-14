import { describe, expect, type Mock, spyOn, test } from 'bun:test';
import { projectFocusedBreakdown, projectFocusedOverview } from '@ai-usage/report-core/focused-report-query';
import {
  projectSessionCampaignChildren,
  projectSessionNeighbors,
  projectSessionPage,
  type SessionQueryRequest,
} from '@ai-usage/report-core/session-query';
import type { WebContractClient } from '@ai-usage/web-contract';
import { ORPCError } from '@orpc/server';
import { demoReportPayload } from '../../foundation/report-data';
import { createWebRpcClient } from '../../rpc/client';
import { createReportClient } from '../../rpc/report-client';
import { createSessionClientAdapter } from '../../rpc/session-client';
import { E2E_SKILLS_FIXTURE_HEADER } from './e2e-fixture-profile';
import { createWebRpcHttpHandler } from './handler.server';
import { createInProcessWebRpcClient, ssrSkillsFixtureVariant } from './in-process-client.server';
import { enforceRpcRequestPolicy } from './request-policy-handler';
import type { WebRpcRouterDependencies } from './router';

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

/** Server failures are logged; a test that provokes one asserts the log instead of printing it. */
const withLoggedErrors = async (run: (logged: Mock<typeof console.error>) => Promise<void>): Promise<void> => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await run(logged);
  } finally {
    logged.mockRestore();
  }
};

const documentRequest = (): Request => new Request('http://127.0.0.1:3000/', { headers: { host: '127.0.0.1:3000' } });

/** The browser's path: the real RPCLink against the real `/rpc` handler. */
const httpClient = (
  routerDependencies: WebRpcRouterDependencies,
  runtimeMode: 'demo' | 'live' = 'live',
): WebContractClient => {
  const handler = createWebRpcHttpHandler({
    createDependencies: () => Promise.resolve(routerDependencies),
    enforcePolicy: (request) => enforceRpcRequestPolicy(request, runtimeMode),
  });
  return createWebRpcClient({
    fetch: async (request) => {
      const headers = new Headers(request.headers);
      headers.set('host', '127.0.0.1:3000');
      headers.set('origin', 'http://127.0.0.1:3000');
      headers.set('sec-fetch-site', 'same-origin');
      return await handler(new Request(request, { headers }));
    },
    url: 'http://127.0.0.1:3000/rpc',
  });
};

const inProcessClient = async (
  routerDependencies: WebRpcRouterDependencies,
  runtimeMode: 'demo' | 'live' = 'live',
): Promise<WebContractClient> =>
  await createInProcessWebRpcClient(documentRequest(), {
    createDependencies: () => Promise.resolve(routerDependencies),
    runtimeMode,
  });

interface ObservedError {
  readonly code: string;
  readonly defined: boolean;
  readonly status: number;
}

const failureOf = async (call: () => Promise<unknown>): Promise<ObservedError & { readonly data: unknown }> => {
  try {
    await call();
  } catch (error) {
    if (error instanceof ORPCError) {
      return { code: error.code, data: error.data, defined: error.defined, status: error.status };
    }
    throw error;
  }
  throw new Error('Expected the RPC call to fail.');
};

const shapeOf = ({ code, defined, status }: ObservedError): ObservedError => ({ code, defined, status });

describe('in-process Web RPC client', () => {
  test('a maximum length Unicode activity search reaches the GET-only reader', async () => {
    const seen: unknown[] = [];
    const answer = {
      error: { message: 'No publication', reason: 'no-publication', tag: 'RevisionUnavailable' },
      ok: false,
    } as const;
    const client = httpClient(
      dependencies({
        report: services({
          getReportActivityRange: (input: unknown) => {
            seen.push(input);
            return Promise.resolve(answer);
          },
        }),
      }),
    );
    const selection = { range: '30d', query: 'İ'.repeat(512), machine: [], harness: [], origin: [] };
    expect(await client.report.activityRange(selection)).toEqual(answer);
    expect(seen).toEqual([selection]);
    const refused = await enforceRpcRequestPolicy(
      new Request('http://127.0.0.1:3000/rpc/report/activityRange', { method: 'POST' }),
      'live',
    );
    expect(refused).toBeInstanceOf(Response);
    if (refused instanceof Response) {
      expect(refused.status).toBe(405);
    }
  });
  test('SSR and HTTP hand bounded search text to all five readers and return matching envelopes', async () => {
    const revision = 'revision-1';
    const filters = { fields: {}, harness: [], machine: [], origin: [], query: 'İ'.repeat(300) };
    const scope = { filters, revision, range: { from: null, to: null } };
    const page: SessionQueryRequest = { ...scope, cursor: null, pageSize: 2, sort: [{ desc: true, id: 'date' }] };
    const children = { query: page, campaignKey: 'campaign-1' };
    const neighbors = { query: page, rowId: 'row-1' };
    const overview = {
      includeAdvanced: false,
      query: scope,
      timeline: { dimension: 'model', granularity: 'day' },
    } as const;
    const breakdown = { query: scope, partition: ['model'] } as const;
    const { rows, tableRows: _table, ...support } = demoReportPayload;
    const envelope = <Data extends { requestFingerprint: string }>(data: Data) => ({
      data,
      ok: true as const,
      requestFingerprint: data.requestFingerprint,
      revision,
    });
    const answers = {
      sessions: envelope(projectSessionPage(rows, page)),
      'campaign-children': envelope(projectSessionCampaignChildren(rows, children)),
      neighbors: envelope(projectSessionNeighbors(rows, neighbors)),
      overview: envelope(projectFocusedOverview(rows, support, overview)),
      breakdown: envelope(projectFocusedBreakdown(rows, support, breakdown)),
    };
    const seen: unknown[] = [];
    const deps = dependencies({
      session: services({
        runRevisionQuery: (kind: keyof typeof answers, input: unknown) => {
          seen.push(input);
          return Promise.resolve(answers[kind]);
        },
      }),
      report: services({
        runFocusedOverview: (input: unknown) => {
          seen.push(input);
          return Promise.resolve(answers.overview);
        },
        runFocusedBreakdown: (input: unknown) => {
          seen.push(input);
          return Promise.resolve(answers.breakdown);
        },
      }),
    });
    for (const rpc of [await inProcessClient(deps), httpClient(deps)]) {
      const session = createSessionClientAdapter(rpc.session);
      const report = createReportClient(rpc);
      expect(await session.page(page)).toEqual(answers.sessions);
      expect(await session.campaignChildren(children)).toEqual(answers['campaign-children']);
      expect(await session.neighbors(neighbors)).toEqual(answers.neighbors);
      expect(await report.getFocusedReportOverview(overview)).toEqual(answers.overview);
      expect(await report.getFocusedReportBreakdown(breakdown)).toEqual(answers.breakdown);
      expect(seen.splice(0)).toEqual([page, children, neighbors, overview, breakdown]);
    }
  });

  test('runs the procedure the browser calls and returns its validated output', async () => {
    let calls = 0;
    const routerDependencies = dependencies({
      report: services({
        getReportPerfEnabled: () => {
          calls += 1;
          return Promise.resolve(true);
        },
      }),
    });

    expect(await (await inProcessClient(routerDependencies)).runtime.reportPerfEnabled({})).toBe(true);
    expect(await httpClient(routerDependencies).runtime.reportPerfEnabled({})).toBe(true);
    expect(calls).toBe(2);
  });

  test('answers a declared typed error exactly as /rpc does', async () => {
    const routerDependencies = dependencies({
      workRouting: services({ isDemo: () => Promise.resolve(true) }),
    });

    const inProcess = await failureOf(async () => (await inProcessClient(routerDependencies)).workRouting.context({}));
    const overHttp = await failureOf(() => httpClient(routerDependencies).workRouting.context({}));

    expect(inProcess).toEqual({
      code: 'ForbiddenDemo',
      data: { reason: 'demo-read-only' },
      defined: true,
      status: 500,
    });
    expect(overHttp).toEqual(inProcess);
  });

  test('refuses an output its contract rejects exactly as /rpc does', async () => {
    const routerDependencies = dependencies({
      report: services({ getReportPerfEnabled: () => Promise.resolve('not a boolean') }),
    });

    await withLoggedErrors(async (logged) => {
      const inProcess = await failureOf(async () =>
        (await inProcessClient(routerDependencies)).runtime.reportPerfEnabled({}),
      );
      const overHttp = await failureOf(() => httpClient(routerDependencies).runtime.reportPerfEnabled({}));

      expect(shapeOf(inProcess)).toEqual({ code: 'INTERNAL_SERVER_ERROR', defined: false, status: 500 });
      expect(shapeOf(overHttp)).toEqual(shapeOf(inProcess));
      // Only the /rpc handler logs the refused output; the in-process client throws it to its caller.
      expect(logged.mock.calls.map(([message]) => message)).toEqual(['RPC procedure runtime.reportPerfEnabled failed']);
    });
  });

  test('keeps the demo to synthetic procedures, refusing the rest before any service runs', async () => {
    let liveReads = 0;
    const routerDependencies = dependencies({
      report: services({
        getReportPerfEnabled: () => {
          liveReads += 1;
          return Promise.resolve(true);
        },
      }),
      workThreads: services({ list: () => Promise.reject(new Error('synthetic task service unavailable')) }),
    });
    const demo = await inProcessClient(routerDependencies, 'demo');

    await withLoggedErrors(async (logged) => {
      const inProcess = await failureOf(() => demo.runtime.reportPerfEnabled({}));
      const overHttp = await failureOf(() => httpClient(routerDependencies, 'demo').runtime.reportPerfEnabled({}));
      // A synthetic-only procedure still runs; its service failure is its own defined error.
      const tasks = await failureOf(() =>
        demo.workThreads.list({ cursor: null, limit: 50, project: null, search: null, tab: 'open' }),
      );

      expect(shapeOf(inProcess)).toEqual({ code: 'NOT_FOUND', defined: false, status: 404 });
      expect(shapeOf(overHttp)).toEqual(shapeOf(inProcess));
      expect(liveReads).toBe(0);
      expect(tasks).toMatchObject({ code: 'Unavailable', defined: true });
      expect(logged.mock.calls.map(([message]) => message)).toEqual(['Work threads read failed']);
    });
  });

  test('refuses every mutation before any service runs, so a document load stays read-only', async () => {
    let writes = 0;
    const routerDependencies = dependencies({
      sync: services({
        setMachineLabel: () => {
          writes += 1;
          return Promise.resolve({});
        },
      }),
    });

    const refused = await failureOf(async () =>
      (await inProcessClient(routerDependencies)).sync.setMachineLabel({ label: 'Desk' }),
    );

    expect(shapeOf(refused)).toEqual({ code: 'METHOD_NOT_SUPPORTED', defined: false, status: 405 });
    expect(writes).toBe(0);
  });

  test('follows the visual Skills fixture of the document only under the private e2e overrides', () => {
    const visual = new Request('http://127.0.0.1:3000/skills', { headers: { [E2E_SKILLS_FIXTURE_HEADER]: 'visual' } });

    expect(ssrSkillsFixtureVariant(visual, true)).toBe('visual');
    expect(ssrSkillsFixtureVariant(visual, false)).toBe('extended');
    expect(ssrSkillsFixtureVariant(new Request('http://127.0.0.1:3000/skills'), true)).toBe('extended');
  });
});
