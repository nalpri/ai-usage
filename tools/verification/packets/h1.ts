import { mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, type Rejection, refusalOf } from '../checks';
import { parseJsonText } from '../decode';
import { canonicalJson, type JsonValue } from '../digest';
import { assertPublishable } from '../evidence';
import { type Clock, INNER } from '../sandbox/environment';
import { readToolCalls } from '../sandbox/fake-tools';
import { callLogPath, decodeFixture } from '../sandbox/fixture';
import { resolveHostTools } from '../sandbox/host-tools';
import { openSandbox, type Sandbox, type StepResult, withSandbox } from '../sandbox/sandbox';
import { writeFixture } from '../sandbox/world';
import { definePacket } from './define';

const STEP_TIMEOUT_MS = 15_000;
const SHARED_PORT = 4173;
const PROBE = `${INNER.verifier}/probe.ts`;

const probeCommand = (operation: string, input: JsonValue = {}): string[] => [
  INNER.bun,
  PROBE,
  operation,
  JSON.stringify(input),
];

const readProbe = ({ ending, exitCode, stdout }: StepResult): Record<string, JsonValue> => {
  if (ending !== 'exited' || exitCode !== 0) {
    throw new Error(`The probe ended with ${ending} ${exitCode}.`);
  }
  return parseJsonText(stdout, 'sandbox.probe-failed', 'The probe output') as Record<string, JsonValue>;
};

const probe = async (
  sandbox: Sandbox,
  operation: string,
  input: JsonValue = {},
  options: { readonly clock?: Clock; readonly env?: Readonly<Record<string, string>> } = {},
): Promise<Record<string, JsonValue>> =>
  readProbe(await sandbox.run({ ...options, command: probeCommand(operation, input), timeoutMs: STEP_TIMEOUT_MS }));

const exists = async (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

const waitForFile = async (target: string): Promise<void> => {
  const deadline = performance.now() + STEP_TIMEOUT_MS;
  while (!(await exists(target))) {
    if (performance.now() > deadline) {
      throw new Error('The sandboxed server did not start.');
    }
    await Bun.sleep(20);
  }
};

const parallelIsolation: Check = {
  id: 'H1.parallel-isolation',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const reference = await tree();
    const runs = ['first', 'second'].map((marker) => ({ marker, root: path.join(temporaryDirectory, marker) }));
    const sandboxes = await Promise.all(runs.map(({ root }) => openSandbox({ root, tree: reference })));
    try {
      // Same port, same file, same command: only isolation keeps both alive.
      for (const [index, sandbox] of sandboxes.entries()) {
        const marker = runs[index]?.marker ?? '';
        sandbox.start({
          command: probeCommand('serve', { marker, port: SHARED_PORT }),
          timeoutMs: STEP_TIMEOUT_MS,
        });
        await waitForFile(path.join(sandbox.world.work, 'marker'));
      }
      const views = await Promise.all(sandboxes.map((sandbox) => probe(sandbox, 'neighbours', { port: SHARED_PORT })));
      const leaks = views.flatMap((view, index) => {
        const { marker } = runs[index] ?? { marker: '' };
        const others = runs.filter((run) => run.marker !== marker).map((run) => run.marker);
        const text = canonicalJson(view);
        return view.marker === marker && view.served === marker && !others.some((other) => text.includes(other))
          ? []
          : [marker];
      });
      const members = await Promise.all(sandboxes.map((sandbox) => sandbox.members()));
      if (leaks.length > 0 || members.some((pids) => pids.length !== 1)) {
        return failed('sandbox.shared-state', { leaks, processes: members.map((pids) => pids.length) });
      }
    } finally {
      await Promise.all(sandboxes.map((sandbox) => sandbox.close()));
    }
    const remains = await Promise.all(runs.map(({ root }) => exists(root)));
    return remains.includes(true)
      ? failed('sandbox.files-left', { remains })
      : passed('sandbox.isolated', { port: SHARED_PORT, sandboxes: runs.length });
  },
};

const EXPECTED_DENIALS = {
  'connect host loopback': 'ECONNREFUSED',
  'read host file': 'ENOENT',
  'read host home': 'ENOENT',
  'remount product writable': 'refused',
  'signal host process': 'ESRCH',
  'write product': 'EROFS',
  'write root': 'EROFS',
  'write runtime': 'EROFS',
  'write tools': 'EROFS',
  'write verifier': 'EROFS',
} as const;

const EXPECTED_NETWORK = { interfaces: ['lo'], routes: 0 };

const EXPECTED_ENVIRONMENT = [
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'HOME',
  'LANG',
  'PATH',
  'TMPDIR',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
];

