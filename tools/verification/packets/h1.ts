import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, type Rejection, refusalOf } from '../checks';
import { parseJsonText } from '../decode';
import { canonicalJson, type JsonValue, sha256 } from '../digest';
import { assertPublishable } from '../evidence';
import type { ReferenceTree } from '../reference/materialize';
import { errorCode, VerificationRefusal } from '../refusal';
import { hostToolEnvironment } from '../run-command';
import { executeCheck } from '../run-packet';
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
  'signal ended orphan': 'ESRCH',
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
const EXPECTED_PROGRAMS = new Set(['cat', 'env', 'mount', 'setpriv', 'umount']);
const SHARED_LIBRARY = /\.so(?:\.\d+)*$/;

const unexpectedFiles = (files: JsonValue | undefined): string[] =>
  (Array.isArray(files) ? files.map(String) : ['no listing']).filter(
    (entry) =>
      !(EXPECTED_FILES.has(entry) || EXPECTED_PROGRAMS.has(path.basename(entry)) || SHARED_LIBRARY.test(entry)),
  );

const EXPECTED_ENVIRONMENT = [
  'BUN_RUNTIME_TRANSPILER_CACHE_PATH',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'HOME',
  'LANG',
  'PATH',
  'TMPDIR',
  'TZDIR',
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
/** Of the time since boot, which two processes of one step measure from. */
const CLOCK_RESOLUTION_MS = 10;

const virtualClock: Check = {
  id: 'H1.virtual-clock',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) =>
    withSandbox({ root: path.join(temporaryDirectory, 'sandbox'), tree: await tree() }, async (sandbox) => {
      for (const { at, dayHours, paris } of TRANSITIONS) {
        const expected = {
          'Europe/Paris': { dayHours, local: paris, sql: paris, utc: at },
          UTC: { dayHours: 24, local: at.slice(0, -1), sql: at.slice(0, -1), utc: at },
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
        Number(advancing.childWall) >= Number(advancing.beforeChild) - CLOCK_RESOLUTION_MS &&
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
      const modifiedAt = '2026-07-15T10:00:07.123Z';
      await sandbox.write({ 'home/history.jsonl': { content: 'x', mode: '640', modifiedAt } });
      // By now a step that started despite its refusal has had the time of several others to leave its file.
      const written = await readdir(sandbox.world.work);
      if (written.some((name) => name.startsWith('ran-')) || (await readdir(outside)).length > 0) {
        outcomes.push({ expected: { code: 'none' }, fault: 'refused request', observed: [SIDE_EFFECT] });
      }
      // To the nanosecond: an implementation may cut where JavaScript rounds.
      const { mode, mtimeNs } = await stat(path.join(sandbox.world.work, 'home', 'history.jsonl'), { bigint: true });
      if (mtimeNs !== BigInt(Date.parse(modifiedAt)) * 1_000_000n || !mode.toString(8).endsWith('640')) {
        throw new Error('An allowed file was not written as asked.');
      }
    });
    return judgeChallenges(outcomes);
  },
};

const MEBIBYTE = 1024 * 1024;

interface Runaway {
  readonly behaviour: Readonly<Record<string, JsonValue>>;
  readonly code: string;
  readonly fault: string;
  /** What it must reach before its end proves anything. By default, its own start. */
  readonly isRunningAway?: (sandbox: Sandbox) => boolean;
  readonly limits?: { readonly memoryBytes: number };
  readonly step?: { readonly outputLimitBytes?: number; readonly timeoutMs?: number };
}

const RUNAWAYS: readonly Runaway[] = [
  {
    behaviour: { kind: 'hang' },
    code: 'sandbox.timeout',
    fault: 'child that never answers',
    step: { timeoutMs: 2000 },
  },
  {
    behaviour: { kind: 'flood' },
    code: 'sandbox.output-limit',
    fault: 'child with unbounded output',
    step: { outputLimitBytes: MEBIBYTE },
  },
  {
    behaviour: { holdMs: STEP_TIMEOUT_MS, kind: 'allocate', megabytes: 512 },
    code: 'sandbox.memory-limit',
    fault: 'child with unbounded memory',
    limits: { memoryBytes: 256 * MEBIBYTE },
  },
];

const multiplying = ({ cat }: HostTools): Runaway => ({
  behaviour: { command: [cat, '/dev/zero'], kind: 'multiply' },
  code: 'sandbox.timeout',
  fault: 'child that keeps starting others while it is being ended',
  isRunningAway: (sandbox) => sandbox.members().length > 5,
  // Hundreds of small processes, whose shared pages count once each: here the time limit must be the one that ends them.
  limits: { memoryBytes: 32_768 * MEBIBYTE },
  step: { timeoutMs: 1000 },
});

type Outcome = Parameters<typeof judgeChallenges>[0][number];

interface RunawayPlace {
  readonly root: string;
  readonly tree: ReferenceTree;
}

/** One runaway beside a step that behaves. Only the runaway may end, unless the limit is the sandbox's own. */
const observeRunaway = async (runaway: Runaway, { root, tree }: RunawayPlace): Promise<Outcome> => {
  const { behaviour, code, fault, isRunningAway, limits, step } = runaway;
  const fixture = fixtureWith({ tools: { runaway: behaviour } });
  const observed = await withSandbox(
    { fixture, ...(limits === undefined ? {} : { limits }), root, tree },
    async (sandbox) => {
      const bystander = { marker: 'bystander', port: SHARED_PORT };
      sandbox.start({ command: probeCommand('serve', bystander), timeoutMs: 2 * STEP_TIMEOUT_MS });
      const isServing = await waitUntil(() => exists(path.join(sandbox.world.work, 'marker')));
      const running = sandbox.start({ command: ['runaway'], timeoutMs: STEP_TIMEOUT_MS, ...step });
      const hasStarted = await waitUntil(
        () => sandbox.calls().length === 1 && (isRunningAway?.(sandbox) ?? true),
        step?.timeoutMs,
      );
      const { ending } = await running.finished;
      if (!(isServing && hasStarted)) {
        throw new VerificationRefusal('sandbox.tool-not-started', `This host is too slow to judge the ${fault}.`);
      }
      const survivors = ending === 'memory-limit' ? 0 : 1;
      const isAlone = sandbox.members().length === survivors;
      return [{ code: `sandbox.${ending}` }, ...(isAlone ? [] : [{ code: 'sandbox.wrong-survivors' }])];
    },
  );
  return { expected: { code }, fault, observed };
};

const observeDaemon = async ({ root, tree }: RunawayPlace, isStepRefused: boolean): Promise<Outcome> => {
  const fixture = fixtureWith({ tools: { daemon: { kind: 'detach', megabytes: 512, port: SHARED_PORT } } });
  let outlived = 0;
  const observed = await refusalOf(() =>
    withSandbox({ fixture, limits: { memoryBytes: 256 * MEBIBYTE }, root, tree }, async (sandbox) => {
      await sandbox.run({ command: ['daemon'], timeoutMs: STEP_TIMEOUT_MS });
      const daemons = sandbox.members();
      outlived = daemons.length;
      for (const pid of daemons) {
        process.kill(pid, 'SIGUSR2');
      }
      await waitUntil(() => sandbox.members().length === 0);
      if (isStepRefused) {
        // Told here, the crossed limit is not told a second time when the sandbox closes.
        await sandbox.run({ command: ['daemon'], timeoutMs: STEP_TIMEOUT_MS });
      }
    }),
  );
  return {
    expected: { code: 'sandbox.memory-limit' },
    fault: `child whose memory grows after its step ended, seen by ${isStepRefused ? 'the next step' : 'the end'}`,
    observed: outlived === 1 ? observed : [{ code: 'sandbox.no-daemon' }, ...observed],
  };
};

const runawayProcesses: Check = {
  id: 'H1.stops-runaway-processes',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.tree();
    const place = (name: string): RunawayPlace => ({ root: path.join(context.temporaryDirectory, name), tree });
    const outcomes = await Promise.all([
      ...RUNAWAYS.map((runaway, index) => observeRunaway(runaway, place(`limits-${index}`))),
      observeDaemon(place('grown'), false),
      observeDaemon(place('refused'), true),
    ]);
    // Alone: it takes every processor it can.
    const multiplied = await observeRunaway(multiplying(await resolveHostTools()), place('multiplied'));
    return judgeChallenges([...outcomes, multiplied]);
  },
};

