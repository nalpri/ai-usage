import path from 'node:path';
import { Schema } from 'effect';
import { decodePart, parseJsonText } from '../decode';
import { VerificationRefusal } from '../refusal';
import type { HttpRequest } from '../replay/action';
import type { Adapter, ServerPlan } from '../replay/adapter';
import { NEVER_FINISHED } from '../sandbox/client-exit';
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
const SETTLE_MS = 100;
const DETAIL_LENGTH = 1000;
/** More waits than any run has. */
const WAITS = 1000;

export interface EngineRunOptions {
  readonly adapter: Adapter;
  readonly clock: Clock;
  /** For the engine and whatever watches it, when that is longer than any wait could add up to. */
  readonly lifetimeMs?: number;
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
  /** Sends requests to a server once it is idle and waits until it is idle again. Every one must be granted. */
  readonly send: (requests: readonly HttpRequest[], server?: Server) => Promise<void>;
}

export interface EngineRun {
  readonly readings: readonly Reading[];
  /** When it was told to stop. It served until then. */
  readonly stoppedAtMs: number;
  readonly timeline: Timeline | null;
}

/** Beside the protocol of the engine, where a refusal says so in its body. */
const Body = Schema.Struct({ ok: Schema.optionalKey(Schema.Boolean) });
const Responses = Schema.Array(
  Schema.Union([Schema.Struct({ body: Schema.String, status: Schema.Int }), Schema.Struct({ failure: Schema.String })]),
);

/** Work that was refused costs nothing, and must not be measured as if it had been done. */
const assertGranted = (response: (typeof Responses.Type)[number]): void => {
  const refused = 'failure' in response ? response.failure : `status ${response.status}`;
  const isGranted =
    'status' in response &&
    response.status >= 200 &&
    response.status < 300 &&
    decodePart(
      Body,
      parseJsonText(response.body, 'measure.request-refused', 'An answer'),
      'measure.request-refused',
      'An answer',
    ).ok !== false;
  if (!isGranted) {
    throw new VerificationRefusal('measure.request-refused', `A request was not granted: ${refused}.`);
  }
};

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
  { clock, lifetimeMs, patienceMs }: Pick<EngineRunOptions, 'clock' | 'lifetimeMs' | 'patienceMs'>,
): RunningStep =>
  sandbox.start({
    clock,
    command,
    ...(cwd === undefined ? {} : { cwd }),
    env: { ...env, TZ: 'UTC' },
    outputLimitBytes: LOG_LIMIT_BYTES,
    timeoutMs: lifetimeMs ?? WAITS * patienceMs,
  });

/** Asks a server once it listens and is idle, and waits until it is idle again. */
export const sendTo = async (
  sandbox: Sandbox,
  { idle, port, rendezvous }: ServerPlan,
  requests: readonly HttpRequest[],
  patienceMs: number,
): Promise<void> => {
  const plan = { idle, idleEveryMs: IDLE_EVERY_MS, port, readyTimeoutMs: patienceMs, rendezvous, requests };
  const result = await sandbox.run({
    command: [...BUN, `${INNER.verifier}/http-client.ts`],
    outputLimitBytes: LOG_LIMIT_BYTES,
    stdin: JSON.stringify(plan),
    timeoutMs: 5 * patienceMs,
  });
  if (result.ending === 'exited' && result.exitCode === NEVER_FINISHED) {
    throw new VerificationRefusal('measure.never-finished', result.stderr.trim());
  }
  const { stdout } = await orFail('The HTTP client', Promise.resolve(result));
  const answers = parseJsonText(stdout, 'measure.invalid-answer', 'The answers');
  decodePart(Responses, answers, 'measure.invalid-answer', 'The answers').forEach(assertGranted);
};

/** Refuses a run in which it stopped by itself, or wrote a report while nobody measured it. */
const assertServed = (
  timeline: Timeline | null,
  phases: readonly { readonly seen: Metered }[],
  stoppedAtMs: number,
): void => {
  if (timeline === null || timeline.closedAtMs === null) {
    return;
  }
  if (timeline.closedAtMs < stoppedAtMs) {
    throw new VerificationRefusal('measure.stopped-early', 'The engine closed its events before it was told to stop.');
  }
  const isMeasured = ({ atMs }: { readonly atMs: number }): boolean =>
    phases.some(({ seen }) => atMs >= seen.startedAtMs && atMs <= seen.endedAtMs);
  if (phases.length > 0 && !timeline.publications.every(isMeasured)) {
    throw new VerificationRefusal('measure.unmeasured-publication', 'A report was written between two phases.');
  }
};