const hostBoundary: Check = {
  id: 'H1.host-boundary',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const hostFile = path.join(temporaryDirectory, 'sentinel');
    await writeFile(hostFile, 'host');
    const { mount } = await resolveHostTools();
    const reference = await tree();
    let reached = 0;
    const listener = Bun.serve({
      fetch: () => {
        reached += 1;
        return new Response('host');
      },
      hostname: '127.0.0.1',
      port: 0,
    });
    try {
      const { environment, network, outcomes } = await withSandbox(
        { root: path.join(temporaryDirectory, 'sandbox'), tree: reference },
        (sandbox) =>
          probe(sandbox, 'sentinels', {
            hostFile,
            hostHome: homedir(),
            hostPid: process.pid,
            hostPort: listener.port ?? 0,
            mountTool: mount,
            readOnly: {
              product: INNER.product,
              root: '',
              runtime: path.posix.dirname(INNER.bun),
              tools: INNER.tools,
              verifier: INNER.verifier,
            },
          }),
      );
      const closed =
        reached === 0 &&
        canonicalJson(outcomes ?? null) === canonicalJson(EXPECTED_DENIALS) &&
        canonicalJson(network ?? null) === canonicalJson(EXPECTED_NETWORK) &&
        canonicalJson(environment ?? null) === canonicalJson(EXPECTED_ENVIRONMENT);
      const evidence = {
        environment: environment ?? null,
        hostRequests: reached,
        network: network ?? null,
        outcomes: outcomes ?? null,
      };
      return closed ? passed('sandbox.boundary-holds', evidence) : failed('sandbox.boundary-open', evidence);
    } finally {
      await listener.stop(true);
    }
  },
};

const TRANSITIONS = [
  { at: '2026-03-29T00:59:59.999Z', dayHours: 23, paris: '2026-03-29T01:59:59.999' },
  { at: '2026-03-29T01:00:00.000Z', dayHours: 23, paris: '2026-03-29T03:00:00.000' },
  { at: '2026-10-25T00:59:59.999Z', dayHours: 25, paris: '2026-10-25T02:59:59.999' },
  { at: '2026-10-25T01:00:00.000Z', dayHours: 25, paris: '2026-10-25T02:00:00.000' },
] as const;

const PAUSE_MS = 40;

const virtualClock: Check = {
  id: 'H1.virtual-clock',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) =>
    withSandbox({ root: path.join(temporaryDirectory, 'sandbox'), tree: await tree() }, async (sandbox) => {
      for (const { at, dayHours, paris } of TRANSITIONS) {
        const expected = {
          'Europe/Paris': { dayHours, local: paris, utc: at },
          UTC: { dayHours: 24, local: at.slice(0, -1), utc: at },
        };
        for (const [zone, reading] of Object.entries(expected)) {
          const observed = await probe(sandbox, 'clock', {}, { clock: { at, mode: 'frozen' }, env: { TZ: zone } });
          if (canonicalJson(observed) !== canonicalJson(reading)) {
            return failed('clock.wrong-reading', { expected: reading, observed, zone });
          }
        }
      }
      const at = '2026-07-15T10:00:00.000Z';
      const startedAt = Date.parse(at);
      const frozen = await probe(sandbox, 'elapsed', { sleepMs: PAUSE_MS }, { clock: { at, mode: 'frozen' } });
      const advancing = await probe(sandbox, 'elapsed', { sleepMs: PAUSE_MS }, { clock: { at, mode: 'advancing' } });
      const holds =
        frozen.startedAt === startedAt &&
        frozen.wallMs === 0 &&
        frozen.childWall === startedAt &&
        Number(frozen.monotonicMs) >= PAUSE_MS &&
        Number(advancing.wallMs) >= PAUSE_MS &&
        Number(advancing.startedAt) - startedAt < STEP_TIMEOUT_MS;
      return holds
        ? passed('clock.deterministic', { instants: TRANSITIONS.length, zones: ['UTC', 'Europe/Paris'] })
        : failed('clock.not-controlled', { advancing, frozen });
    }),
};

const fixtureWith = (change: Readonly<Record<string, unknown>>): Record<string, unknown> => ({
  files: {},
  id: 'forbidden',
  tools: {},
  version: 1,
  ...change,
});

const file = (relativePath: string) => ({ files: { [relativePath]: { content: 'x' } } });

const FORBIDDEN_FIXTURES = [
  { change: file('../outside'), code: 'fixture.path-escape', fault: 'file above the fixture root' },
  { change: file('/etc/outside'), code: 'fixture.path-escape', fault: 'file at an absolute path' },
  { change: file('home/../../outside'), code: 'fixture.path-escape', fault: 'file climbing out on the way' },
  {
    change: { tools: { '../codex': { code: 0, kind: 'exit', stderr: '', stdout: '' } } },
    code: 'fixture.path-escape',
    fault: 'tool named outside the tool directory',
  },
  { change: { tools: { codex: { kind: 'host' } } }, code: 'provider.real-forbidden', fault: 'installed provider' },
  { change: { network: 'host' }, code: 'fixture.invalid', fault: 'capability the fixture format does not have' },
] as const;

