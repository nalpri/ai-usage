import path from 'node:path';
import type { Rejection } from '../checks';
import { VerificationRefusal } from '../refusal';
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
const QUOTA_METHOD = 'account/rateLimits/read';
/** How often the reference asks for a quota. */
const CADENCE_MS = 5 * MINUTE_MS;

export interface SmallRun {
  readonly during: (engine: MeasuredEngine) => Promise<void>;
  /** When it takes longer than sandboxes usually live. */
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
  const options: EngineRunOptions = { adapter, clock: { at: AT, mode: 'advancing' }, patienceMs: PATIENCE_MS };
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

/** How a run kept to its cadence of quota polls, as the provider saw it. */
export const assessPolls = (
  { asked, timeline }: SmallResult,
  cadenceMs: number,
  exemptions: readonly Exemption[] = [],
): Schedule => {
  if (timeline === null || timeline.openedAtMs === null || timeline.closedAtMs === null) {
    throw new VerificationRefusal('measure.incomplete', 'Nothing is known of what the engine did.');
  }
  return assessSchedule({
    attempts: pollsOf(timeline, QUOTA_SOURCE, asked),
    cadenceMs,
    exemptions,
    fromMs: timeline.openedAtMs,
    toMs: timeline.closedAtMs,
  });
};

export const summarizeSchedule = ({ absent, attempts, early, exempt, late, longestAwakeMs }: Schedule) => ({
  absent: absent.length,
  attempts,
  early: early.length,
  exempt: exempt.map(({ attempts: during, reason, recoveredAfterMs }) => ({ during, reason, recoveredAfterMs })),
  late: late.length,
  longestAwakeMs,
});

export interface Endurance extends Pick<EngineRun, 'readings'> {
  readonly rejections: readonly Rejection[];
  readonly schedule: ReturnType<typeof summarizeSchedule>;
}

/** Leaves an engine alone at its own cadence for a long time, a minute per reading at most. */
export const endure = async (subject: Subject, root: string, minutes: number): Promise<Endurance> => {
  const run = await runSmall({
    during: async ({ phase }) => {
      await phase('start');
      for (let minute = 1; minute <= minutes; minute += 1) {
        await phase(`minute ${minute}`, () => Bun.sleep(MINUTE_MS));
      }
    },
    lifetimeMs: (minutes + 5) * MINUTE_MS,
    root,
    subject,
  });
  const schedule = assessPolls(run, CADENCE_MS);
  return {
    readings: run.readings,
    rejections: rejectSchedule(schedule, CADENCE_MS),
    schedule: summarizeSchedule(schedule),
  };
};
