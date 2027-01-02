import { describe, expect, type Mock, spyOn, test } from 'bun:test';
import { MAX_PORTABLE_USAGE_BYTES } from '@ai-usage/report-core/portable-usage';
import { webContract } from '@ai-usage/web-contract';
import { rpcProcedureTable } from '@ai-usage/web-contract/rpc-procedure-table';
import { QueryClient } from '@tanstack/svelte-query';
import {
  invalidateWorkThreadQueries,
  workThreadDetailKey,
  workThreadDetailQueryOptions,
  workThreadListKey,
  workThreadListQueryOptions,
} from '../../query/options/work-threads';
import { webQueryPolicies } from '../../query/policies';
import { createWebRpcClient } from '../../rpc/client';
import { createWorkThreadCommandAction, createWorkThreadsClient } from '../../rpc/work-threads-client';
import { createE2ESkillsCapability } from './context.server';
import { E2E_SKILLS_FIXTURE_HEADER, e2eSkillsFixtureVariantForHeaders } from './e2e-fixture-profile';
import { createWebRpcHttpHandler, enforceRpcResponseBound } from './handler.server';
import { rpcProcedureRequestPolicies } from './request-policy';
import { enforceRequestPolicy, enforceRpcRequestPolicy, explicitPolicyForPath } from './request-policy-handler';
import type { WebRpcRouterDependencies } from './router';
import type { SkillsCapability } from './skills';

type RpcProcedure = (input: unknown) => Promise<unknown>;
type RpcNode = Readonly<Record<string, unknown>>;

const unavailable = (): Promise<never> => Promise.reject(new Error('Synthetic deep service unavailable.'));

const unavailableServices = <Services>(overrides: object = {}): Services =>
  new Proxy(overrides, {
    get: (target, property) => (Reflect.has(target, property) ? Reflect.get(target, property) : unavailable),
  }) as Services;

const dependencies = (): WebRpcRouterDependencies => ({
  delegation: unavailableServices<WebRpcRouterDependencies['delegation']>(),
  report: unavailableServices<WebRpcRouterDependencies['report']>(),
  session: unavailableServices<WebRpcRouterDependencies['session']>(),
  skills: {
    preflight: () => ({ allowed: false, tag: 'ForbiddenDemo' }),
    selectCapability: () => unavailableServices<SkillsCapability>(),
  },
  sync: unavailableServices<WebRpcRouterDependencies['sync']>(),
  work: unavailableServices<WebRpcRouterDependencies['work']>(),
  workAttempts: unavailableServices<WebRpcRouterDependencies['workAttempts']>(),
  workRouting: unavailableServices<WebRpcRouterDependencies['workRouting']>(),
  workThreads: unavailableServices<WebRpcRouterDependencies['workThreads']>(),
});

