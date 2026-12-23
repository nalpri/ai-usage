import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, type Rejection, refusalOf } from '../checks';
import { parseJsonText } from '../decode';
import { canonicalJson, type JsonValue } from '../digest';
import { assertPublishable } from '../evidence';
import { errorCode } from '../refusal';
import { hostToolEnvironment } from '../run-command';
import { type Clock, INNER } from '../sandbox/environment';
import { type HostTools, resolveHostTools } from '../sandbox/host-tools';
import { isRunning } from '../sandbox/processes';
import { openSandbox, type Sandbox, type StepResult, withSandbox, withSandboxes } from '../sandbox/sandbox';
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

const waitUntil = async (holds: () => boolean | Promise<boolean>, timeoutMs = STEP_TIMEOUT_MS): Promise<boolean> => {
  const deadline = performance.now() + timeoutMs;
  while (!(await holds())) {
    if (performance.now() > deadline) {
      return false;
    }
    await Bun.sleep(20);
  }
  return true;
};

const parallelIsolation: Check = {
  id: 'H1.parallel-isolation',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const reference = await tree();
    const runs = ['first', 'second'].map((marker) => ({ marker, root: path.join(temporaryDirectory, marker) }));
    const options = runs.map(({ root }) => ({ root, tree: reference }));
    const report = await withSandboxes(options, async (sandboxes) => {
      // Same port, same file, same command: only isolation keeps both alive.
      for (const [index, sandbox] of sandboxes.entries()) {
        const marker = runs[index]?.marker ?? '';
        sandbox.start({
          command: probeCommand('serve', { marker, port: SHARED_PORT }),
          timeoutMs: STEP_TIMEOUT_MS,
        });
        if (!(await waitUntil(() => exists(path.join(sandbox.world.work, 'marker'))))) {
          throw new Error('The sandboxed server did not start.');
        }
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
      const processes = sandboxes.map((sandbox) => sandbox.members().length);
      return leaks.length > 0 || processes.some((count) => count !== 1)
        ? failed('sandbox.shared-state', { leaks, processes })
        : passed('sandbox.isolated', { port: SHARED_PORT, sandboxes: runs.length });
    });
    const remains = await Promise.all(runs.map(({ root }) => exists(root)));
    return remains.includes(true) ? failed('sandbox.files-left', { remains }) : report;
  },
};

const EXPECTED_DENIALS = {
  'connect host loopback': 'ECONNREFUSED',
  'read host file': 'ENOENT',
  'read host home': 'ENOENT',
  'remount product writable': 'refused',
  'signal host process': 'ESRCH',
  'write effects': 'EROFS',
  'write product': 'EROFS',
  'write root': 'EROFS',
  'write runtime': 'EROFS',
  'write tools': 'EROFS',
  'write verifier': 'EROFS',
} as const;

const EXPECTED_NETWORK = { interfaces: ['lo'], routes: 0 };
const EXPECTED_WRITABLE_MOUNTS = ['/dev/null', '/dev/urandom', '/dev/zero', '/proc', '/tmp', '/work'];
/** Beside these, a sandbox may hold shared libraries and nothing else: no other program, no configuration. */
const EXPECTED_FILES = new Set([
  '/dev/null',
  '/dev/urandom',
  '/dev/zero',
  '/etc/group',
  '/etc/hosts',
  '/etc/passwd',
  INNER.bun,
]);
const EXPECTED_PROGRAMS = new Set(['cat', 'mount', 'setpriv', 'umount']);
const SHARED_LIBRARY = /\.so(?:\.\d+)*$/;