const FORBIDDEN_STEPS = [
  { code: 'environment.not-allowlisted', env: { ANTHROPIC_API_KEY: 'synthetic' }, fault: 'credential variable' },
  { code: 'environment.not-allowlisted', env: { PATH: '/usr/bin' }, fault: 'search path of its own' },
  {
    code: 'provider.real-forbidden',
    env: { AI_USAGE_CODEX_EXECUTABLE: '/usr/bin/codex' },
    fault: 'provider executable outside the fakes',
  },
] as const;

/** A refusal that came too late is reported beside its code, which fails the challenge. */
const refusedCleanly = async (run: () => Promise<unknown>, untouched: () => Promise<boolean>): Promise<Rejection[]> => {
  const rejections = await refusalOf(run);
  return (await untouched()) ? rejections : [...rejections, { code: 'sandbox.side-effect' }];
};

const forbiddenRequests: Check = {
  id: 'H1.rejects-forbidden-requests',
  kind: 'challenge',
  run: async ({ temporaryDirectory, tree }) => {
    const reference = await tree();
    const root = path.join(temporaryDirectory, 'refused');
    const outcomes: Parameters<typeof judgeChallenges>[0][number][] = [];
    for (const { change, code, fault } of FORBIDDEN_FIXTURES) {
      outcomes.push({
        expected: { code },
        fault,
        observed: await refusedCleanly(
          () => openSandbox({ fixture: fixtureWith(change), root, tree: reference }),
          async () => !(await exists(root)),
        ),
      });
    }
    await withSandbox({ root: path.join(temporaryDirectory, 'sandbox'), tree: reference }, async (sandbox) => {
      for (const { code, env, fault } of FORBIDDEN_STEPS) {
        outcomes.push({
          expected: { code },
          fault,
          observed: await refusedCleanly(
            async () => sandbox.start({ command: ['/bin/true'], env, timeoutMs: STEP_TIMEOUT_MS }).finished,
            async () => (await sandbox.members()).length === 0,
          ),
        });
      }
      const outside = path.join(temporaryDirectory, 'outside');
      await mkdir(outside);
      await symlink(outside, path.join(sandbox.world.work, 'link'));
      outcomes.push({
        expected: { code: 'fixture.path-escape' },
        fault: 'file written through a link the product planted',
        observed: await refusedCleanly(
          () => writeFixture(sandbox.world.work, 'link/planted', 'x'),
          async () => (await readdir(outside)).length === 0,
        ),
      });
    });
    return judgeChallenges(outcomes);
  },
};

const MEBIBYTE = 1024 * 1024;

const RUNAWAY_TOOLS = [
  {
    behaviour: { kind: 'hang' },
    code: 'sandbox.timeout',
    fault: 'child that never answers',
    limits: { timeoutMs: 600 },
  },
  {
    behaviour: { kind: 'flood' },
    code: 'sandbox.output-limit',
    fault: 'child with unbounded output',
    limits: { outputLimitBytes: MEBIBYTE },
  },
  {
    behaviour: { holdMs: STEP_TIMEOUT_MS, kind: 'allocate', megabytes: 512 },
    code: 'sandbox.memory-limit',
    fault: 'child with unbounded memory',
    limits: { memoryLimitBytes: 256 * MEBIBYTE },
  },
] as const;

const runawayProcesses: Check = {
  id: 'H1.stops-runaway-processes',
  kind: 'challenge',
  run: async ({ temporaryDirectory, tree }) => {
    const reference = await tree();
    const outcomes: Parameters<typeof judgeChallenges>[0][number][] = [];
    for (const [index, { behaviour, code, fault, limits }] of RUNAWAY_TOOLS.entries()) {
      const fixture = fixtureWith({ tools: { runaway: behaviour } });
      const root = path.join(temporaryDirectory, `limits-${index}`);
      const observed = await withSandbox({ fixture, root, tree: reference }, async (sandbox) => {
        const { ending } = await sandbox.run({
          command: [`${INNER.tools}/runaway`],
          timeoutMs: STEP_TIMEOUT_MS,
          ...limits,
        });
        const left = (await sandbox.members()).length;
        return [{ code: `sandbox.${ending}` }, ...(left === 0 ? [] : [{ code: 'sandbox.descendant-left' }])];
      });
      outcomes.push({ expected: { code }, fault, observed });
    }
    const fixture = fixtureWith({ tools: { daemon: { kind: 'detach', port: SHARED_PORT } } });
    const root = path.join(temporaryDirectory, 'detached');
    const abandoned = await openSandbox({ fixture, root, tree: reference });
    try {
      await abandoned.run({ command: [`${INNER.tools}/daemon`], timeoutMs: STEP_TIMEOUT_MS });
      const left = await abandoned.members();
      outcomes.push({
        expected: { code: 'sandbox.descendant-left' },
        fault: 'child that outlives its parent',
        observed: left.map(() => ({ code: 'sandbox.descendant-left' })),
      });
    } finally {
      // Refuses with `sandbox.survivors` when a process outlives the namespace.
      await abandoned.close();
    }
    return (await exists(root)) ? failed('sandbox.files-left') : judgeChallenges(outcomes);
  },
};

