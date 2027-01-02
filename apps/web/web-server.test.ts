import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { WebContractClient } from '@ai-usage/web-contract';
import { rpcErrorFamilies } from '@ai-usage/web-contract/rpc-error-families';
import { resetE2EDelegationFixture } from './e2e/fixtures/delegation-e2e-fixture.server';
import { UnusablePagesError } from './e2e/fixtures/pages.server';
import { type ApiOperation, apiPath, refused } from './e2e/web-api';
import { MODE_HEADER, startWebServer, type WebServer } from './e2e/web-server';
import { createBrowserWebRpcClient } from './static-app/rpc-client';
import type { ShellDescription } from './static-app/shell-adapter';

const SHELL: ShellDescription = {
  contentSecurityPolicy: "script-src 'self'",
  demo: null,
  documentRoutes: ['/', '/quotas', '/sessions/{rowId}'],
};
const TARGET = { harness: 'codex', sourceSessionId: 'session-one' } as const;

const directories: string[] = [];
/** The two builds, as `static-app/build.ts` leaves them. */
const buildsOf = async (ofTests: ShellDescription): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-pages-'));
  directories.push(directory);
  const builds = {
    'static-demo': { ...SHELL, demo: { managementPaths: ['/quotas'] } },
    'static-e2e': ofTests,
  };
  for (const [name, description] of Object.entries(builds)) {
    const client = path.join(directory, name, 'client/_app/immutable');
    await mkdir(client, { recursive: true });
    await Bun.write(path.join(directory, name, 'shell.json'), JSON.stringify(description));
    for (const [ending, content] of Object.entries({ '': 'plain', '.br': 'brotli', '.gz': 'gzip' })) {
      await Bun.write(path.join(directory, name, `shell.html${ending}`), `${name} ${content}`);
      await Bun.write(path.join(client, `a.js${ending}`), `script ${content}`);
    }
  }
  return directory;
};

let server: WebServer;
beforeAll(async () => {
  server = await startWebServer({ directory: await buildsOf({ ...SHELL, forTestsOnly: true }), port: 0 });
});
afterAll(async () => {
  await server.stop();
  resetE2EDelegationFixture();
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true })));
});

const ask = (address: string, init: RequestInit = {}): Promise<Response> =>
  fetch(`${server.origin}${address}`, { decompress: false, redirect: 'manual', ...init });

/** What the pages ask for, each with the client that the static pages have, which takes no answer of another shape. */
const ANSWERED: Partial<Record<ApiOperation, (rpc: WebContractClient) => Promise<unknown>>> = {
  'campaign/labelOverrides': (rpc) => rpc.campaign.labelOverrides({}),
  'delegation/jobs': (rpc) => rpc.delegation.jobs({}),
  'delegation/saveSettings': async (rpc) => {
    const { revision } = await rpc.delegation.settings({});
    return await rpc.delegation.saveSettings({
      delegation: { models: [], rules: [] },
      executors: [],
      expectedRevision: revision,
      reviewTargets: [{ checkoutPath: '/fixture/shop', label: 'The shop' }],
    });
  },
  'delegation/settings': (rpc) => rpc.delegation.settings({}),
  'delegation/simulate': (rpc) =>
    rpc.delegation.simulate({
      checkoutPath: '/fixture/shop',
      objective: 'Review the parser',
      scope: { commit: 'HEAD', kind: 'commit' },
      taskCategory: 'correctness',
    }),
  'quota/announcements': (rpc) => rpc.quota.announcements({}),
  'quota/history': (rpc) => rpc.quota.history({ from: '2026-07-15T09:00:00.000Z', to: '2026-07-15T11:00:00.000Z' }),
  'report/activityRange': (rpc) => rpc.report.activityRange({ harness: [], machine: [], origin: [], range: '7d' }),
  'runtime/reportPerfEnabled': (rpc) => rpc.runtime.reportPerfEnabled({}),
  'skills/createTargetDirectory': (rpc) => rpc.skills.createTargetDirectory({ targetId: 'codex' }),
  'skills/knownProjectPaths': (rpc) => rpc.skills.knownProjectPaths({}),
  'skills/managedMarkdown': (rpc) => rpc.skills.managedMarkdown({ skillName: 'alpha-skill' }),
  'skills/observations': (rpc) => rpc.skills.observations({}),
  'skills/previewReconcileAll': (rpc) => rpc.skills.previewReconcileAll({}),
  'skills/projectInventories': (rpc) => rpc.skills.projectInventories({}),
  'skills/projectMarkdown': (rpc) =>
    rpc.skills.projectMarkdown({
      projectPath: '/fixture/projects/opaque-project-source',
      runtimeDirId: 'agents-project',
      skillName: 'skill-name',
    }),
  'skills/reconcileAll': (rpc) => rpc.skills.reconcileAll({}),
  'skills/reconcileOne': (rpc) => rpc.skills.reconcileOne({ skillName: 'alpha-skill' }),
  'skills/refreshSnapshot': (rpc) => rpc.skills.refreshSnapshot({}),
  'skills/saveConfig': async (rpc) => await rpc.skills.saveConfig((await rpc.skills.snapshot({})).config),
  'skills/saveManagedMarkdown': async (rpc) => {
    const { content, sha256: baseSha256, skillName } = await rpc.skills.managedMarkdown({ skillName: 'alpha-skill' });
    return await rpc.skills.saveManagedMarkdown({ baseSha256, content, skillName });
  },
  'skills/snapshot': (rpc) => rpc.skills.snapshot({}),
  'skills/toggleProjection': (rpc) => rpc.skills.toggleProjection({ enabled: false, skillName: 'beta-skill' }),
  'sync/fleet': (rpc) => rpc.sync.fleet({}),
  'work/attention': (rpc) => rpc.work.attention({ limit: 100, machineId: null }),
  'workAttempts/list': (rpc) => rpc.workAttempts.list({ limit: 20 }),
  'workRouting/context': (rpc) => rpc.workRouting.context({}),
  'workRouting/qualify': (rpc) => rpc.workRouting.qualify({ target: TARGET }),
  'workThreads/detail': (rpc) => rpc.workThreads.detail({ threadId: '12000000-0000-4000-8000-000000000001' }),
  'workThreads/list': (rpc) =>
    rpc.workThreads.list({ cursor: null, limit: 50, project: null, search: null, tab: 'open' }),
};