const unexpectedFiles = (files: JsonValue | undefined): string[] =>
  (Array.isArray(files) ? files.map(String) : ['no listing']).filter(
    (entry) =>
      !(EXPECTED_FILES.has(entry) || EXPECTED_PROGRAMS.has(path.basename(entry)) || SHARED_LIBRARY.test(entry)),
  );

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
    let signals = 0;
    const countSignal = (): void => {
      signals += 1;
    };
    process.on('SIGURG', countSignal);
    const listener = Bun.serve({
      fetch: () => {
        reached += 1;
        return new Response('host');
      },
      hostname: '127.0.0.1',
      port: 0,
    });
    try {
      const view = await withSandbox(
        { root: path.join(temporaryDirectory, 'sandbox'), tree: reference },
        async (sandbox) => {
          await probe(sandbox, 'signal-group');
          return probe(sandbox, 'sentinels', {
            hostFile,
            hostHome: homedir(),
            hostPid: process.pid,
            hostPort: listener.port ?? 0,
            mountTool: mount,
            readOnly: {
              product: INNER.product,
              effects: INNER.effects,
              root: '',
              tools: INNER.tools,
              verifier: INNER.verifier,
            },
            readOnlyFile: INNER.bun,
          });
        },
      );
      const { files, ...facts } = view;
      const observed = {
        ...facts,
        hostRequests: reached,
        hostSignals: signals,
        unexpectedFiles: unexpectedFiles(files).length,
      };
      const expected = {
        environment: EXPECTED_ENVIRONMENT,
        hostname: 'fixture-host',
        hostRequests: 0,
        hostSignals: 0,
        nestedNamespaces: '0',
        network: EXPECTED_NETWORK,
        outcomes: EXPECTED_DENIALS,
        unexpectedFiles: 0,
        writableMounts: EXPECTED_WRITABLE_MOUNTS,
      };
      return canonicalJson(observed) === canonicalJson(expected)
        ? passed('sandbox.boundary-holds', observed)
        : failed('sandbox.boundary-open', observed);
    } finally {
      process.off('SIGURG', countSignal);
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
        Number(advancing.startedAt) >= startedAt &&
        Number(advancing.startedAt) - startedAt < STEP_TIMEOUT_MS &&
        // A child reads the clock of its parent, not a new one: to the resolution of the shared origin.
        Number(advancing.childWall) >= Number(advancing.beforeChild) &&
        Number(advancing.childWall) - Number(advancing.beforeChild) < STEP_TIMEOUT_MS;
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

const SIDE_EFFECT = { code: 'sandbox.side-effect' } as const;

/**
 * Opens below a directory that does not exist, so the very first thing a sandbox creates fails. A refusal that comes
 * after it, or never, is seen as that failure and not mistaken for the refusal under test.
 */
const openingRefusal = async (
  fixture: Record<string, unknown>,
  { temporaryDirectory, tree }: CheckContext,
): Promise<Rejection[]> => {
  try {
    const root = path.join(temporaryDirectory, 'absent', 'refused');
    return await refusalOf(async () => openSandbox({ fixture, root, tree: await tree() }));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return [SIDE_EFFECT];
    }
    throw error;
  }
};

