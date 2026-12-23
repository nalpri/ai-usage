import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, VerificationRefusal } from '../refusal';
import { type CallLog, openCallLog, type ReceivedCall, type ToolCall } from './call-log';
import { uptimeMs } from './clock';
import { type Clock, DEFAULT_LAYOUT, INNER, type Layout, sandboxEnvironment } from './environment';
import { decodeFiles, decodeFixture, emptyFixture, type Fixture, installFixture } from './fixture';
import { type HostTools, resolveHostTools } from './host-tools';
import { type Namespace, openNamespace, type ProductTree } from './namespace';
import { childrenOf, killIfRunning, processTree, residentBytes } from './processes';
import { createWorld, removeWorld, type World } from './world';

const MEBIBYTE = 1024 * 1024;
const DEFAULT_OUTPUT_LIMIT_BYTES = 4 * MEBIBYTE;
const DEFAULT_MEMORY_LIMIT_BYTES = 2048 * MEBIBYTE;
const DEFAULT_LIFETIME_MS = 600_000;
const WATCH_INTERVAL_MS = 100;
const START_TIMEOUT_MS = 5000;
const STOP_TIMEOUT_MS = 5000;
const WRITE_TIMEOUT_MS = 15_000;
const POLL_MS = 5;

export interface SandboxOptions {
  /** Decoded before anything exists on disk. Without one, the sandbox starts empty. */
  readonly fixture?: unknown;
  readonly hostTools?: HostTools;
  readonly layout?: Layout;
  /** For everything inside together, whichever step started it. Crossing one ends the whole sandbox. */
  readonly limits?: { readonly lifetimeMs?: number; readonly memoryBytes?: number };
  /** Host directory created for this sandbox alone and removed with it. */
  readonly root: string;
  /** The product under test, mounted read-only, and the Bun that runs it. */
  readonly tree: ProductTree;
}

export interface StepRequest {
  readonly clock?: Clock;
  /** Resolved inside the sandbox. */
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly outputLimitBytes?: number;
  readonly stdin?: string;
  readonly timeoutMs: number;
}

export type StepEnding = 'exited' | 'lifetime' | 'memory-limit' | 'output-limit' | 'signalled' | 'timeout';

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
  /** By the clock that every process of the host shares, just before it was started. */
  readonly startedAtMs: number;
}

export interface Sandbox {
  /** The host PID of its first process, which becomes the parent of whatever outlives the one that started it. */
  readonly adopter: number;
  /** When each of these calls came. */
  readonly arrivals: () => ReceivedCall[];
  /** Every call the fake tools received so far. */
  readonly calls: () => ToolCall[];
  /** Ends every process, checks none survived, and removes the files. A survivor is an error. */
  readonly close: () => Promise<void>;
  /** Ends whatever finished steps left running. Answers how many processes there were. */
  readonly endLeftovers: () => Promise<number>;
  readonly layout: Layout;
  /** Host PIDs of every running process inside, the idle first one excluded. */
  readonly members: () => number[];
  readonly run: (request: StepRequest) => Promise<StepResult>;
  readonly start: (request: StepRequest) => RunningStep;
  readonly world: World;
  /** Adds or replaces files below the working directory while the product may be running. */
  readonly write: (files: Fixture['files']) => Promise<void>;
}

interface LiveStep {
  /** Nothing the step started holds its output any more. */
  drained: boolean;
  /** Why the harness ended this step. Absent while the product decides. */
  ending?: StepEnding;
  finished?: Promise<StepResult>;
  readonly helper: Bun.Subprocess;
}

const readLimited = async (
  stream: ReadableStream<Uint8Array>,
  limit: number,
  onOverflow: () => void,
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
      onOverflow();
    }
  }
  return Buffer.concat(chunks).toString('utf8');
};

const productPid = async (helper: Bun.Subprocess, name: string): Promise<number> => {
  const deadline = performance.now() + START_TIMEOUT_MS;
  while (performance.now() < deadline) {
    const [pid] = childrenOf(helper.pid);
    if (pid !== undefined) {
      return pid;
    }
    await Bun.sleep(POLL_MS);
  }
  throw new VerificationRefusal('sandbox.process-not-started', `${name} is not running.`);
};

const openParts = async ({ fixture, hostTools, layout = DEFAULT_LAYOUT, root, tree }: SandboxOptions) => {
  const initial = fixture === undefined ? emptyFixture('empty') : decodeFixture(fixture);
  const tools = hostTools ?? (await resolveHostTools());
  const world = await createWorld(root);
  let callLog: CallLog | undefined;
  try {
    await mkdir(path.join(world.work, path.relative(INNER.work, layout.home)), { mode: 0o700, recursive: true });
    await installFixture(world, initial);
    callLog = await openCallLog(world);
    return { callLog, namespace: await openNamespace(tools, world, tree, layout), world };
  } catch (error) {
    await callLog?.close();
    await removeWorld(world);
    throw error;
  }
};

