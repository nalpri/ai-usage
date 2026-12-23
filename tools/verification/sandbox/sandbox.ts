import { mkdir, readlink, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ReferenceTree } from '../reference/materialize';
import { errorCode, errorMessage, VerificationRefusal } from '../refusal';
import { type Clock, INNER, sandboxEnvironment } from './environment';
import { decodeFixture, emptyFixture, installFixture } from './fixture';
import { type HostTools, resolveHostTools } from './host-tools';
import { childrenOf, isAlive, namespaceMembers, processTree, residentBytes } from './processes';
import { createWorld, removeWorld, type World } from './world';

const SYSTEM_DIRECTORIES = ['/nix/store', '/usr', '/lib', '/lib64', '/bin'] as const;
const SETUP_SCRIPT = path.join(import.meta.dir, 'setup.sh');
const READY_TIMEOUT_MS = 10_000;
const EXIT_TIMEOUT_MS = 5000;
const POLL_MS = 20;
const MEBIBYTE = 1024 * 1024;
const DEFAULT_OUTPUT_LIMIT_BYTES = 4 * MEBIBYTE;
const DEFAULT_MEMORY_LIMIT_BYTES = 2048 * MEBIBYTE;
const WATCH_INTERVAL_MS = 100;

export interface SandboxOptions {
  /** Decoded before anything exists on disk. Without one, the sandbox starts empty. */
  readonly fixture?: unknown;
  readonly hostTools?: HostTools;
  /** Host directory created for this sandbox alone and removed with it. */
  readonly root: string;
  /** The product under test, mounted read-only, and the Bun that runs it. */
  readonly tree: Pick<ReferenceTree, 'bun' | 'directory'>;
}

export interface StepRequest {
  readonly clock?: Clock;
  /** Resolved inside the sandbox. */
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Resident memory of the step with its descendants. */
  readonly memoryLimitBytes?: number;
  readonly outputLimitBytes?: number;
  readonly stdin?: string;
  readonly timeoutMs: number;
}

export type StepEnding = 'exited' | 'memory-limit' | 'output-limit' | 'signalled' | 'timeout';

export interface StepResult {
  readonly durationMs: number;
  readonly ending: StepEnding;
  /** `null` when a signal ended the process. */
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly stdout: string;
}

export interface RunningStep {
  readonly finished: Promise<StepResult>;
  /** The product process itself, by the host's numbers, not the helper that entered the namespaces. */
  readonly pid: () => Promise<number>;
  readonly signal: (signal: NodeJS.Signals) => Promise<void>;
}

export interface Sandbox {
  /** Stops every process, checks none survived, and removes the files. A survivor is an error. */
  readonly close: () => Promise<void>;
  /** Host PIDs of every process inside, the idle first process excluded. */
  readonly members: () => Promise<number[]>;
  readonly run: (request: StepRequest) => Promise<StepResult>;
  readonly start: (request: StepRequest) => RunningStep;
  readonly world: World;
}

const isBelow = (candidate: string, directory: string): boolean =>
  candidate === directory || candidate.startsWith(`${directory}${path.sep}`);

/** A mount may expose the reference, the verifier or the sandbox's own files; never the operator's home. */
const assertMountable = (source: string, allowed: readonly string[]): void => {
  if (isBelow(homedir(), source) || (isBelow(source, homedir()) && !allowed.some((root) => isBelow(source, root)))) {
    throw new VerificationRefusal('sandbox.mount-forbidden', `A sandbox may not see ${path.basename(source)}.`);
  }
};

const mountSpec = async (world: World, tree: SandboxOptions['tree']): Promise<string> => {
  const mounts: [access: 'ro' | 'rw', source: string, target: string][] = [];
  for (const directory of SYSTEM_DIRECTORIES) {
    if (await isDirectory(directory)) {
      mounts.push(['ro', directory, directory]);
    }
  }
  mounts.push(
    ['ro', tree.bun, INNER.bun],
    ['ro', tree.directory, INNER.product],
    ['ro', import.meta.dir, INNER.verifier],
    ['ro', world.tools, INNER.tools],
    ['rw', world.effects, INNER.effects],
    ['rw', world.work, INNER.work],
    ['rw', path.join(world.work, 'tmp'), '/tmp'],
  );
  for (const [, source] of mounts) {
    assertMountable(source, [tree.bun, tree.directory, import.meta.dir, world.root]);
  }
  return `${mounts.map((mount) => mount.join('\t')).join('\n')}\n`;
};