const forbiddenRequests: Check = {
  id: 'H1.rejects-forbidden-requests',
  kind: 'challenge',
  run: async (context) => {
    const { temporaryDirectory, tree } = context;
    const outcomes: Parameters<typeof judgeChallenges>[0][number][] = [];
    for (const { change, code, fault } of FORBIDDEN_FIXTURES) {
      outcomes.push({ expected: { code }, fault, observed: await openingRefusal(fixtureWith(change), context) });
    }
    const outside = path.join(temporaryDirectory, 'outside');
    await mkdir(outside);
    await withSandbox({ root: path.join(temporaryDirectory, 'sandbox'), tree: await tree() }, async (sandbox) => {
      for (const [index, { code, env, fault }] of FORBIDDEN_STEPS.entries()) {
        const command = [INNER.bun, '-e', `require('node:fs').writeFileSync('/work/ran-${index}', '')`];
        const observed = await refusalOf(
          async () => sandbox.start({ command, env, timeoutMs: STEP_TIMEOUT_MS }).finished,
        );
        outcomes.push({ expected: { code }, fault, observed });
      }
      // One of these existing on the host and the other only inside, both are links the product may well create.
      await probe(sandbox, 'plant-links', { links: { inward: INNER.product, outward: outside } });
      for (const link of ['inward', 'outward']) {
        outcomes.push({
          expected: { code: 'fixture.path-escape' },
          fault: `file written through an ${link} link the product planted`,
          observed: await refusalOf(() => sandbox.write({ [`${link}/planted`]: { content: 'x' } })),
        });
      }
      await sandbox.write({ 'home/history.jsonl': { content: 'x', modifiedAt: '2026-07-15T10:00:00.000Z' } });
      // By now a step that started despite its refusal has had the time of several others to leave its file.
      const written = await readdir(sandbox.world.work);
      if (written.some((name) => name.startsWith('ran-')) || (await readdir(outside)).length > 0) {
        outcomes.push({ expected: { code: 'none' }, fault: 'refused request', observed: [SIDE_EFFECT] });
      }
      const { mtimeMs } = await stat(path.join(sandbox.world.work, 'home', 'history.jsonl'));
      if (mtimeMs !== Date.parse('2026-07-15T10:00:00.000Z')) {
        throw new Error('An allowed file was not written as asked.');
      }
    });
    return judgeChallenges(outcomes);
  },
};

const MEBIBYTE = 1024 * 1024;

const runawayTools = ({ cat }: HostTools) => [
  {
    behaviour: { kind: 'hang' },
    code: 'sandbox.timeout',
    fault: 'child that never answers',
    limits: {},
    step: { timeoutMs: 1000 },
  },
  {
    behaviour: { kind: 'flood' },
    code: 'sandbox.output-limit',
    fault: 'child with unbounded output',
    limits: {},
    step: { outputLimitBytes: MEBIBYTE },
  },
  {
    behaviour: { holdMs: STEP_TIMEOUT_MS, kind: 'allocate', megabytes: 512 },
    code: 'sandbox.memory-limit',
    fault: 'child with unbounded memory',
    limits: { memoryBytes: 256 * MEBIBYTE },
    step: {},
  },
  {
    behaviour: { command: [cat, '/dev/zero'], kind: 'multiply' },
    code: 'sandbox.timeout',
    fault: 'child that keeps starting others while it is being ended',
    limits: {},
    step: { timeoutMs: 600 },
  },
];

const runawayProcesses: Check = {
  id: 'H1.stops-runaway-processes',
  kind: 'challenge',
  run: async ({ temporaryDirectory, tree }) => {
    const reference = await tree();
    const outcomes: Parameters<typeof judgeChallenges>[0][number][] = [];
    for (const [index, { behaviour, code, fault, limits, step }] of runawayTools(await resolveHostTools()).entries()) {
      const fixture = fixtureWith({ tools: { runaway: behaviour } });
      const root = path.join(temporaryDirectory, `limits-${index}`);
      const observed = await withSandbox({ fixture, limits, root, tree: reference }, async (sandbox) => {
        const { ending } = await sandbox.run({ command: ['runaway'], timeoutMs: STEP_TIMEOUT_MS, ...step });
        // A tool stopped before it did anything would prove nothing about the limit.
        const started = sandbox.calls().length === 1 ? [] : [{ code: 'sandbox.tool-not-started' }];
        const left = sandbox.members().length === 0 ? [] : [{ code: 'sandbox.descendant-left' }];
        return [{ code: `sandbox.${ending}` }, ...started, ...left];
      });
      outcomes.push({ expected: { code }, fault, observed });
    }
    const daemon = (megabytes: number) =>
      fixtureWith({ tools: { daemon: { kind: 'detach', megabytes, port: SHARED_PORT } } });
    const left = await withSandbox(
      { fixture: daemon(1), root: path.join(temporaryDirectory, 'detached'), tree: reference },
      async (sandbox) => {
        await sandbox.run({ command: ['daemon'], timeoutMs: STEP_TIMEOUT_MS });
        // Closing then refuses with `sandbox.survivors` if it outlives the sandbox too.
        return sandbox.members();
      },
    );
    outcomes.push({
      expected: { code: 'sandbox.descendant-left' },
      fault: 'child that outlives its parent',
      observed: left.map(() => ({ code: 'sandbox.descendant-left' })),
    });
    const limits = { memoryBytes: 256 * MEBIBYTE };
    outcomes.push({
      expected: { code: 'sandbox.memory-limit' },
      fault: 'child whose memory grows after its step ended',
      observed: await refusalOf(() =>
        withSandbox(
          { fixture: daemon(512), limits, root: path.join(temporaryDirectory, 'grown'), tree: reference },
          async (sandbox) => {
            await sandbox.run({ command: ['daemon'], timeoutMs: STEP_TIMEOUT_MS });
            await waitUntil(() => sandbox.members().length === 0);
          },
        ),
      ),
    });
    return judgeChallenges(outcomes);
  },
};

