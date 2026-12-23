import path from 'node:path';
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import type { HttpRequest } from '../replay/action';
import type { Adapter } from '../replay/adapter';
import { uptimeMs } from '../sandbox/clock';
import { type Clock, INNER } from '../sandbox/environment';
import type { Sandbox, StepResult } from '../sandbox/sandbox';
import { type ProcessCounters, readCounters } from './counters';
import type { Counter, Reading } from './reading';
import { resetPeak, type Sampler, type Samples, startSampler } from './sampler';
import { readTimeline, type Timeline } from './timeline';

const BUN = [INNER.bun, '--no-env-file'];
/** More than a sample may be late by on a busy host. A longer gap could hide a short-lived process. */
const LONGEST_GAP_MS = 250;
const EVENTS_LIMIT_BYTES = 256 * 1024 * 1024;
const LOG_LIMIT_BYTES = 256 * 1024 * 1024;
const DETAIL_LENGTH = 1000;

export interface EngineRunOptions {
  readonly adapter: Adapter;
  readonly clock: Clock;
  /** For each wait: until it listens, until it has done what it was asked, and until it is stopped. */
  readonly patienceMs: number;
}

export interface MeasuredEngine {
  /**
   * Measures from now until `work` is over and the engine has nothing left to do. The first phase of a run starts with
   * the process.
   */
  readonly phase: (name: string, work?: () => Promise<unknown>) => Promise<void>;
  /** Sends requests once it is idle and waits until it is idle again. */
  readonly send: (requests: readonly HttpRequest[]) => Promise<readonly JsonValue[]>;
}

export interface EngineRun {
  readonly readings: readonly Reading[];
  readonly timeline: Timeline | null;
}

interface Stretch {
  readonly after: ProcessCounters | undefined;
  readonly before: ProcessCounters;
  readonly endedAtMs: number;
  readonly name: string;
  readonly samples: Samples;
  readonly startedAtMs: number;
}

const NOTHING_YET: ProcessCounters = {
  anonymousBytes: 0,
  childCpuMs: 0,
  cpuMs: 0,
  readBytes: 0,
  residentBytes: 0,
  residentPeakBytes: 0,
  storageReadBytes: 0,
  storageWrittenBytes: 0,
  writtenBytes: 0,
};

const byKernel = ({ after, before }: Stretch): Partial<Record<Counter, number>> | undefined =>
  after === undefined
    ? undefined
    : {
        childCpuMs: after.childCpuMs - before.childCpuMs,
        engineCpuMs: after.cpuMs - before.cpuMs,
        engineReadBytes: after.readBytes - before.readBytes,
        engineResidentBytes: after.residentBytes,
        engineResidentPeakBytes: after.residentPeakBytes,
        engineStorageReadBytes: after.storageReadBytes - before.storageReadBytes,
        engineStorageWrittenBytes: after.storageWrittenBytes - before.storageWrittenBytes,
        engineWrittenBytes: after.writtenBytes - before.writtenBytes,
      };

const bySamples = ({ samples }: Stretch, failure: string | undefined): Partial<Record<Counter, number>> | undefined => {
  const { longestGapMs, samples: count, ...counters } = samples;
  return failure !== undefined || count === 0 || longestGapMs > LONGEST_GAP_MS ? undefined : counters;
};

/** The stream must have been open from before the engine had anything to tell until after it was told to stop. */
const byEvents = (
  { endedAtMs, startedAtMs }: Stretch,
  timeline: Timeline | null,
): Partial<Record<Counter, number>> | undefined => {
  if (timeline === null || timeline.openedAtMs === null || (timeline.closedAtMs ?? 0) < endedAtMs) {
    return;
  }
  const isWithin = ({ atMs }: { readonly atMs: number }): boolean => atMs >= startedAtMs && atMs <= endedAtMs;
  const runs = timeline.runs.filter(isWithin);
  return {
    longestQueueDelayMs: Math.max(0, ...runs.map(({ queueDelayMs }) => queueDelayMs)),
    publicationAttempts: timeline.attempts.filter((atMs) => isWithin({ atMs })).length,
    publications: timeline.publications.filter(isWithin).length,
    queueDepthPeak: Math.max(0, ...timeline.queueDepths.filter(isWithin).map(({ depth }) => depth)),
    sourceRuns: runs.length,
  };
};