const trustedHandlerFetch = (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
  const headers = new Headers(request.headers);
  headers.set('host', '127.0.0.1:3000');
  headers.set('origin', 'http://127.0.0.1:3000');
  headers.set('sec-fetch-site', 'same-origin');
  return await handler(new Request(request, { headers }));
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

const procedureAtPath = (client: unknown, pathname: string): RpcProcedure => {
  let node = client;
  for (const segment of pathname.slice(1).split('/')) {
    if ((typeof node !== 'object' && typeof node !== 'function') || node === null) {
      throw new Error(`Missing RPC client segment ${segment}.`);
    }
    node = (node as RpcNode)[segment];
  }
  if (typeof node !== 'function') {
    throw new Error(`Missing RPC procedure ${pathname}.`);
  }
  return node as RpcProcedure;
};

describe('Web RPC HTTP convergence', () => {
  test('uses the extended Skills fixture unless a request explicitly selects visual data', () => {
    expect(e2eSkillsFixtureVariantForHeaders(new Headers())).toBe('extended');
    expect(e2eSkillsFixtureVariantForHeaders(new Headers({ [E2E_SKILLS_FIXTURE_HEADER]: 'visual' }))).toBe('visual');
    expect(e2eSkillsFixtureVariantForHeaders(new Headers({ [E2E_SKILLS_FIXTURE_HEADER]: 'unsupported' }))).toBe(
      'extended',
    );
  });

  test('routes every non-file operation through the real RPCLink and handler with its frozen method', async () => {
    await withLoggedErrors(async (logged) => {
      let dependencyAcquisitions = 0;
      const observed: { method: string; pathname: string }[] = [];
      const handler = createWebRpcHttpHandler({
        createDependencies: () => {
          dependencyAcquisitions += 1;
          return Promise.resolve(dependencies());
        },
      });
      const client = createWebRpcClient({
        fetch: async (request) => {
          observed.push({ method: request.method, pathname: new URL(request.url).pathname });
          return await trustedHandlerFetch(handler)(request);
        },
        url: 'http://127.0.0.1:3000/rpc',
      });

      for (const policy of rpcProcedureRequestPolicies) {
        const pathname = `/rpc${policy.path}`;
        try {
          await procedureAtPath(client, policy.path)({});
        } catch {
          // Invalid synthetic inputs and unavailable fake services are expected;
          // this test owns the real transport selection and handler match only.
        }
        expect(observed.at(-1)).toEqual({ method: policy.method, pathname });
      }

      // The one procedure whose fake service failure oRPC answers as a bare internal error is logged.
      expect(logged.mock.calls.map(([message]) => message)).toEqual(['RPC procedure workRouting.context failed']);

      // One request per contract procedure: the count is the contract's, never restated here.
      const procedureCount = rpcProcedureTable(webContract).length;
      expect(observed).toHaveLength(procedureCount);
      expect(dependencyAcquisitions).toBe(procedureCount);
      expect(rpcProcedureRequestPolicies.find(({ path: rpcPath }) => rpcPath === '/workAttempts/stop')).toMatchObject({
        method: 'POST',
        target: 'workAttempts.stop',
        transport: 'mutation',
        requestSize: 'bounded-rpc-json',
        responseSize: 'bounded-json',
      });
    });
  });
  test('serves opaque project identity through the real Skills RPC routes only in an injected extended context', async () => {
    const capability = await createE2ESkillsCapability('extended');
    const handler = createWebRpcHttpHandler({
      createDependencies: () =>
        Promise.resolve({
          ...dependencies(),
          skills: {
            preflight: () => ({ allowed: true }),
            selectCapability: () => capability,
          },
        }),
    });
    const client = createWebRpcClient({
      fetch: trustedHandlerFetch(handler),
      url: 'http://127.0.0.1:3000/rpc',
    });

    const [knownPaths, inventories] = await Promise.all([
      client.skills.knownProjectPaths({}),
      client.skills.projectInventories({}),
    ]);

    expect(knownPaths[0]).toMatchObject({
      label: 'opaque-project-source',
      path: '/fixture/projects/opaque-project-source',
    });
    expect(inventories[0]).toMatchObject({
      observations: [{ name: 'skill-name' }],
      projectPath: '/fixture/projects/opaque-project-source',
    });
  });

  test('rejects demo, unknown, false-prefix, method, trust, CSRF, URL, and body failures before acquisition', async () => {
    let dependencyAcquisitions = 0;
    const handler = createWebRpcHttpHandler({
      createDependencies: () => {
        dependencyAcquisitions += 1;
        return Promise.resolve(dependencies());
      },
    });
    const trustedHeaders = {
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
      'sec-fetch-site': 'same-origin',
    };
    const requests = [
      new Request('http://127.0.0.1:3000/rpcreport/revisionManifest', { headers: trustedHeaders }),
      new Request('http://127.0.0.1:3000/rpc/unknown', { headers: trustedHeaders }),
      new Request('http://127.0.0.1:3000/rpc/report/revisionManifest', {
        headers: trustedHeaders,
        method: 'POST',
      }),
      new Request('http://127.0.0.1:3000/rpc/report/revisionManifest'),
      new Request('http://127.0.0.1:3000/rpc/projectGroup/save', {
        headers: { host: '127.0.0.1:3000' },
        method: 'POST',
      }),
      new Request(`http://127.0.0.1:3000/rpc/skills/projectMarkdown?value=${'x'.repeat(17 * 1024)}`, {
        headers: trustedHeaders,
      }),
      new Request('http://127.0.0.1:3000/rpc/projectGroup/save', {
        body: 'x'.repeat(12 * 1024 * 1024 + 1),
        headers: trustedHeaders,
        method: 'POST',
      }),
    ];

    const statuses: number[] = [];
    expect(requests.at(-1)?.headers.get('content-length')).toBeNull();
    for (const request of requests) {
      statuses.push((await handler(request)).status);
    }
    expect(statuses).toEqual([404, 404, 405, 400, 403, 414, 413]);
    expect(dependencyAcquisitions).toBe(0);
  });

  test('rejects withdrawn account, promotion, Memory, checkout-resolution and replication routes before dependency acquisition', async () => {
    let dependencyAcquisitions = 0;
    const handler = createWebRpcHttpHandler({
      createDependencies: () => {
        dependencyAcquisitions += 1;
        return Promise.resolve(dependencies());
      },
    });
    for (const path of [
      '/sessionDistillation/history',
      '/sessionDistillation/projects',
      '/sessionDistillation/discover',
      '/sessionDistillation/browse',
      '/sessionDistillation/evidence',
      '/sessionDistillation/get',
      '/sessionDistillation/status',
      '/session-distillation/history',
      '/session-distillation/projects',
      '/session-distillation/discover',
      '/session-distillation/browse',
      '/session-distillation/evidence',
      '/session-distillation/get',
      '/session-distillation/status',
      '/memory/promote',
      '/memory/getKnowledge',
      '/memory/knowledge',
      '/memory/proposalReviews',
      '/memory/search',
      '/memory/applyProposalReviewAction',
      '/projects/resolutionReviews',
      '/projects/applyResolutionAction',
      '/replication/status',
    ]) {
      const response = await trustedHandlerFetch(handler)(
        new Request(`http://127.0.0.1:3000/rpc${path}`, {
          method: 'POST',
          body: '{}',
          headers: { 'content-type': 'application/json' },
        }),
      );
      expect(response.status).toBe(404);
    }
    expect(dependencyAcquisitions).toBe(0);
  });

  test('rejects non-synthetic demo RPC paths uniformly before dependency acquisition', async () => {
    let dependencyAcquisitions = 0;
    const handler = createWebRpcHttpHandler({
      createDependencies: () => {
        dependencyAcquisitions += 1;
        return Promise.resolve(dependencies());
      },
      enforcePolicy: async (request) => await enforceRpcRequestPolicy(request, 'demo'),
    });
    const known = await handler(new Request('http://127.0.0.1:3000/rpc/report/revisionManifest'));
    const unknown = await handler(new Request('http://127.0.0.1:3000/rpc/private/secret'));
    expect({ known: known.status, unknown: unknown.status }).toEqual({ known: 404, unknown: 404 });
    expect(await known.text()).toBe('');
    expect(await unknown.text()).toBe('');
    expect(dependencyAcquisitions).toBe(0);
  });

  test('replaces an oversized response with a closed sanitized error and logs which operation overflowed', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const oversized = new Response('x'.repeat(12 * 1024 * 1024 + 1), {
        headers: { 'x-private-path': '/private/history.db' },
      });
      const response = await enforceRpcResponseBound(oversized, '/rpc/report/revisionManifest');
      expect(response.status).toBe(502);
      expect(response.headers.get('x-private-path')).toBeNull();
      expect(await response.json()).toEqual({
        error: { message: 'The RPC response exceeded its byte limit.', tag: 'ResponseTooLarge' },
        ok: false,
      });
      expect(logged).toHaveBeenCalledWith('RPC response exceeded its byte limit', {
        bytes: 12 * 1024 * 1024 + 1,
        limitBytes: 12 * 1024 * 1024,
        operation: '/rpc/report/revisionManifest',
      });
    } finally {
      logged.mockRestore();
    }
  });

  test('logs a procedure failure that oRPC answers as a bare internal error', async () => {
    await withLoggedErrors(async (logged) => {
      const handler = createWebRpcHttpHandler({
        createDependencies: () =>
          Promise.resolve({
            ...dependencies(),
            report: unavailableServices<WebRpcRouterDependencies['report']>({
              getCampaignLabelOverrides: () => Promise.resolve({ unexpected: true }),
            }),
          }),
      });
      const rpc = createWebRpcClient({ fetch: trustedHandlerFetch(handler), url: 'http://127.0.0.1:3000/rpc' });
      // A raw throw from the procedure.
      await expect(rpc.workRouting.context({})).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', status: 500 });
      // An answer the output contract refuses, which oRPC raises as its own internal error.
      await expect(rpc.campaign.labelOverrides({})).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        status: 500,
      });
      expect(logged).toHaveBeenCalledTimes(2);
      expect(logged.mock.calls[0]?.[0]).toBe('RPC procedure workRouting.context failed');
      expect(logged.mock.calls[0]?.[1]).toMatchObject({ message: 'Synthetic deep service unavailable.' });
      expect(logged.mock.calls[1]?.[0]).toBe('RPC procedure campaign.labelOverrides failed');
      expect(logged.mock.calls[1]?.[1]).toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Output validation failed',
      });
    });
  });

  test('does not log a cancelled procedure, an input refusal or a defined error, which name themselves', async () => {
    await withLoggedErrors(async (logged) => {
      const controller = new AbortController();
      const handler = createWebRpcHttpHandler({
        createDependencies: () =>
          Promise.resolve({
            ...dependencies(),
            workRouting: unavailableServices<WebRpcRouterDependencies['workRouting']>({
              // The demo check runs outside the procedure's own catch, so its failure reaches oRPC raw.
              isDemo: () => {
                controller.abort();
                return Promise.reject(new Error('Synthetic failure after cancellation.'));
              },
            }),
          }),
      });
      const rpc = createWebRpcClient({ fetch: trustedHandlerFetch(handler), url: 'http://127.0.0.1:3000/rpc' });

      await expect(rpc.workRouting.context({}, { signal: controller.signal })).rejects.toThrow();
      await expect(rpc.workThreads.list({} as never)).rejects.toMatchObject({ code: 'BAD_REQUEST', status: 400 });
      // A defined error names itself even with a 5xx status.
      await expect(rpc.campaign.labelOverrides({})).rejects.toMatchObject({
        code: 'Unavailable',
        defined: true,
        status: 500,
      });

      expect(logged).not.toHaveBeenCalled();
    });
  });

  test('closes dependency failures without forwarding private diagnostics, which go to the server output', async () => {
    const privateDiagnostic = 'private path: /home/operator/history.db token=secret\nforged-line';
    const dependencyFailure = new Error(privateDiagnostic);
    const handler = createWebRpcHttpHandler({
      createDependencies: () => Promise.reject(dependencyFailure),
    });
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    let response: Response;
    try {
      response = await trustedHandlerFetch(handler)(new Request('http://127.0.0.1:3000/rpc/report/revisionManifest'));
      expect(logged).toHaveBeenCalledWith('RPC request failed before it could answer', dependencyFailure);
    } finally {
      logged.mockRestore();
    }
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(JSON.parse(body)).toEqual({
      error: { message: 'The RPC operation is temporarily unavailable.', tag: 'Unavailable' },
      ok: false,
    });
    expect(body).not.toContain('/home/operator');
    expect(body).not.toContain('token=secret');
    expect(body).not.toContain('forged-line');
  });

  test('isolates dependencies for concurrent requests', async () => {
    const acquiredOwners: string[] = [];
    const handler = createWebRpcHttpHandler({
      createDependencies: (request) => {
        const owner = request.headers.get('x-ai-usage-request-owner') ?? 'missing';
        acquiredOwners.push(owner);
        return Promise.resolve({
          ...dependencies(),
          report: unavailableServices<WebRpcRouterDependencies['report']>({
            getReportPerfEnabled: () => Promise.resolve(owner === 'alpha'),
          }),
        });
      },
    });
    const clientFor = (owner: string) =>
      createWebRpcClient({
        fetch: trustedHandlerFetch(handler),
        headers: { 'x-ai-usage-request-owner': owner },
        url: 'http://127.0.0.1:3000/rpc',
      });

    const [alpha, beta] = await Promise.all([
      clientFor('alpha').runtime.reportPerfEnabled({}),
      clientFor('beta').runtime.reportPerfEnabled({}),
    ]);
    expect({ alpha, beta }).toEqual({ alpha: true, beta: false });
    expect(acquiredOwners.sort()).toEqual(['alpha', 'beta']);
  });

  test('forwards client cancellation through Request to the deep service', async () => {
    let enteredResolve: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let deepSignal: AbortSignal | undefined;
    const handler = createWebRpcHttpHandler({
      createDependencies: () =>
        Promise.resolve({
          ...dependencies(),
          report: unavailableServices<WebRpcRouterDependencies['report']>({
            getReportPerfEnabled: ({ signal }: { signal: AbortSignal | undefined }) => {
              deepSignal = signal;
              enteredResolve?.();
              return new Promise<boolean>((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
              });
            },
          }),
        }),
    });
    const client = createWebRpcClient({
      fetch: trustedHandlerFetch(handler),
      url: 'http://127.0.0.1:3000/rpc',
    });
    const controller = new AbortController();
    const pending = client.runtime.reportPerfEnabled({}, { signal: controller.signal });
    await entered;
    const reason = new Error('synthetic client cancellation');
    controller.abort(reason);

    await expect(pending).rejects.toThrow();
    expect(deepSignal?.aborted).toBe(true);
  });

  test('applies the shared boundary to every explicit HTTP route', async () => {
    const cases = [
      { method: 'POST', path: '/api/manual-merge/download' },
      { method: 'POST', path: '/api/manual-merge/upload' },
      { method: 'GET', path: '/api/source-control' },
      { method: 'POST', path: '/api/source-control/command' },
    ] as const;
    for (const entry of cases) {
      const policy = explicitPolicyForPath(entry.path);
      expect(policy?.method).toBe(entry.method);
      if (!policy) {
        throw new Error(`Missing explicit request policy for ${entry.path}.`);
      }
      const trusted = new Request(`http://127.0.0.1:3000${entry.path}`, {
        headers: {
          host: '127.0.0.1:3000',
          origin: 'http://127.0.0.1:3000',
          'sec-fetch-site': 'same-origin',
        },
        method: entry.method,
      });
      expect(await enforceRequestPolicy(trusted, policy, 'live')).not.toBeInstanceOf(Response);
      const demo = await enforceRequestPolicy(trusted, policy, 'demo');
      expect(demo).toBeInstanceOf(Response);
      expect((demo as Response).status).toBe(404);
      const untrusted = await enforceRequestPolicy(
        new Request(`http://127.0.0.1:3000${entry.path}`, { method: entry.method }),
        policy,
        'live',
      );
      expect(untrusted).toBeInstanceOf(Response);
    }

    const uploadPolicy = explicitPolicyForPath('/api/manual-merge/upload');
    if (!uploadPolicy) {
      throw new Error('Missing manual upload policy.');
    }
    const oversizedUpload = new Request('http://127.0.0.1:3000/api/manual-merge/upload', {
      headers: {
        'content-length': String(MAX_PORTABLE_USAGE_BYTES + 1),
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        'sec-fetch-site': 'same-origin',
      },
      method: 'POST',
    });
    const oversizedResult = await enforceRequestPolicy(oversizedUpload, uploadPolicy, 'live');
    expect(oversizedResult).toBeInstanceOf(Response);
    expect((oversizedResult as Response).status).toBe(413);
  });
});

