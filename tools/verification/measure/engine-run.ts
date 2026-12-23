import path from 'node:path';
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import type { HttpRequest } from '../replay/action';
import type { Adapter, ServerPlan } from '../replay/adapter';
import { uptimeMs } from '../sandbox/clock';
import { type Clock, INNER } from '../sandbox/environment';
import type { RunningStep, Sandbox, StepRequest, StepResult } from '../sandbox/sandbox';
import { type Answer, readAnswers, summarizeAnswers } from './answers';
import { type Metered, startMeter } from './meter';
import { type Counters, type Reading, readingOf } from './reading';
import { countersOf, readTimeline, type Timeline } from './timeline';

const BUN = [INNER.bun, '--no-env-file'];
const EVENTS_LIMIT_BYTES = 256 * 1024 * 1024;
const LOG_LIMIT_BYTES = 256 * 1024 * 1024;
/** How often an engine at work is asked whether it is done. Asking costs it something too. */
const IDLE_EVERY_MS = 50;
/** What the engine said last is on its way when it is found idle, and the shared clock has steps of 10 ms. */
const SETTLE_MS = 30;
const DETAIL_LENGTH = 1000;

export interface EngineRunOptions {
  readonly adapter: Adapter;
  readonly clock: Clock;
  /** For each wait: until it listens, until it has done what it was asked, and until it is stopped. */
  readonly patienceMs: number;
}

export type Server = 'engine' | 'web';

export interface MeasuredEngine {
  /** Keeps it from running for so long, as a machine does that sleeps. Answers from when to when. */
  readonly pause: (ms: number) => Promise<{ readonly fromMs: number; readonly toMs: number }>;
  /**
   * Measures from now until `work` is over and the engine has nothing left to do. The first phase of a run starts with
   * the process.
   */
  readonly phase: (name: string, work?: () => Promise<unknown>) => Promise<void>;
  /** Asks a server the same thing all the time while `work` is under way. */
  readonly probing: (server: Server, request: HttpRequest, work: () => Promise<unknown>) => Promise<void>;
  /** Sends requests to a server once it is idle and waits until it is idle again. */
  readonly send: (requests: readonly HttpRequest[], server?: Server) => Promise<readonly JsonValue[]>;
}

export interface EngineRun {
  readonly readings: readonly Reading[];
  readonly timeline: Timeline | null;
}

const failedAs = (what: string, { ending, exitCode, stderr }: StepResult): VerificationRefusal =>
  new VerificationRefusal('measure.run-failed', `${what} ended with ${ending} ${exitCode}.`, {
    detail: stderr.slice(-DETAIL_LENGTH),
  });

const orFail = async (what: string, step: Promise<StepResult>): Promise<StepResult> => {
  const result = await step;
  if (result.ending !== 'exited' || result.exitCode !== 0) {
    throw failedAs(what, result);
  }
  return result;
};

/** Runs a program that is no part of what is measured. */
export const runProgram = (sandbox: Sandbox, request: StepRequest): Promise<StepResult> =>
  orFail('A program', sandbox.run(request));

/** Starts one server of an implementation the way a scenario does. */
export const startServer = (
  sandbox: Sandbox,
  { command, cwd, env }: ServerPlan,
  { clock, patienceMs }: Pick<EngineRunOptions, 'clock' | 'patienceMs'>,
): RunningStep =>
  sandbox.start({
    clock,
    command,
    ...(cwd === undefined ? {} : { cwd }),
    env: { ...env, TZ: 'UTC' },
    outputLimitBytes: LOG_LIMIT_BYTES,
    timeoutMs: 1000 * patienceMs,
  });

/** Asks a server once it listens and is idle, and waits until it is idle again. */
export const sendTo = async (
  sandbox: Sandbox,
  { idle, port, rendezvous }: ServerPlan,
  requests: readonly HttpRequest[],
  patienceMs: number,
): Promise<readonly JsonValue[]> => {
  const plan = { idle, idleEveryMs: IDLE_EVERY_MS, port, readyTimeoutMs: patienceMs, rendezvous, requests };
  const { stdout } = await orFail(
    'The HTTP client',
    sandbox.run({
      command: [...BUN, `${INNER.verifier}/http-client.ts`],
      outputLimitBytes: LOG_LIMIT_BYTES,
      stdin: JSON.stringify(plan),
      timeoutMs: 5 * patienceMs,
    }),
  );
  return JSON.parse(stdout) as readonly JsonValue[];
};