const readingOf = (stretch: Stretch, timeline: Timeline | null, failure: string | undefined): Reading => {
  const instruments = {
    events: byEvents(stretch, timeline),
    kernel: byKernel(stretch),
    samples: bySamples(stretch, failure),
  };
  return {
    counters: Object.assign({ wallMs: stretch.endedAtMs - stretch.startedAtMs }, ...Object.values(instruments)),
    missing: Object.entries(instruments).flatMap(([name, counters]) => (counters === undefined ? [name] : [])),
    phase: stretch.name,
  };
};

const failedAs = (what: string, { ending, exitCode, stderr }: StepResult): VerificationRefusal =>
  new VerificationRefusal('measure.run-failed', `${what} ended with ${ending} ${exitCode}.`, {
    detail: stderr.slice(-DETAIL_LENGTH),
  });

/** Starts the engine of an implementation, measures it phase by phase and stops it. */
export const measureEngine = async (
  sandbox: Sandbox,
  { adapter, clock, patienceMs }: EngineRunOptions,
  during: (engine: MeasuredEngine) => Promise<void>,
): Promise<EngineRun> => {
  const { command, env, events, idle, port, rendezvous } = adapter.servers.engine;
  const database = path.posix.join(adapter.places.home, '.config', 'ai-usage', 'usage-store.sqlite');
  const wal = path.join(sandbox.world.work, `${path.posix.relative(INNER.work, database)}-wal`);
  const limits = { outputLimitBytes: LOG_LIMIT_BYTES, timeoutMs: 100 * patienceMs };
  let startedAtMs = uptimeMs();
  const engine = sandbox.start({ ...limits, clock, command, env: { ...env, TZ: 'UTC' } });
  const pid = await engine.pid();
  const watcher = sandbox.start({
    ...limits,
    command: [...BUN, `${INNER.verifier}/watch-engine.ts`],
    outputLimitBytes: EVENTS_LIMIT_BYTES,
    stdin: JSON.stringify({ ...events, port, rendezvous }),
  });
  const sampler: Sampler = startSampler(pid, wal);
  const stretches: Stretch[] = [];
  let before = NOTHING_YET;
  const send: MeasuredEngine['send'] = async (requests) => {
    const plan = { idle, port, readyTimeoutMs: patienceMs, rendezvous, requests } as unknown as JsonValue;
    const probe = await sandbox.run({
      command: [...BUN, `${INNER.verifier}/http-client.ts`],
      stdin: JSON.stringify(plan),
      timeoutMs: 5 * patienceMs,
    });
    if (probe.ending !== 'exited' || probe.exitCode !== 0) {
      throw failedAs('The HTTP client', probe);
    }
    return JSON.parse(probe.stdout) as readonly JsonValue[];
  };
  const phase: MeasuredEngine['phase'] = async (name, work = () => Promise.resolve()) => {
    if (stretches.length > 0) {
      startedAtMs = uptimeMs();
      resetPeak(pid);
      before = readCounters(pid) ?? NOTHING_YET;
      sampler.begin();
    }
    await work();
    await send([]);
    const after = readCounters(pid);
    stretches.push({ after, before, endedAtMs: uptimeMs(), name, samples: sampler.end(), startedAtMs });
  };
  try {
    await during({ phase, send });
  } finally {
    sampler.stop();
    await engine.signal('SIGTERM').catch(() => undefined);
  }
  const [ended, watched] = await Promise.all([engine.finished, watcher.finished]);
  if (ended.ending !== 'exited' || ended.exitCode !== 0) {
    throw failedAs('The engine', ended);
  }
  // Without its events nothing is known of what it did, which the readings say.
  const timeline = watched.ending === 'exited' && watched.exitCode === 0 ? readTimeline(watched.stdout) : null;
  return { readings: stretches.map((stretch) => readingOf(stretch, timeline, sampler.failure())), timeline };
};