/**
 * End what a step started. Its descendants can multiply while they are being ended, and one whose parent died
 * belongs to nobody: every process no other live step accounts for goes, until none is left. One scan proves little,
 * since a process can fork and end behind it: two in a row must be empty, with nobody holding the output of the step.
 * False when some process kept escaping.
 */
const endStep = async (step: LiveStep, live: ReadonlySet<LiveStep>, namespace: Namespace): Promise<boolean> => {
  const deadline = performance.now() + STOP_TIMEOUT_MS;
  // First, so that it can start nothing more inside.
  step.helper.kill('SIGKILL');
  await step.helper.exited;
  let emptyScans = 0;
  while (performance.now() < deadline) {
    // In this order: what another step starts between the two readings is in the second one only, and spared.
    const members = namespace.members();
    const others = [...live].filter((other) => other !== step);
    const spared = new Set(processTree(others.map(({ helper }) => helper.pid)));
    const targets = members.filter((pid) => !spared.has(pid));
    emptyScans = targets.length === 0 && step.drained ? emptyScans + 1 : 0;
    if (emptyScans === 2) {
      return true;
    }
    targets.forEach(killIfRunning);
    await Bun.sleep(POLL_MS);
  }
  return false;
};

/** A process that is ending when its step finishes is given the time to. */
const LEFTOVER_GRACE_MS = 1000;

const endLeftovers = async (live: ReadonlySet<LiveStep>, namespace: Namespace): Promise<number> => {
  if (live.size > 0) {
    throw new Error('A step is still running: what it started is not left over.');
  }
  const startedAt = performance.now();
  while (namespace.members().length > 0 && performance.now() - startedAt < LEFTOVER_GRACE_MS) {
    await Bun.sleep(POLL_MS);
  }
  const found = namespace.members().length;
  while (namespace.members().length > 0) {
    if (performance.now() - startedAt > LEFTOVER_GRACE_MS + STOP_TIMEOUT_MS) {
      throw new VerificationRefusal('sandbox.survivors', 'A process left by a finished step cannot be ended.');
    }
    namespace.members().forEach(killIfRunning);
    await Bun.sleep(POLL_MS);
  }
  return found;
};

/**
 * Open one sandbox: fresh files, its own process table, host name and loopback, no other network, and no path to
 * the host beyond the reference and the few read-only files Bun needs. Refuses when the host cannot provide that.
 */