/** What these pages have no answer for. A test that needs one gives it itself. */
const REFUSED: Partial<Record<ApiOperation, string>> = {
  'campaign/setLabelOverride': 'InvalidInput',
  'delegation/cancel': 'Unavailable',
  'delegation/recordAcceptance': 'Unavailable',
  'projectGroup/save': 'EngineUnavailable',
  'report/focusedBreakdown': 'IncompatibleStore',
  'report/focusedOverview': 'IncompatibleStore',
  'report/focusedSupport': 'IncompatibleStore',
  'report/revisionBootstrap': 'IncompatibleStore',
  'report/revisionManifest': 'IncompatibleStore',
  'session/campaignChildren': 'IncompatibleStore',
  'session/detail': 'Unavailable',
  'session/lookup': 'IncompatibleStore',
  'session/neighbors': 'IncompatibleStore',
  'session/page': 'IncompatibleStore',
  'session/vcs': 'Unavailable',
  'sync/setMachineLabel': 'EngineUnavailable',
  'workAttempts/release': 'EngineUnavailable',
  'workAttempts/start': 'EngineUnavailable',
  'workAttempts/stop': 'EngineUnavailable',
};
describe('the API of the browser tests', () => {
  const realFetch = globalThis.fetch;
  /** The client asks the address that its page is on, and a unit test is on none. */
  const askedHere = async <Answer>(read: (rpc: WebContractClient) => Promise<Answer>): Promise<Answer> => {
    const stand = spyOn(globalThis, 'fetch').mockImplementation(
      Object.assign(
        (input: Parameters<typeof fetch>[0], init?: RequestInit) => realFetch(`${server.origin}${input}`, init),
        {
          preconnect: realFetch.preconnect,
        },
      ),
    );
    try {
      return await read(createBrowserWebRpcClient());
    } finally {
      stand.mockRestore();
    }
  };

  test('has every operation of the contract', () => {
    const known = [...Object.keys(ANSWERED), ...Object.keys(REFUSED), 'workThreads/command'];
    expect(known.sort()).toEqual(Object.keys(rpcErrorFamilies).sort());
  });

  for (const [operation, read] of Object.entries(ANSWERED)) {
    test(`answers ${operation} so that the pages can read it`, async () => {
      expect(await askedHere(read)).toBeDefined();
    });
  }

  for (const [operation, code] of Object.entries(REFUSED)) {
    test(`refuses ${operation} as the contract allows`, async () => {
      const answer = await ask(`/api/v1/${operation}`, { body: '{}', method: 'POST' });
      expect(rpcErrorFamilies[operation]).toContain(code);
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(await answer.json()).toMatchObject({ error: { code } });
    });
  }

  test('a refusal reaches the page as a failure that the operation declares', async () => {
    const refusal = askedHere((rpc) => rpc.sync.setMachineLabel({ label: 'A name' }));
    expect(refusal).rejects.toMatchObject({ code: 'EngineUnavailable', defined: true });
    await refusal.catch(() => undefined);
  });

  test('keeps what a page writes', async () => {
    const { rows } = await askedHere((rpc) =>
      rpc.workThreads.list({ cursor: null, limit: 50, project: null, search: null, tab: 'open' }),
    );
    expect(rows.length).toBeGreaterThan(5);
    const created = await askedHere((rpc) =>
      rpc.workThreads.command({
        commandId: '90000000-0000-4000-8000-000000000001',
        intent: null,
        links: [],
        objective: null,
        op: 'create',
        projectLabel: null,
        title: 'A task of this test',
      }),
    );
    expect(created).toMatchObject({ applied: true, ok: true });
    const after = await askedHere((rpc) =>
      rpc.workThreads.list({ cursor: null, limit: 50, project: null, search: 'A task of this test', tab: 'open' }),
    );
    expect(after.rows).toHaveLength(1);
  });

  test('gives the Skills of the pictures to the page that asks for them', async () => {
    const pathsOf = async (headers: Record<string, string>): Promise<unknown[]> =>
      await (await ask(apiPath('skills/knownProjectPaths'), { body: '{}', headers, method: 'POST' })).json();
    const ofPictures = await pathsOf({ 'x-ai-usage-e2e-skills-fixture': 'visual' });
    expect(ofPictures.length).toBeLessThan((await pathsOf({})).length);
  });

  test('has no other operation, and takes none by another method', async () => {
    expect((await ask('/api/v1/skills/unknown', { body: '{}', method: 'POST' })).status).toBe(404);
    expect((await ask('/api/v1/skills/snapshot')).status).toBe(405);
  });

  test('a test can refuse only what the operation refuses', () => {
    const outage = { code: 'Unavailable', message: 'Not now.' };
    expect(refused('quota/history', outage)).toMatchObject({
      body: JSON.stringify({ error: { code: 'Unavailable', data: {}, message: 'Not now.' } }),
      status: 500,
    });
    expect(() => refused('quota/history', { ...outage, code: 'SkillsConflict' })).toThrow('no quota/history');
  });
});