/**
 * The public answer of one RPC call, independent of the schema library behind the contract: the
 * status, the error's code, `defined` flag, message and data, with input-validation issues reduced
 * to their paths (each library words and decorates its issues its own way; `''` is the root).
 */
const publicAnswer = async (response: Response) => {
  const body = (await response.json()) as { readonly json?: unknown };
  const error = isPlainObject(body.json) ? body.json : {};
  const { data } = error;
  const issuePaths =
    isPlainObject(data) && Array.isArray(data.issues) && error.code === 'BAD_REQUEST'
      ? data.issues.map((issue: unknown) =>
          isPlainObject(issue) && Array.isArray(issue.path)
            ? issue.path.map((segment: unknown) => String(isPlainObject(segment) ? segment.key : segment)).join('.')
            : '',
        )
      : undefined;
  return {
    code: error.code,
    data: issuePaths === undefined ? data : { issuePaths },
    defined: error.defined,
    message: error.message,
    status: response.status,
  };
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const rpcPost = (path: string, input: unknown) =>
  new Request(`http://127.0.0.1:3000/rpc${path}`, {
    body: JSON.stringify({ json: input }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });

const SYNTHETIC_JOB_ID = '0f2c2b0e-6b1a-4c3e-9f1d-2a7b8c9d0e1f';

describe('public answers to refused inputs and refused error data', () => {
  test('a mutation body with an undeclared key is refused before the service runs', async () => {
    let serviceCalls = 0;
    const counted = () => {
      serviceCalls += 1;
      return unavailable();
    };
    const handler = createWebRpcHttpHandler({
      createDependencies: () =>
        Promise.resolve({
          ...dependencies(),
          delegation: unavailableServices<WebRpcRouterDependencies['delegation']>({ recordAcceptance: counted }),
          report: unavailableServices<WebRpcRouterDependencies['report']>({ setCampaignLabelOverride: counted }),
        }),
    });
    const send = async (path: string, input: unknown) =>
      await publicAnswer(await trustedHandlerFetch(handler)(rpcPost(path, input)));

    expect(await send('/campaign/setLabelOverride', { campaignKey: 'campaign-a', label: 'Alpha', zzExtra: 1 })).toEqual(
      {
        code: 'BAD_REQUEST',
        data: { issuePaths: [''] },
        defined: false,
        message: 'Input validation failed',
        status: 400,
      },
    );
    expect(
      await send('/delegation/recordAcceptance', { jobId: SYNTHETIC_JOB_ID, verdict: 'accepted', zzExtra: 1 }),
    ).toEqual({
      code: 'BAD_REQUEST',
      data: { issuePaths: ['zzExtra'] },
      defined: false,
      message: 'Input validation failed',
      status: 400,
    });
    expect(serviceCalls).toBe(0);
  });

  test('an error whose data the error map refuses is answered as an undefined error', async () => {
    const handler = createWebRpcHttpHandler({
      createDependencies: () =>
        Promise.resolve({
          ...dependencies(),
          delegation: unavailableServices<WebRpcRouterDependencies['delegation']>({
            // `reason` is not a stable lowercase token: the shared public error data refuses it.
            readJobs: () =>
              Promise.resolve({ kind: 'unavailable', message: 'Jobs are unavailable.', reason: 'Not A Token' }),
            // The same failure with a token the data accepts stays a defined error.
            readSettings: () =>
              Promise.resolve({ kind: 'unavailable', message: 'Settings are unavailable.', reason: 'settings-busy' }),
            // An issue with an undeclared key: the invalid-input data refuses it.
            recordAcceptance: () =>
              Promise.resolve({
                issues: [{ path: 'verdict', reason: 'refused', zzExtra: 1 }],
                kind: 'invalid-input',
                message: 'The acceptance is invalid.',
                reason: 'invalid-acceptance',
              }),
          }),
        }),
    });
    const send = async (request: Request) => await publicAnswer(await trustedHandlerFetch(handler)(request));

    expect(
      await send(new Request('http://127.0.0.1:3000/rpc/delegation/settings?data=%7B%22json%22%3A%7B%7D%7D')),
    ).toEqual({
      code: 'Unavailable',
      data: { reason: 'settings-busy' },
      defined: true,
      message: 'Settings are unavailable.',
      status: 500,
    });
    expect(await send(new Request('http://127.0.0.1:3000/rpc/delegation/jobs?data=%7B%22json%22%3A%7B%7D%7D'))).toEqual(
      {
        code: 'Unavailable',
        data: { reason: 'Not A Token' },
        defined: false,
        message: 'Jobs are unavailable.',
        status: 500,
      },
    );
    expect(
      await send(rpcPost('/delegation/recordAcceptance', { jobId: SYNTHETIC_JOB_ID, verdict: 'accepted' })),
    ).toEqual({
      code: 'InvalidInput',
      data: { issues: [{ path: 'verdict', reason: 'refused', zzExtra: 1 }], reason: 'invalid-acceptance' },
      defined: false,
      message: 'The acceptance is invalid.',
      status: 500,
    });
  });
});

describe('synthetic Work thread RPC boundary', () => {
  test('admits only synthetic thread procedures in demo and retains method, trust, and CSRF checks', async () => {
    for (const path of ['list', 'detail', 'command']) {
      const request = new Request(`http://127.0.0.1:3000/rpc/workThreads/${path}`, {
        method: 'POST',
        headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      });
      expect(await enforceRpcRequestPolicy(request, 'demo')).not.toBeInstanceOf(Response);
    }
    const command = 'http://127.0.0.1:3000/rpc/workThreads/command';
    const wrongMethod = await enforceRpcRequestPolicy(
      new Request(command, { headers: { host: '127.0.0.1:3000' } }),
      'demo',
    );
    const crossOrigin = await enforceRpcRequestPolicy(
      new Request(command, {
        method: 'POST',
        headers: { host: '127.0.0.1:3000', origin: 'https://untrusted.invalid' },
      }),
      'demo',
    );
    const missingOrigin = await enforceRpcRequestPolicy(
      new Request(command, { method: 'POST', headers: { host: '127.0.0.1:3000' } }),
      'demo',
    );
    expect(wrongMethod).toBeInstanceOf(Response);
    expect(crossOrigin).toBeInstanceOf(Response);
    expect(missingOrigin).toBeInstanceOf(Response);
    if (!(wrongMethod instanceof Response && crossOrigin instanceof Response && missingOrigin instanceof Response)) {
      throw new Error('Expected boundary rejection.');
    }
    expect(wrongMethod.status).toBe(405);
    expect(crossOrigin.status).toBe(403);
    expect(missingOrigin.status).toBe(403);
  });
});

describe('Work thread command client and cache identity', () => {
  const threadId = '10000000-0000-4000-8000-000000000001';
  test('one user action retains its command ID through an uncertain response and retry', async () => {
    const commandIds: string[] = [];
    const command = createWorkThreadCommandAction({ op: 'set-note', threadId, note: 'A synthetic note' });
    const handler = createWebRpcHttpHandler({
      createDependencies: () =>
        Promise.resolve({
          ...dependencies(),
          workThreads: {
            list: unavailable,
            detail: unavailable,
            command: (input) => {
              commandIds.push(input.commandId);
              if (commandIds.length === 1) {
                return unavailable();
              }
              return Promise.resolve({ ok: true, applied: false, threadId, followRevision: 1 });
            },
          },
        }),
    });
    const rpc = createWebRpcClient({ fetch: trustedHandlerFetch(handler), url: 'http://127.0.0.1:3000/rpc' });
    const client = createWorkThreadsClient(rpc.workThreads);
    await withLoggedErrors(async (logged) => {
      await expect(client.command(command)).rejects.toMatchObject({ tag: 'Unavailable' });
      await expect(client.command(command)).resolves.toMatchObject({ ok: true, applied: false });
      expect(logged.mock.calls.map(([message]) => message)).toEqual(['Work threads command could not be recorded']);
    });
    expect(commandIds).toEqual([command.commandId, command.commandId]);
    expect(createWorkThreadCommandAction({ op: 'set-note', threadId, note: 'A second action' }).commandId).not.toBe(
      command.commandId,
    );
  });
  test('revision conflicts cross the transport unchanged and invalidation refreshes every list plus only that task', async () => {
    const handler = createWebRpcHttpHandler({
      createDependencies: () =>
        Promise.resolve({
          ...dependencies(),
          workThreads: {
            list: unavailable,
            detail: unavailable,
            command: () =>
              Promise.resolve({
                ok: false,
                failure: 'revision-conflict',
                currentRevision: 3,
                message: 'This task changed.',
              }),
          },
        }),
    });
    const rpc = createWebRpcClient({ fetch: trustedHandlerFetch(handler), url: 'http://127.0.0.1:3000/rpc' });
    const client = createWorkThreadsClient(rpc.workThreads);
    const result = await client.command(
      createWorkThreadCommandAction({
        acknowledgedRemainders: [],
        expectedRevision: 1,
        op: 'set-follow-state',
        reason: null,
        threadId,
        to: 'done',
        waitingFor: null,
        waitingOn: null,
      }),
    );
    expect(result).toMatchObject({ ok: false, failure: 'revision-conflict', currentRevision: 3 });
    const cache = new QueryClient();
    const following = workThreadListKey({ cursor: null, limit: 50, project: null, search: null, tab: 'open' });
    const done = workThreadListKey({ cursor: 'next', limit: 10, project: 'Test', search: '42', tab: 'done' });
    const detail = workThreadDetailKey(threadId);
    const other = workThreadDetailKey('other');
    expect(following.slice(0, 3)).toEqual(['web', 'collection-swr', 'work-threads']);
    expect(detail).toEqual(['web', 'collection-swr', 'work-threads', 'detail', threadId]);
    for (const key of [following, done, detail, other]) {
      cache.setQueryData(key, { cached: true });
    }
    await invalidateWorkThreadQueries(cache, threadId);
    for (const key of [following, done, detail]) {
      expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(cache.getQueryState(other)?.isInvalidated).toBe(false);
    cache.clear();
  });
  test('task list and detail revalidate collected facts on interval and focus without redundant fresh-mount reads', () => {
    const client = { detail: unavailable, list: unavailable };
    const input = { cursor: null, limit: 50, project: null, search: null, tab: 'open' as const };
    const context = { browser: true, enabled: true };
    for (const options of [
      workThreadListQueryOptions(client, input, context),
      workThreadDetailQueryOptions(client, threadId, context),
    ]) {
      expect(options.refetchInterval).toBe(webQueryPolicies.collectionFactsSwr.refetchInterval);
      expect(options.refetchInterval).toBeGreaterThan(0);
      expect(options.staleTime).toBe(webQueryPolicies.collectionFactsSwr.staleTime);
      expect(options.refetchOnWindowFocus).toBe(true);
      expect(options.refetchOnMount).toBe(true);
      expect(options.retry).toBe(false);
      expect(options.enabled).toBe(true);
    }
    expect(workThreadListQueryOptions(client, input, { browser: false, enabled: true }).enabled).toBe(false);
    expect(workThreadDetailQueryOptions(client, threadId, { browser: true, enabled: false }).enabled).toBe(false);
  });
  test('cancellation stays cancellation and unavailable reads never become empty success', async () => {
    const handler = createWebRpcHttpHandler({ createDependencies: () => Promise.resolve(dependencies()) });
    const rpc = createWebRpcClient({ fetch: trustedHandlerFetch(handler), url: 'http://127.0.0.1:3000/rpc' });
    const client = createWorkThreadsClient(rpc.workThreads);
    await withLoggedErrors(async (logged) => {
      // Over the real handler, the failure arrives as the procedure's defined error, never as a value.
      await expect(
        client.list({ cursor: null, limit: 50, project: null, search: null, tab: 'open' }),
      ).rejects.toMatchObject({ code: 'Unavailable', defined: true });
      expect(logged.mock.calls.map(([message]) => message)).toEqual(['Work threads read failed']);
    });
    const controller = new AbortController();
    controller.abort();
    await expect(client.detail({ threadId }, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