export const openSandbox = async (options: SandboxOptions): Promise<Sandbox> => {
  const { callLog, namespace, world } = await openParts(options);
  const { lifetimeMs = DEFAULT_LIFETIME_MS, memoryBytes = DEFAULT_MEMORY_LIMIT_BYTES } = options.limits ?? {};
  const openedAt = performance.now();
  const live = new Set<LiveStep>();
  let isClosed = false;
  let limitReached: StepEnding | undefined;
  let isReported = true;

  const endAll = (ending: StepEnding): void => {
    limitReached = ending;
    isReported = live.size > 0;
    for (const step of live) {
      step.ending ??= ending;
    }
    namespace.kill();
  };
  // For the life of the sandbox: a process may outlive the step that started it.
  const watcher = setInterval(() => {
    if (limitReached !== undefined) {
      return;
    }
    if (performance.now() - openedAt > lifetimeMs) {
      endAll('lifetime');
    } else if (residentBytes(namespace.members()) > memoryBytes) {
      endAll('memory-limit');
    }
  }, WATCH_INTERVAL_MS);
  watcher.unref();

  const start = (request: StepRequest): RunningStep => {
    if (isClosed) {
      throw new VerificationRefusal('sandbox.closed', 'This sandbox is closed: nothing starts in it any more.');
    }
    const env = sandboxEnvironment(request.env ?? {}, request.clock, options.layout?.home);
    if (limitReached !== undefined) {
      isReported = true;
      throw new VerificationRefusal(`sandbox.${limitReached}`, 'This sandbox already ended at one of its limits.');
    }
    const startedAt = performance.now();
    const startedAtMs = uptimeMs();
    const helper = Bun.spawn(namespace.enter(request.command, request.cwd ?? INNER.work), {
      cwd: world.root,
      // As for the first process: out of reach of the runner's process group.
      detached: true,
      env,
      stderr: 'pipe',
      stdin: request.stdin === undefined ? 'ignore' : new Blob([request.stdin]),
      stdout: 'pipe',
    });
    const step: LiveStep = { drained: false, helper };
    live.add(step);
    let stopping: Promise<void> | undefined;
    const end = async (ending: StepEnding): Promise<void> => {
      if (!(await endStep(step, live, namespace))) {
        // Nothing can run beside a process that cannot be ended.
        endAll(ending);
      }
    };
    const stop = (ending: StepEnding): void => {
      step.ending ??= ending;
      stopping ??= end(ending);
    };
    const timer = setTimeout(() => stop('timeout'), request.timeoutMs);
    const limit = request.outputLimitBytes ?? DEFAULT_OUTPUT_LIMIT_BYTES;
    const finish = async (): Promise<StepResult> => {
      try {
        const [stdout, stderr] = await Promise.all([
          readLimited(helper.stdout, limit, () => stop('output-limit')),
          readLimited(helper.stderr, limit, () => stop('output-limit')),
          helper.exited,
        ]);
        const durationMs = Math.round(performance.now() - startedAt);
        step.drained = true;
        await stopping;
        const isSignalled = helper.signalCode !== null;
        return {
          durationMs,
          ending: step.ending ?? (isSignalled ? 'signalled' : 'exited'),
          exitCode: isSignalled || step.ending !== undefined ? null : helper.exitCode,
          stderr,
          stdout,
        };
      } finally {
        clearTimeout(timer);
        live.delete(step);
      }
    };
    const finished = finish();
    step.finished = finished;
    const pid = (): Promise<number> => productPid(helper, request.command[0] ?? 'The step');
    const signal = async (name: NodeJS.Signals): Promise<void> => {
      if (name === 'SIGCONT') {
        // The helper stops along with the process it waits for, and does not see that one go on.
        helper.kill(name);
      }
      process.kill(await pid(), name);
    };
    return { finished, pid, signal, startedAtMs };
  };

  const write = async (files: Fixture['files']): Promise<void> => {
    const { ending, exitCode, stderr, stdout } = await start({
      command: [INNER.bun, `${INNER.verifier}/write-files.ts`],
      stdin: JSON.stringify(decodeFiles(files)),
      timeoutMs: WRITE_TIMEOUT_MS,
    }).finished;
    if (ending !== 'exited' || exitCode !== 0) {
      throw new VerificationRefusal('fixture.write-failed', 'The sandbox could not write its files.', {
        detail: stderr,
      });
    }
    const { refused } = JSON.parse(stdout) as { readonly refused: readonly string[] };
    if (refused.length > 0) {
      throw new VerificationRefusal('fixture.path-escape', `${refused.length} fixture paths go through a link.`);
    }
  };

  const close = async (): Promise<void> => {
    isClosed = true;
    clearInterval(watcher);
    await namespace.destroy();
    await Promise.all([...live].map(({ finished }) => finished));
    await callLog.close();
    await removeWorld(world);
    if (limitReached !== undefined && !isReported) {
      throw new VerificationRefusal(`sandbox.${limitReached}`, 'A process that outlived its step crossed a limit.');
    }
  };

  return {
    adopter: namespace.pid,
    arrivals: callLog.arrivals,
    calls: callLog.calls,
    close,
    endLeftovers: () => endLeftovers(live, namespace),
    layout: options.layout ?? DEFAULT_LAYOUT,
    members: namespace.members,
    run: async (request) => start(request).finished,
    start,
    world,
    write,
  };
};

const closeAll = async (sandboxes: readonly Sandbox[]): Promise<unknown[]> => {
  const closings = await Promise.allSettled(sandboxes.map((sandbox) => sandbox.close()));
  return closings.flatMap((closing) => (closing.status === 'rejected' ? [closing.reason] : []));
};

/** Open together, use and always close, also when only some could be opened. A cleanup failure fails the run. */
export const withSandboxes = async <Value>(
  options: readonly SandboxOptions[],
  use: (sandboxes: readonly Sandbox[]) => Promise<Value>,
): Promise<Value> => {
  const openings = await Promise.allSettled(options.map(openSandbox));
  const sandboxes = openings.flatMap((opening) => (opening.status === 'fulfilled' ? [opening.value] : []));
  const refused = openings.find((opening) => opening.status === 'rejected');
  const attempt = async (): Promise<Value> => {
    if (refused !== undefined) {
      throw refused.reason;
    }
    return await use(sandboxes);
  };
  const outcome = await attempt().then(
    (value) => ({ isDone: true, value }) as const,
    (error: unknown) => ({ error, isDone: false }) as const,
  );
  const cleanupErrors = await closeAll(sandboxes);
  if (outcome.isDone) {
    if (cleanupErrors.length > 0) {
      throw cleanupErrors[0];
    }
    return outcome.value;
  }
  throw cleanupErrors.length === 0
    ? outcome.error
    : new AggregateError(
        [outcome.error, ...cleanupErrors],
        `The step and its cleanup failed: ${errorMessage(outcome.error)}`,
      );
};

export const withSandbox = <Value>(
  options: SandboxOptions,
  use: (sandbox: Sandbox) => Promise<Value>,
): Promise<Value> => withSandboxes([options], ([sandbox]) => use(sandbox as Sandbox));