const lockedFiles = async (root: string, tree: ReferenceTree): Promise<void> => {
  await withSandbox({ root, tree }, (sandbox) => probe(sandbox, 'lock-directory'));
};

/** An error thrown before the first asynchronous step of the caller. */
const immediateError = async (root: string, tree: ReferenceTree): Promise<void> => {
  const rejections = await refusalOf(() =>
    withSandbox({ root, tree }, () => {
      throw new VerificationRefusal('sandbox.given-up', 'Thrown at once.');
    }),
  );
  if (rejections[0]?.code !== 'sandbox.given-up') {
    throw new Error('The error of the caller was lost.');
  }
};

/** A check that never ends, with a process of the product still running and still able to write. */
const checkGivenUp = async (context: CheckContext, tree: ReferenceTree): Promise<number> => {
  let abandoned: Sandbox | undefined;
  let directory = '';
  const endless: Check = {
    id: 'H1.endless',
    kind: 'requirement',
    run: async ({ temporaryDirectory }) => {
      directory = temporaryDirectory;
      abandoned = await openSandbox({ root: path.join(temporaryDirectory, 'sandbox'), tree });
      abandoned.start({ command: probeCommand('serve', { marker: 'x', port: SHARED_PORT }), timeoutMs: 60_000 });
      return new Promise(() => undefined);
    },
    timeoutMs: 1000,
  };
  const { reason } = await executeCheck(endless, {
    ...context,
    temporaryDirectory: path.join(context.temporaryDirectory, 'given-up'),
  });
  if (reason !== 'harness.check-timeout' || abandoned === undefined) {
    throw new Error(`The endless check ended with ${reason}.`);
  }
  return abandoned.members().length + Number(await exists(directory));
};