/** Starts the engine of an implementation, measures it phase by phase and stops it. */
export const measureEngine = async (
  sandbox: Sandbox,
  options: EngineRunOptions,
  during: (engine: MeasuredEngine) => Promise<void>,
): Promise<EngineRun> => {
  const { adapter, patienceMs } = options;
  const { engine: plan } = adapter.servers;
  const { events, port, rendezvous } = plan;
  const database = path.posix.join(adapter.places.home, '.config', 'ai-usage', 'usage-store.sqlite');
  const wal = path.join(sandbox.world.work, `${path.posix.relative(INNER.work, database)}-wal`);
  const startedAtMs = uptimeMs();
  const engine = startServer(sandbox, plan, options);
  const pid = await engine.pid();
  const watcher = sandbox.start({
    command: [...BUN, `${INNER.verifier}/watch-engine.ts`],
    outputLimitBytes: EVENTS_LIMIT_BYTES,
    stdin: JSON.stringify({ ...events, port, rendezvous }),
    timeoutMs: 1000 * patienceMs,
  });
  const meter = startMeter(pid, { startedAtMs, wal });
  const phases: { readonly name: string; readonly seen: Metered }[] = [];
  const answers: Answer[] = [];
  const send: MeasuredEngine['send'] = (requests, server = 'engine') =>
    sendTo(sandbox, adapter.servers[server], requests, patienceMs);
  try {
    await during({
      phase: async (name, work = () => Promise.resolve()) => {
        if (phases.length > 0) {
          meter.begin();
        }
        await work();
        await send([]);
        await Bun.sleep(SETTLE_MS);
        phases.push({ name, seen: meter.end() });
      },
      pause: async (ms) => {
        const fromMs = uptimeMs();
        await engine.signal('SIGSTOP');
        await Bun.sleep(ms);
        await engine.signal('SIGCONT');
        return { fromMs, toMs: uptimeMs() };
      },
      probing: async (server, request, work) => {
        const { port: probed, rendezvous: token } = adapter.servers[server];
        const probe = sandbox.start({
          command: [...BUN, `${INNER.verifier}/probe-latency.ts`],
          outputLimitBytes: EVENTS_LIMIT_BYTES,
          stdin: JSON.stringify({ headers: {}, ...request, everyMs: 5, port: probed, rendezvous: token }),
          timeoutMs: 1000 * patienceMs,
        });
        await work();
        await probe.signal('SIGTERM');
        const { stdout } = await orFail(`The probe of the ${server}`, probe.finished);
        answers.push(...readAnswers(server, stdout));
      },
      send,
    });
  } finally {
    meter.stop();
    await engine.signal('SIGTERM').catch(() => undefined);
  }
  const [, watched] = await Promise.all([orFail('The engine', engine.finished), watcher.finished]);
  // Without its events nothing is known of what it did, and the readings say that.
  const timeline = watched.ending === 'exited' && watched.exitCode === 0 ? readTimeline(watched.stdout) : null;
  const eventsOf = (seen: Metered): Counters | 'failed' =>
    timeline === null ? 'failed' : countersOf(timeline, seen.startedAtMs, seen.endedAtMs);
  return {
    readings: phases.map(({ name, seen }) => {
      const asked = answers.filter(({ atMs }) => atMs >= seen.startedAtMs && atMs <= seen.endedAtMs);
      return readingOf(name, seen.endedAtMs - seen.startedAtMs, {
        events: eventsOf(seen),
        kernel: seen.kernel,
        ...(asked.length === 0 ? {} : { probes: summarizeAnswers(asked) }),
        samples: seen.samples,
      });
    }),
    timeline,
  };
};

/** Measures one program from its start to its end. */
export const measureProgram = async (
  phase: string,
  startedAtMs: number,
  program: RunningStep,
): Promise<{ readonly reading: Reading; readonly stdout: string }> => {
  const meter = startMeter(await program.pid(), { mayEnd: true, startedAtMs });
  try {
    const { stdout } = await orFail('The program', program.finished);
    const { endedAtMs, kernel, samples } = meter.end();
    return { reading: readingOf(phase, endedAtMs - startedAtMs, { kernel, samples }), stdout };
  } finally {
    meter.stop();
  }
};