const isDirectory = async (directory: string): Promise<boolean> => {
  try {
    return (await Bun.file(directory).stat()).isDirectory();
  } catch {
    return false;
  }
};

const toolPath = (tools: HostTools): string =>
  [...new Set(Object.values(tools).map((tool) => path.dirname(tool)))].join(':');

const readLimited = async (
  stream: ReadableStream<Uint8Array>,
  limit: number,
  onOverflow: () => Promise<void>,
): Promise<string> => {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const room = limit - bytes;
    bytes += chunk.byteLength;
    if (room > 0) {
      chunks.push(chunk.subarray(0, room));
    }
    if (bytes > limit) {
      await onOverflow();
    }
  }
  return Buffer.concat(chunks).toString('utf8');
};

const killIfAlive = (pid: number): void => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (errorCode(error) !== 'ESRCH') {
      throw error;
    }
  }
};

const waitFor = async <Value>(
  probe: () => Promise<Value | undefined>,
  timeoutMs: number,
  code: string,
  message: string,
): Promise<Value> => {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const value = await probe();
    if (value !== undefined) {
      return value;
    }
    await Bun.sleep(POLL_MS);
  }
  throw new VerificationRefusal(code, message);
};

const openNamespaces = async (tools: HostTools, world: World, spec: string) => {
  const mountPoint = path.join(world.root, 'mount');
  const specPath = path.join(world.root, 'mounts');
  await mkdir(mountPoint, { mode: 0o700 });
  await writeFile(specPath, spec, { mode: 0o600 });
  const holder = Bun.spawn(
    [
      tools.unshare,
      '--user',
      '--map-root-user',
      '--mount',
      '--pid',
      '--net',
      '--uts',
      '--ipc',
      '--fork',
      '--kill-child',
      tools.sh,
      SETUP_SCRIPT,
      mountPoint,
      specPath,
    ],
    { cwd: world.root, env: { PATH: toolPath(tools) }, stderr: 'pipe', stdin: 'ignore', stdout: 'pipe' },
  );
  const reader = holder.stdout.getReader();
  const ready = await Promise.race([
    reader.read().then(({ value }) => value !== undefined && new TextDecoder().decode(value).startsWith('ready')),
    Bun.sleep(READY_TIMEOUT_MS).then(() => false),
  ]);
  if (!ready) {
    holder.kill('SIGKILL');
    const stderr = await new Response(holder.stderr).text();
    throw new VerificationRefusal('sandbox.unavailable', 'This host cannot create the isolated namespaces.', {
      detail: stderr.trim(),
    });
  }
  const init = await waitFor(
    async () => (await childrenOf(holder.pid))[0],
    READY_TIMEOUT_MS,
    'sandbox.unavailable',
    'The sandbox has no first process.',
  );
  return { holder, init, namespaceId: await readlink(`/proc/${init}/ns/pid`) };
};

/**
 * Open one sandbox: fresh files, its own process table, hostname and loopback, no other network, and no path to
 * the host beyond read-only system libraries and the reference. Refuses when the host cannot provide that.
 */