/** Starts the engine of an implementation, measures it phase by phase and stops it. */
export const measureEngine = async (
  sandbox: Sandbox,
  options: EngineRunOptions,
  during: (engine: MeasuredEngine) => Promise<void>,
): Promise<EngineRun> => {
  const { adapter, lifetimeMs, patienceMs } = options;
  const timeoutMs = lifetimeMs ?? WAITS * patienceMs;
  const { engine: plan } = adapter.servers;
  const { events, port, rendezvous } = plan;
  const database = path.posix.join(adapter.places.home, '.config', 'ai-usage', 'usage-store.sqlite');
  const wal = path.join(sandbox.world.work, `${path.posix.relative(INNER.work, database)}-wal`);
  const engine = startServer(sandbox, plan, options);
  const { startedAtMs } = engine;
  const pid = await engine.pid();
  const watcher = sandbox.start({
    command: [...BUN, `${INNER.verifier}/watch-engine.ts`],
    outputLimitBytes: EVENTS_LIMIT_BYTES,
    stdin: JSON.stringify({ ...events, port, rendezvous }),
    timeoutMs,
  });
  const meter = startMeter(pid, { adopter: sandbox.adopter, startedAtMs, wal });
  const phases: { readonly name: string; readonly seen: Metered }[] = [];
  const answers: Answer[] = [];
  const questions: Pick<Answer, 'atMs' | 'server'>[] = [];
  let stoppedAtMs = startedAtMs;
  let ended: StepResult | undefined;
  const finished = engine.finished.then((result) => {
    ended = result;
    return result;
  });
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
          timeoutMs,
        });
        questions.push({ atMs: uptimeMs(), server });
        await work();
        await probe.signal('SIGTERM');
        const { stdout } = await orFail(`The probe of the ${server}`, probe.finished);
        answers.push(...readAnswers(server, stdout));
      },
      send,
    });
  } catch (error) {
    // Whoever waited for an engine that is gone only knows that it never answered.
    throw ended === undefined ? error : failedAs('The engine', ended);
  } finally {
    meter.stop();
    stoppedAtMs = uptimeMs();
    await engine.signal('SIGTERM').catch(() => undefined);
  }
  const [, watched] = await Promise.all([orFail('The engine', finished), watcher.finished]);
  // Without its events nothing is known of what it did, and the readings say that.
  const timeline = watched.ending === 'exited' && watched.exitCode === 0 ? readTimeline(watched.stdout) : null;
  assertServed(timeline, phases, stoppedAtMs);
  const eventsOf = (seen: Metered): Counters | 'failed' =>
    timeline === null ? 'failed' : countersOf(timeline, seen.startedAtMs, seen.endedAtMs);
  return {
    readings: phases.map(({ name, seen }) => {
      const isWithin = ({ atMs }: { readonly atMs: number }): boolean =>
        atMs >= seen.startedAtMs && atMs <= seen.endedAtMs;
      const asked = answers.filter(isWithin);
      const servers = questions.filter(isWithin).map(({ server }) => server);
      const isAnswered = servers.every((server) => asked.some((answer) => answer.server === server));
      return readingOf(name, seen.endedAtMs - seen.startedAtMs, {
        events: eventsOf(seen),
        kernel: seen.kernel,
        ...(servers.length === 0 ? {} : { probes: isAnswered ? summarizeAnswers(asked) : 'failed' }),
        samples: seen.samples,
      });
    }),
    stoppedAtMs,
    timeline,
  };
};

/** Measures one program from its start to its end, or until it has done what is waited for. */
export const measureProgram = async (
  { adopter }: Pick<Sandbox, 'adopter'>,
  phase: string,
  program: RunningStep,
  until?: () => Promise<void>,
): Promise<Reading> => {
  const meter = startMeter(await program.pid(), {
    adopter,
    mayEnd: until === undefined,
    startedAtMs: program.startedAtMs,
  });
  try {
    await (until === undefined ? orFail('The program', program.finished) : until());
    const { endedAtMs, kernel, samples } = meter.end();
    return readingOf(phase, endedAtMs - program.startedAtMs, { kernel, samples });
  } finally {
    meter.stop();
  }
};