describe('the pages of the browser tests', () => {
  test('are the one document, whose policy and forms are those of the build', async () => {
    for (const [encodings, content] of [
      ['gzip, br', 'static-e2e brotli'],
      ['gzip', 'static-e2e gzip'],
      ['identity', 'static-e2e plain'],
    ] as const) {
      const page = await ask('/sessions/a%2Fb?range=7d', { headers: { 'accept-encoding': encodings } });
      expect(await page.text()).toBe(content);
      expect(page.status).toBe(200);
      expect(Object.fromEntries(page.headers)).toMatchObject({
        'cache-control': 'no-cache',
        'content-security-policy': SHELL.contentSecurityPolicy,
        'referrer-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
      });
    }
  });

  test('tell an address without a page from a file that is not there', async () => {
    const statuses = async (addresses: readonly string[]): Promise<number[]> =>
      await Promise.all(addresses.map(async (address) => (await ask(address)).status));
    expect(await statuses(['/', '/quotas', '/%71uotas', '/_app/immutable/a.js'])).toEqual([200, 200, 200, 200]);
    expect(await statuses(['/unknown', '/sessions/', '/sessions/a/b', '/_app/b.js', '/%zz'])).toEqual([
      404, 404, 404, 404, 400,
    ]);
    const slashed = await ask('/quotas/?range=7d');
    expect([slashed.status, slashed.headers.get('location')]).toEqual([308, '/quotas?range=7d']);
  });

  test('are those of the demo for a page that asks for it, with its tasks and nothing else', async () => {
    const headers = { [MODE_HEADER]: 'demo' };
    expect(await (await ask('/', { headers })).text()).toStartWith('static-demo');
    const managed = await ask('/quotas', { headers });
    expect([managed.status, managed.headers.get('location')]).toEqual([307, '/']);
    const question = JSON.stringify({ cursor: null, limit: 50, project: null, search: null, tab: 'open' });
    const tasks = await ask(apiPath('workThreads/list'), { body: question, headers, method: 'POST' });
    expect(tasks.status).toBe(200);
    for (const address of [apiPath('skills/snapshot'), '/api/source-control', '/api/manual-merge/download']) {
      const withheld = await ask(address, { headers });
      expect([withheld.status, await withheld.text()]).toEqual([404, '']);
    }
  });

  test('are never those of the product', async () => {
    const directory = await buildsOf(SHELL);
    expect(startWebServer({ directory, port: 0 })).rejects.toThrow(UnusablePagesError);
  });
});

describe('the source control of the browser tests', () => {
  test('tells what it has, then each change and each new report', async () => {
    const end = new AbortController();
    const events = await ask('/api/source-control', { signal: end.signal });
    const reader = events.body?.pipeThrough(new TextDecoderStream()).getReader();
    let told = '';
    const until = async (text: string): Promise<void> => {
      while (!told.includes(text)) {
        const next = await reader?.read();
        if (next?.value === undefined) {
          throw new Error(`It ended before ${text}.`);
        }
        told += next.value;
      }
    };
    await until('data: {"state":"live"}');
    expect(told).toStartWith('retry: 3000\n\nevent: snapshot\nid: e2e-usage-engine:1\n');
    const command = (body: unknown) =>
      ask('/api/source-control/command', { body: JSON.stringify(body), method: 'POST' });
    expect(await (await command({ command: 'run-all' })).json()).toMatchObject({
      accepted: true,
      ok: true,
      snapshot: { generation: 2, runningCount: 1 },
    });
    await until('event: report-published');
    const unknown = await command({ command: 'unknown' });
    expect([unknown.status, await unknown.json()]).toMatchObject([400, { ok: false }]);
    end.abort();
  });
});