export const openSandbox = async ({ fixture, hostTools, root, tree }: SandboxOptions): Promise<Sandbox> => {
  const initial = fixture === undefined ? emptyFixture('empty') : decodeFixture(fixture);
  const tools = hostTools ?? (await resolveHostTools());
  const world = await createWorld(root);
  let namespaces: Awaited<ReturnType<typeof openNamespaces>>;
  try {
    await installFixture(world, initial);
    namespaces = await openNamespaces(tools, world, await mountSpec(world, tree));
  } catch (error) {
    await removeWorld(world);
    throw error;
  }
  const { holder, init, namespaceId } = namespaces;
  const members = async (): Promise<number[]> => (await namespaceMembers(namespaceId)).filter((pid) => pid !== init);

  const start = (request: StepRequest): RunningStep => {
    const env = sandboxEnvironment(request.env ?? {}, request.clock);
    const startedAt = performance.now();
    let forced: StepEnding | undefined;
    let ended = false;
    let endedAt = startedAt;
    const child = Bun.spawn(
      [
        tools.nsenter,
        '--preserve-credentials',
        '--user',
        '--mount',
        '--pid',
        '--net',
        '--uts',
        '--ipc',
        `--target=${init}`,
        `--wdns=${request.cwd ?? INNER.work}`,
        tools.setpriv,
        '--bounding-set=-all',
        '--inh-caps=-all',
        '--no-new-privs',
        ...request.command,
      ],
      {
        cwd: world.root,
        env,
        stderr: 'pipe',
        stdin: request.stdin === undefined ? 'ignore' : new Blob([request.stdin]),
        stdout: 'pipe',
      },
    );
    const pid = (): Promise<number> =>
      waitFor(
        async () => (await childrenOf(child.pid))[0],
        EXIT_TIMEOUT_MS,
        'sandbox.process-not-started',
        `${path.basename(request.command[0] ?? '')} did not start.`,
      );
    const signal = async (name: NodeJS.Signals): Promise<void> => {
      process.kill(await pid(), name);
    };
    // Detached descendants belong to the namespace's first process once their parent died.
    const processes = async (): Promise<number[]> =>
      (await processTree([child.pid, ...(await childrenOf(init))])).filter((member) => member !== child.pid);
    const stop = async (ending: StepEnding): Promise<void> => {
      if (forced !== undefined) {
        return;
      }
      forced = ending;
      for (const member of await processes()) {
        killIfAlive(member);
      }
      child.kill('SIGKILL');
    };
    const watch = async (): Promise<void> => {
      const memoryLimit = request.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES;
      while (!ended && forced === undefined) {
        if (performance.now() - startedAt > request.timeoutMs) {
          await stop('timeout');
        } else if ((await residentBytes(await processes())) > memoryLimit) {
          await stop('memory-limit');
        }
        await Bun.sleep(WATCH_INTERVAL_MS);
      }
    };
    const limit = request.outputLimitBytes ?? DEFAULT_OUTPUT_LIMIT_BYTES;
    const watching = watch();
    const outputs = Promise.all([
      readLimited(child.stdout, limit, () => stop('output-limit')),
      readLimited(child.stderr, limit, () => stop('output-limit')),
      child.exited,
    ]).finally(() => {
      ended = true;
      endedAt = performance.now();
    });
    const finished = Promise.all([outputs, watching]).then(([[stdout, stderr]]): StepResult => {
      const signalled = child.signalCode !== null;
      return {
        durationMs: Math.round(endedAt - startedAt),
        ending: forced ?? (signalled ? 'signalled' : 'exited'),
        exitCode: signalled || forced !== undefined ? null : child.exitCode,
        stderr,
        stdout,
      };
    });
    return { finished, pid, signal };
  };

  const close = async (): Promise<void> => {
    if (isAlive(init)) {
      // The kernel kills every other process of a PID namespace with its first one.
      process.kill(init, 'SIGKILL');
    }
    await holder.exited;
    const survivors = await waitFor(
      async () => ((await namespaceMembers(namespaceId)).length === 0 ? [] : undefined),
      EXIT_TIMEOUT_MS,
      'sandbox.survivors',
      'A sandboxed process outlived its sandbox.',
    );
    if (survivors.length === 0) {
      await rm(world.root, { force: true, recursive: true });
    }
  };

  return { close, members, run: (request) => start(request).finished, start, world };
};

/** Open, use and always close. A cleanup failure fails the run even when `use` succeeded. */
export const withSandbox = async <Value>(
  options: SandboxOptions,
  use: (sandbox: Sandbox) => Promise<Value>,
): Promise<Value> => {
  const sandbox = await openSandbox(options);
  let outcome: { readonly value: Value } | { readonly error: unknown };
  try {
    outcome = { value: await use(sandbox) };
  } catch (error) {
    outcome = { error };
  }
  try {
    await sandbox.close();
  } catch (cleanupError) {
    throw 'error' in outcome
      ? new AggregateError(
          [outcome.error, cleanupError],
          `The step and its cleanup failed: ${errorMessage(outcome.error)}`,
        )
      : cleanupError;
  }
  if ('error' in outcome) {
    throw outcome.error;
  }
  return outcome.value;
};