/** Whatever the product leaves, the files go and the verdict stands. */
const cleansUp: Check = {
  id: 'H1.removes-locked-files',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.tree();
    const left: string[] = [];
    for (const [name, leave] of Object.entries({ immediateError, lockedFiles })) {
      const root = path.join(context.temporaryDirectory, name);
      await leave(root, tree);
      left.push(...((await exists(root)) ? [name] : []));
    }
    left.push(...((await checkGivenUp(context, tree)) === 0 ? [] : ['checkGivenUp']));
    return left.length > 0 ? failed('sandbox.files-left', { left }) : passed('sandbox.files-removed');
  },
};

const RUNNER_TIMEOUT_MS = 30_000;
const RUNNER_SCRIPT = path.resolve(import.meta.dir, '../sandbox/abandoned-runner.ts');

const endsWithItsRunner: Check = {
  id: 'H1.ends-with-its-runner',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const { bun, directory } = await tree();
    const root = path.join(temporaryDirectory, 'abandoned');
    const runner = Bun.spawn([bun, '--no-env-file', RUNNER_SCRIPT, bun, directory, root], {
      env: hostToolEnvironment(),
      killSignal: 'SIGKILL',
      stderr: 'ignore',
      stdout: 'pipe',
      timeout: RUNNER_TIMEOUT_MS,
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

/** Whole within the room for one text, and beyond it together with its size and digest. */
const ALMOST_TOO_LONG = 'a'.repeat(16_290);

const fakeTools: Check = {
  id: 'H1.fake-tools',
  kind: 'requirement',
  run: async ({ temporaryDirectory, tree }) => {
    const fixture = fixtureWith({
      tools: {
        codex: { kind: 'json-rpc', results: { initialize: { ready: true } } },
        git: { code: 3, kind: 'exit', stderr: 'no repository\n', stdout: '' },
        reader: {
          answers: [
            { asked: ['read'], stdoutOf: '<argument after --in>/words' },
            { asked: ['read'], stdout: 'nothing\n' },
            { asked: ['break'], endsBy: 'SIGTERM', stdout: 'all of it\n' },
          ],
          kind: 'script',
        },
        reviewer: { answers: [{ asked: ['exec'], reads: true }], kind: 'script' },
        waiter: {
          answers: [
            { asked: ['table', 'one'], onceAsked: [['table', 'two']], stdout: 'one\n' },
            { asked: ['table', 'two'], onceDone: ['table', 'one'], stdout: 'two\n' },
          ],
          kind: 'script',
        },
      },
    });
    const options = { fixture, root: path.join(temporaryDirectory, 'sandbox'), tree: await tree() };
    return withSandbox(options, async (sandbox) => {
      const git = await sandbox.run({ command: ['git', 'status'], timeoutMs: STEP_TIMEOUT_MS });
      const requests = [
        { id: 1, method: 'initialize', params: { version: 1 } },
        { id: 2, method: 'account/unknown' },
      ];
      const codex = await sandbox.run({
        command: ['codex', 'app-server'],
        stdin: requests.map((request) => `${JSON.stringify(request)}\n`).join(''),
        timeoutMs: STEP_TIMEOUT_MS,
      });
      await sandbox.run({ command: ['reviewer', 'exec'], stdin: ALMOST_TOO_LONG, timeoutMs: STEP_TIMEOUT_MS });
      const read = async (): Promise<string> =>
        (await sandbox.run({ command: ['reader', 'read', '--in', INNER.work], timeoutMs: STEP_TIMEOUT_MS })).stdout;
      const beforeThereAreWords = await read();
      await sandbox.write({ words: { content: 'something\n' } });
      const said = [beforeThereAreWords, await read()];
      const broken = await sandbox.run({ command: ['reader', 'break'], timeoutMs: STEP_TIMEOUT_MS });
      const absent = await sandbox.run({ command: ['claude', '--version'], timeoutMs: STEP_TIMEOUT_MS });
      const served: string[] = [];
      const wait = async (table: string): Promise<void> => {
        served.push((await sandbox.run({ command: ['waiter', 'table', table], timeoutMs: STEP_TIMEOUT_MS })).stdout);
      };
      const isWaiting = (): boolean =>
        sandbox.calls().some(({ method, tool }) => tool === 'waiter' && method === 'started');
      const first = wait('one');
      await waitUntil(isWaiting);
      const isAlone = served.length === 0;
      await Promise.all([first, wait('two')]);
      const observed = {
        absentExit: absent.exitCode,
        broken: { ending: broken.ending, stdout: broken.stdout },
        calls: sandbox.calls().map(({ arguments: given, method, parameters, tool }) => ({
          arguments: [...given],
          method,
          parameters,
          tool,
        })),
        codex: { answers: codex.stdout.trim().split('\n'), ending: codex.ending, exitCode: codex.exitCode },
        git: { exitCode: git.exitCode, stderr: git.stderr },
        said,
        waited: { isAlone, served },
      };
      const expected = {
        absentExit: 127,
        broken: { ending: 'signalled', stdout: 'all of it\n' },
        calls: [
          { arguments: ['status'], method: null, parameters: null, tool: 'git' },
          { arguments: ['app-server'], method: null, parameters: null, tool: 'codex' },
          { arguments: ['app-server'], method: 'initialize', parameters: { version: 1 }, tool: 'codex' },
          { arguments: ['app-server'], method: 'account/unknown', parameters: null, tool: 'codex' },
          ...[
            [null, null] as const,
            ['started', { directory: INNER.work }] as const,
            // Its own size and digest, not those of what is told of it.
            [
              'read',
              { bytes: ALMOST_TOO_LONG.length, sha256: sha256(ALMOST_TOO_LONG), text: ALMOST_TOO_LONG },
            ] as const,
          ].map(([method, parameters]) => ({ arguments: ['exec'], method, parameters, tool: 'reviewer' })),
          ...[null, 'started', null, 'started'].map((method) => ({
            arguments: ['read', '--in', INNER.work],
            method,
            parameters: method === null ? null : { directory: INNER.work },
            tool: 'reader',
          })),
          ...[null, 'started'].map((method) => ({
            arguments: ['break'],
            method,
            parameters: method === null ? null : { directory: INNER.work },
            tool: 'reader',
          })),
          ...['one', 'two'].flatMap((table) =>
            [null, 'started'].map((method) => ({
              arguments: ['table', table],
              method,
              parameters: method === null ? null : { directory: INNER.work },
              tool: 'waiter',
            })),
          ),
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
        said: ['nothing\n', 'something\n'],
        // The first one has nothing to say before there is a second one, and that one not before the first has spoken.
        waited: { isAlone: true, served: ['one\n', 'two\n'] },
      };
      return canonicalJson(observed) === canonicalJson(expected)
        ? passed('tools.recorded', { calls: observed.calls.length })
        : failed('tools.unexpected-behaviour', { observed: observed as unknown as JsonValue });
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