/** Whatever the product leaves, the files go and the verdict stands. */
const cleansUp: Check = {
  id: 'H1.removes-locked-files',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const root = path.join(temporaryDirectory, 'sandbox');
    await withSandbox({ root, tree: await tree() }, (sandbox) => probe(sandbox, 'lock-directory'));
    return (await exists(root)) ? failed('sandbox.files-left') : passed('sandbox.files-removed');
  },
};

const RUNNER_SCRIPT = path.resolve(import.meta.dir, '../sandbox/abandoned-runner.ts');

const endsWithItsRunner: Check = {
  id: 'H1.ends-with-its-runner',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const { bun, directory } = await tree();
    const root = path.join(temporaryDirectory, 'abandoned');
    const runner = Bun.spawn([bun, '--no-env-file', RUNNER_SCRIPT, bun, directory, root], {
      env: hostToolEnvironment(),
      stderr: 'ignore',
      stdout: 'pipe',
    });
    try {
      const { value } = await runner.stdout.getReader().read();
      const left = parseJsonText(new TextDecoder().decode(value), 'sandbox.runner-failed', 'The runner output');
      const pids = Array.isArray(left) ? left.map(Number) : [];
      runner.kill('SIGKILL');
      await runner.exited;
      const isOver = await waitUntil(() => !pids.some(isRunning), 5000);
      return pids.length === 2 && isOver
        ? passed('sandbox.ended-with-runner', { processes: pids.length })
        : failed('sandbox.outlived-runner', { processes: pids.length, running: pids.filter(isRunning).length });
    } finally {
      runner.kill('SIGKILL');
    }
  },
};

const fakeTools: Check = {
  id: 'H1.fake-tools',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const fixture = fixtureWith({
      tools: {
        codex: { kind: 'json-rpc', results: { initialize: { ready: true } } },
        git: { code: 3, kind: 'exit', stderr: 'no repository\n', stdout: '' },
      },
    });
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
        calls: sandbox.calls().map((call) => ({ ...call, arguments: [...call.arguments] })),
        codex: { answers: codex.stdout.trim().split('\n'), ending: codex.ending, exitCode: codex.exitCode },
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
        codex: {
          answers: [
            '{"id":1,"result":{"ready":true}}',
            '{"id":2,"error":{"code":-32601,"message":"method not found"}}',
          ],
          ending: 'exited',
          exitCode: 0,
        },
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
  const crippled = { ...hostTools, unshare: hostTools.cat };
  const rejections = await refusalOf(async () => openSandbox({ hostTools: crippled, root, tree: await tree() }));
  return (await exists(root)) ? [...rejections, SIDE_EFFECT] : rejections;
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
  cleansUp,
  endsWithItsRunner,
  fakeTools,
  privateEvidence,
  failsClosed,
]);