const fakeTools: Check = {
  id: 'H1.fake-tools',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const fixture = decodeFixture(
      fixtureWith({
        tools: {
          codex: { kind: 'json-rpc', results: { initialize: { ready: true } } },
          git: { code: 3, kind: 'exit', stderr: 'no repository\n', stdout: '' },
        },
      }),
    );
    const options = { fixture, root: path.join(temporaryDirectory, 'sandbox'), tree: await tree() };
    return withSandbox(options, async (sandbox) => {
      const git = await sandbox.run({ command: ['git', 'status'], timeoutMs: STEP_TIMEOUT_MS });
      const requests = [
        { id: 1, method: 'initialize' },
        { id: 2, method: 'account/unknown' },
      ];
      const codex = await sandbox.run({
        command: ['codex', 'app-server'],
        stdin: requests.map((request) => `${JSON.stringify(request)}\n`).join(''),
        timeoutMs: STEP_TIMEOUT_MS,
      });
      const absent = await sandbox.run({ command: ['claude', '--version'], timeoutMs: STEP_TIMEOUT_MS });
      const observed = {
        absentExit: absent.exitCode,
        calls: await readToolCalls(callLogPath(sandbox.world)),
        codex: codex.stdout.trim().split('\n'),
        git: { exitCode: git.exitCode, stderr: git.stderr },
      };
      const expected = {
        absentExit: 127,
        calls: [
          { arguments: ['status'], method: null, tool: 'git' },
          { arguments: ['app-server'], method: null, tool: 'codex' },
          { arguments: ['app-server'], method: 'initialize', tool: 'codex' },
          { arguments: ['app-server'], method: 'account/unknown', tool: 'codex' },
        ],
        codex: ['{"id":1,"result":{"ready":true}}', '{"id":2,"error":{"code":-32601,"message":"method not found"}}'],
        git: { exitCode: 3, stderr: 'no repository\n' },
      };
      return canonicalJson(observed) === canonicalJson(expected)
        ? passed('tools.recorded', { calls: observed.calls.length })
        : failed('tools.unexpected-behaviour', { observed });
    });
  },
};

const privateEvidence: Check = {
  id: 'H1.rejects-private-evidence',
  kind: 'challenge',
  run: async () => {
    const faults = [
      { code: 'evidence.private-text', fault: 'path below the operator home', value: path.join(homedir(), 'file') },
      { code: 'evidence.private-text', fault: 'path below another home', value: 'at /Users/someone/project' },
      { code: 'evidence.private-text', fault: 'access token', value: `token ghp_${'a1'.repeat(18)}` },
      { code: 'evidence.oversized', fault: 'raw output', value: 'x'.repeat(100_000) },
    ];
    const outcomes = await Promise.all(
      faults.map(async ({ code, fault, value }) => ({
        expected: { code },
        fault,
        observed: await refusalOf(async () => assertPublishable('Evidence', { nested: [value] })),
      })),
    );
    assertPublishable('Evidence', { nested: ['/work/home/.codex', 'quota.history'] });
    return judgeChallenges(outcomes);
  },
};

const withoutNamespaces = async ({ temporaryDirectory, tree }: CheckContext): Promise<Rejection[]> => {
  const hostTools = await resolveHostTools();
  const root = path.join(temporaryDirectory, 'unavailable');
  // A host that forbids namespaces fails the first command the same way: with a message and no `ready`.
  const crippled = { ...hostTools, unshare: hostTools.rmdir };
  return refusedCleanly(
    async () => openSandbox({ hostTools: crippled, root, tree: await tree() }),
    async () => !(await exists(root)),
  );
};

const failsClosed: Check = {
  id: 'H1.fails-closed',
  kind: 'challenge',
  run: async (context) =>
    judgeChallenges([
      {
        expected: { code: 'sandbox.unavailable' },
        fault: 'host without user namespaces',
        observed: await withoutNamespaces(context),
      },
    ]),
};

export const h1 = definePacket(import.meta.path, [
  parallelIsolation,
  hostBoundary,
  virtualClock,
  forbiddenRequests,
  runawayProcesses,
  fakeTools,
  privateEvidence,
  failsClosed,
]);
