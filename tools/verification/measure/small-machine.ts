import path from 'node:path';
import type { Rejection } from '../checks';
import { VerificationRefusal } from '../refusal';
import { uptimeMs } from '../sandbox/clock';
import { INNER } from '../sandbox/environment';
import type { ToolBehaviour } from '../sandbox/fake-tools';
import { withSandbox } from '../sandbox/sandbox';
import type { Subject } from './campaign';
import { type EngineRun, type EngineRunOptions, type MeasuredEngine, measureEngine } from './engine-run';
import { assessSchedule, type Exemption, rejectSchedule, type Schedule } from './schedule';
import { pollsOf } from './timeline';
import { AT, type Machine, machineWith } from './workloads';

const PATIENCE_MS = 30_000;
const MINUTE_MS = 60_000;
const MACHINE: Machine = { claude: 20, openCode: 0, quota: 'still' };
const QUOTA_SOURCE = 'codex.usage-limits';
export const QUOTA_METHOD = 'account/rateLimits/read';
/** It asks for the quota too, to learn whether the tool can be used. */
const TOOL_SOURCE = 'executors.capabilities';
/** How often the reference asks for a quota. */
const CADENCE_MS = 5 * MINUTE_MS;

export interface SmallRun {
  readonly during: (engine: MeasuredEngine) => Promise<void>;
  /** For the engine and its sandbox, when it takes longer than they usually live. */
  readonly lifetimeMs?: number;
  readonly memoryBytes?: number;
  readonly root: string;
  readonly subject: Subject;
  readonly tool?: ToolBehaviour;
}

export interface SmallResult extends EngineRun {
  /** When the provider was asked for a quota, by its own account. */
  readonly asked: readonly { readonly atMs: number }[];
}

/** Runs an engine on a small machine that is made for it alone. */
export const runSmall = ({ during, lifetimeMs, memoryBytes, root, subject, tool }: SmallRun): Promise<SmallResult> => {
  const { adapter, tree } = subject;
  const { home, product } = adapter.places;
  const options: EngineRunOptions = {
    adapter,
    clock: { at: AT, mode: 'advancing' },
    ...(lifetimeMs === undefined ? {} : { lifetimeMs }),
    patienceMs: PATIENCE_MS,
  };
  const machine = machineWith(MACHINE, path.posix.relative(INNER.work, home));
  return withSandbox(
    {
      fixture: tool === undefined ? machine : { ...machine, tools: { codex: tool } },
      layout: { home, product },
      limits: {
        ...(lifetimeMs === undefined ? {} : { lifetimeMs }),
        ...(memoryBytes === undefined ? {} : { memoryBytes }),
      },
      root,
      tree,
    },
    async (sandbox) => {
      const run = await measureEngine(sandbox, options, during);
      return { ...run, asked: sandbox.arrivals().filter(({ method }) => method === QUOTA_METHOD) };
    },
  );
};

export interface Polls {
  readonly rejections: readonly Rejection[];
  /** What the provider was asked, against the runs that must have asked it. */
  readonly requests: { readonly expected: number; readonly received: number };
  readonly schedule: Schedule;
}

/** How a run kept to its cadence of quota polls, by its own account and by that of the provider. */
export const assessPolls = (
  { asked, stoppedAtMs, timeline }: SmallResult,
  cadenceMs: number,
  exemptions: readonly Exemption[] = [],
): Polls => {
  if (timeline === null || !timeline.isWhole || timeline.openedAtMs === null || timeline.closedAtMs === null) {
    throw new VerificationRefusal('measure.incomplete', 'Not all is known of what the engine did.');
  }
  const schedule = assessSchedule({
    attempts: pollsOf(timeline, QUOTA_SOURCE, asked),
    cadenceMs,
    exemptions,
    fromMs: timeline.openedAtMs,
    toMs: stoppedAtMs,
  });
  const expected = timeline.runs.filter(({ id }) => id === QUOTA_SOURCE || id === TOOL_SOURCE).length;
  const received = asked.length;
  return {
    rejections: [
      ...rejectSchedule(schedule, cadenceMs),
      // One more may be under way when the engine is told to stop.
      ...(received > expected + 1 ? [{ code: 'schedule.unreported-requests' }] : []),
      ...(received < expected ? [{ code: 'schedule.invented-polls' }] : []),
    ],
    requests: { expected, received },
    schedule,
  };
};

export const summarizePolls = ({ requests, schedule }: Polls) => ({
  absent: schedule.absent.length,
  attempts: schedule.attempts,
  early: schedule.early.length,
  exempt: schedule.exempt.map(({ attempts, reason, recoveredAfterMs }) => ({ attempts, reason, recoveredAfterMs })),
  failed: schedule.failed.length,
  late: schedule.late.length,
  longestAwakeMs: schedule.longestAwakeMs,
  requests,
});

export interface Endurance extends Pick<EngineRun, 'readings'> {
  readonly rejections: readonly Rejection[];
  readonly schedule: ReturnType<typeof summarizePolls>;
}

/** Leaves an engine alone at its own cadence for a long time, on a host that stays awake. One reading a minute. */
export const endure = async (subject: Subject, root: string, minutes: number): Promise<Endurance> => {
  const run = await runSmall({
    during: async ({ phase }) => {
      await phase('start');
      const fromMs = uptimeMs();
      for (let minute = 1; minute <= minutes; minute += 1) {
        await phase(`minute ${minute}`, () => Bun.sleep(Math.max(0, fromMs + minute * MINUTE_MS - uptimeMs())));
      }
    },
    lifetimeMs: (minutes + 5) * MINUTE_MS,
    root,
    subject,
  });
  const polls = assessPolls(run, CADENCE_MS);
  return { readings: run.readings, rejections: polls.rejections, schedule: summarizePolls(polls) };
};
