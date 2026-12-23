import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, type Rejection, refusalOf } from '../checks';
import { concurrently } from '../concurrently';
import type { JsonValue } from '../digest';
import { EXTRA_PUBLICATION, SHORT_CADENCE, SHORT_CADENCE_MS, SKIPPED_POLL } from '../faults/measure';
import { type Baseline, loadBaseline, type Repetition, rejectBaseline } from '../measure/baseline';
import type { Subject } from '../measure/campaign';
import {
  type EngineRun,
  type EngineRunOptions,
  type MeasuredEngine,
  measureEngine,
  measureProgram,
} from '../measure/engine-run';
import { type Criterion, compareReadings, judge, judgeBaseline, loadBudgets } from '../measure/judge';
import type { Counter, Reading } from '../measure/reading';
import { assessSchedule, type Exemption, rejectSchedule, type Schedule } from '../measure/schedule';
import { pollsOf } from '../measure/timeline';
import { AT, type Machine, machineWith, requestTo, WORKLOADS } from '../measure/workloads';
import { VerificationRefusal } from '../refusal';
import { referenceAdapter, relocatedAdapter } from '../replay/adapter';
import { withAlteration } from '../replay/alterations';
import { uptimeMs } from '../sandbox/clock';
import { INNER } from '../sandbox/environment';
import type { ToolBehaviour } from '../sandbox/fake-tools';
import { withSandbox } from '../sandbox/sandbox';
import { codexTool } from '../scenarios/synthetic';
import { definePacket } from './define';

const MEBIBYTE = 1024 * 1024;
const PATIENCE_MS = 30_000;
/** Machines at once. More would keep each other from what they are timed at. */
const AT_ONCE = 3;
const SMALL: Machine = { claude: 20, openCode: 0, quota: 'still' };
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const QUOTA_SOURCE = 'codex.usage-limits';
const QUOTA_METHOD = 'account/rateLimits/read';

interface SmallRun {
  readonly during: (engine: MeasuredEngine) => Promise<void>;
  readonly memoryBytes?: number;
  readonly name: string;
  readonly subject: Subject;
  readonly tool?: ToolBehaviour;
}

interface SmallResult extends EngineRun {
  /** When the provider was asked for a quota, by its own account. */
  readonly asked: readonly { readonly atMs: number }[];
}

/** Runs an engine on a small machine that is made for it alone. */
const runSmall = (
  { temporaryDirectory }: CheckContext,
  { during, memoryBytes, name, subject: { adapter, tree }, tool }: SmallRun,
): Promise<SmallResult> => {
  const options: EngineRunOptions = { adapter, clock: { at: AT, mode: 'advancing' }, patienceMs: PATIENCE_MS };
  const machine = machineWith(SMALL, path.posix.relative(INNER.work, adapter.places.home));
  return withSandbox(
    {
      fixture: tool === undefined ? machine : { ...machine, tools: { codex: tool } },
      ...(memoryBytes === undefined ? {} : { limits: { memoryBytes } }),
      layout: { home: adapter.places.home, product: adapter.places.product },
      root: path.join(temporaryDirectory, name),
      tree,
    },
    async (sandbox) => {
      const run = await measureEngine(sandbox, options, during);
      return { ...run, asked: sandbox.arrivals().filter(({ method }) => method === QUOTA_METHOD) };
    },
  );
};

const NOTHING_NEW = [
  requestTo(1, { command: 'run-source', sourceId: 'claude.sessions' }),
  requestTo(2, { command: 'publish' }),
];

const startThenNothingNew: SmallRun['during'] = async ({ phase, send }) => {
  await phase('start');
  await phase('nothing new', () => send(NOTHING_NEW));
};

const KNOWN = { allocatedMegabytes: 64, childMegabytes: 48, spinMs: 200, writtenMegabytes: 32 } as const;

/** How much more each counter must show, and how much more it may: what is known, and room for how it is done. */
const EXPECTED_MORE = {
  anonymousPeakBytes: [KNOWN.allocatedMegabytes * MEBIBYTE, 96 * MEBIBYTE],
  childResidentPeakBytes: [KNOWN.childMegabytes * MEBIBYTE, 96 * MEBIBYTE],
  childrenSeen: [1, 1],
  cpuMs: [KNOWN.spinMs, 1000],
  groupResidentPeakBytes: [(KNOWN.allocatedMegabytes + KNOWN.childMegabytes) * MEBIBYTE, 192 * MEBIBYTE],
  readBytes: [KNOWN.writtenMegabytes * MEBIBYTE, 34 * MEBIBYTE],
  residentPeakBytes: [KNOWN.allocatedMegabytes * MEBIBYTE, 96 * MEBIBYTE],
  writtenBytes: [KNOWN.writtenMegabytes * MEBIBYTE, 34 * MEBIBYTE],
} as const satisfies Partial<Record<Counter, readonly [number, number]>>;

const measuresKnownWork: Check = {
  id: 'H5.measures-known-work',
  kind: 'requirement',
  run: async ({ temporaryDirectory, webTree }) => {
    const { childMegabytes: megabytes, ...amounts } = KNOWN;
    const tree = await webTree();
    const fixture = {
      files: {},
      id: 'measure.known-work',
      tools: { hold: { holdMs: 200, kind: 'allocate', megabytes } },
      version: 1,
    };
    const measure = (name: string, work: JsonValue): Promise<Reading> =>
      withSandbox({ fixture, root: path.join(temporaryDirectory, name), tree }, async (sandbox) => {
        const startedAtMs = uptimeMs();
        const program = sandbox.start({
          command: [INNER.bun, '--no-env-file', `${INNER.verifier}/known-work.ts`],
          stdin: JSON.stringify(work),
          timeoutMs: PATIENCE_MS,
        });
        return (await measureProgram(name, startedAtMs, program)).reading;
      });
    const nothing = await measure('nothing', { allocatedMegabytes: 0, spinMs: 0, writtenMegabytes: 0 });
    const known = await measure('known', { ...amounts, child: [`${INNER.tools}/hold`] });
    const more = Object.fromEntries(
      Object.keys(EXPECTED_MORE).map((name) => {
        const counter = name as Counter;
        return [counter, (known.counters[counter] ?? Number.NaN) - (nothing.counters[counter] ?? Number.NaN)];
      }),
    );
    const isWithin = ([counter, [least, most]]: [string, readonly [number, number]]): boolean =>
      (more[counter] ?? Number.NaN) >= least && (more[counter] ?? Number.NaN) <= most;
    const wrong = Object.entries(EXPECTED_MORE).filter((expected) => !isWithin(expected));
    return wrong.length === 0
      ? passed('measure.counts', { more })
      : failed('measure.miscounts', { expected: Object.fromEntries(wrong), more });
  },
};

const PUBLICATIONS = { 'nothing new': 0, start: 1 } as const;

const measuresEngine: Check = {
  id: 'H5.measures-engine',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const [reference, relocated] = await Promise.all([
      runSmall(context, { during: startThenNothingNew, name: 'one', subject: { adapter: referenceAdapter, tree } }),
      runSmall(context, { during: startThenNothingNew, name: 'other', subject: { adapter: relocatedAdapter, tree } }),
    ]);
    const rejections = compareReadings(reference.readings, relocated.readings);
    const publications = Object.fromEntries(
      reference.readings.map(({ counters, phase }) => [phase, counters.publications ?? null]),
    );
    const isExpected = Object.entries(PUBLICATIONS).every(([phase, count]) => publications[phase] === count);
    return rejections.length === 0 && isExpected
      ? passed('measure.agrees', { publications })
      : failed('measure.disagrees', { publications, rejections: rejections.map((rejection) => ({ ...rejection })) });
  },
};

const WATCHED_MS = 12_000;
/** Long enough for more than one kind of rejection when nobody declares it. */
const ASLEEP_MS = 8000;

interface Watched {
  readonly asleep?: Exemption;
  readonly run: SmallResult;
}

/** Lets an engine poll by itself for a while, and suspends it in the middle if asked to. */
const watchSchedule = async (
  context: CheckContext,
  name: string,
  tree: Subject['tree'],
  isSuspended: boolean,
): Promise<Watched> => {
  let asleep: Exemption | undefined;
  const run = await runSmall(context, {
    during: async ({ pause }) => {
      await Bun.sleep(WATCHED_MS / 2);
      if (isSuspended) {
        asleep = { ...(await pause(ASLEEP_MS)), reason: 'asleep' };
      }
      await Bun.sleep(WATCHED_MS / 2);
    },
    name,
    subject: { adapter: referenceAdapter, tree },
  });
  return { run, ...(asleep === undefined ? {} : { asleep }) };
};

const assess = ({ asked, timeline }: SmallResult, exemptions: readonly Exemption[]): Schedule => {
  if (timeline === null || timeline.openedAtMs === null || timeline.closedAtMs === null) {
    throw new VerificationRefusal('measure.incomplete', 'Nothing is known of what the engine did.');
  }
  return assessSchedule({
    attempts: pollsOf(timeline, QUOTA_SOURCE, asked),
    cadenceMs: SHORT_CADENCE_MS,
    exemptions,
    fromMs: timeline.openedAtMs,
    toMs: timeline.closedAtMs,
  });
};

const summarize = ({ absent, attempts, early, exempt, late, longestAwakeMs }: Schedule) => ({
  absent: absent.length,
  attempts,
  early: early.length,
  exempt: exempt.map(({ attempts: during, reason, recoveredAfterMs }) => ({ during, reason, recoveredAfterMs })),
  late: late.length,
  longestAwakeMs,
});

const scheduleHolds: Check = {
  id: 'H5.schedule-holds',
  kind: 'requirement',
  run: async (context) => {
    const tree = await withAlteration(await context.webTree(), SHORT_CADENCE);
    const watched = await Promise.all([
      watchSchedule(context, 'awake', tree, false),
      watchSchedule(context, 'suspended', tree, true),
    ]);
    const schedules = watched.map(({ asleep, run }) => assess(run, asleep === undefined ? [] : [asleep]));
    const rejections = schedules.flatMap((schedule) => rejectSchedule(schedule, SHORT_CADENCE_MS));
    // A schedule without a poll would show no gap between two of them either.
    const hasPolls = schedules.every(({ attempts }) => attempts > 1);
    const hasRecovered = schedules[1]?.exempt.every(({ recoveredAfterMs }) => recoveredAfterMs !== null) === true;
    const evidence = { cadenceMs: SHORT_CADENCE_MS, schedules: schedules.map(summarize) };
    return rejections.length === 0 && hasPolls && hasRecovered
      ? passed('schedule.holds', evidence)
      : failed('schedule.broken', { ...evidence, rejections: rejections.map((rejection) => ({ ...rejection })) });
  },
};

const detectsScheduleFaults: Check = {
  id: 'H5.detects-schedule-faults',
  kind: 'challenge',
  run: async (context) => {
    const short = await withAlteration(await context.webTree(), SHORT_CADENCE);
    const [skipped, suspended] = await Promise.all([
      watchSchedule(context, 'skipped', await withAlteration(short, SKIPPED_POLL), false),
      watchSchedule(context, 'suspended', short, true),
    ]);
    const absent = { code: 'schedule.poll-absent' };
    return judgeChallenges(
      [
        { expected: absent, fault: 'one poll in a row is skipped', watched: skipped },
        {
          expected: [absent, { code: 'schedule.gap-too-long' }],
          fault: 'nobody says that the machine slept',
          watched: suspended,
        },
      ].map(({ expected, fault, watched }) => ({
        expected,
        fault,
        observed: rejectSchedule(assess(watched.run, []), SHORT_CADENCE_MS),
      })),
    );
  },
};

const HEAVY_CHILD: ToolBehaviour = { ...codexTool(25, RESETS_AT), ballastMegabytes: 96 };

const detectsHiddenWork: Check = {
  id: 'H5.detects-hidden-work',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const subject = { adapter: referenceAdapter, tree };
    const during = startThenNothingNew;
    const [reference, heavy, eager] = await concurrently<SmallRun, SmallResult>(
      [
        { during, name: 'reference', subject },
        { during, name: 'heavy-child', subject, tool: HEAVY_CHILD },
        {
          during,
          name: 'extra-publication',
          subject: { ...subject, tree: await withAlteration(tree, EXTRA_PUBLICATION) },
        },
      ],
      AT_ONCE,
      (run) => runSmall(context, run),
    );
    const against = (candidate: SmallResult | undefined): Rejection[] =>
      compareReadings(reference?.readings ?? [], candidate?.readings ?? []);
    return judgeChallenges([
      {
        expected: { code: 'measure.heavier-children', identity: 'start' },
        fault: 'memory held by a child that the engine starts',
        observed: against(heavy),
      },
      {
        expected: { code: 'measure.more-publications', identity: 'nothing new' },
        fault: 'report written again for nothing',
        observed: against(eager),
      },
    ]);
  },
};

const ENOUGH: Criterion = {
  atMost: Number.MAX_SAFE_INTEGER,
  counter: 'residentPeakBytes',
  id: 'any',
  phase: 'start',
  source: 'measured',
  workload: 'any',
};

/** Longer than the meter may go without looking. */
const BLIND_MS = 400;
const TOO_LITTLE_MEMORY = 96 * MEBIBYTE;

const detectsInstrumentFailures: Check = {
  id: 'H5.detects-instrument-failures',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const { engine, web } = referenceAdapter.servers;
    const deaf = {
      ...referenceAdapter,
      servers: { engine: { ...engine, events: { headers: {}, path: '/v1/no-such-stream' } }, web },
    };
    const subject = { adapter: referenceAdapter, tree };
    const start: SmallRun['during'] = ({ phase }) => phase('start');
    const whole = await runSmall(context, { during: start, name: 'whole', subject });
    const without = await runSmall(context, { during: start, name: 'deaf', subject: { ...subject, adapter: deaf } });
    const blinded = await runSmall(context, {
      during: ({ phase }) => phase('start', () => Promise.resolve(Bun.sleepSync(BLIND_MS))),
      name: 'blinded',
      subject,
    });
    const killed = await refusalOf(() =>
      runSmall(context, { during: start, memoryBytes: TOO_LITTLE_MEMORY, name: 'killed', subject }),
    );
    const runs = (...last: readonly Repetition[]): readonly Repetition[] => [
      ...Array.from({ length: 4 }, () => ({ readings: whole.readings })),
      ...last,
    ];
    const judged = (repetitions: readonly Repetition[]): Rejection[] => {
      const judgement = judge(ENOUGH, repetitions);
      return judgement.verdict === 'incomplete' ? [{ code: 'measure.incomplete', identity: judgement.reason }] : [];
    };
    const incomplete = { code: 'measure.incomplete', identity: 'start' };
    return judgeChallenges([
      {
        expected: incomplete,
        fault: 'engine whose events nobody hears',
        observed: compareReadings(whole.readings, without.readings),
      },
      {
        expected: incomplete,
        fault: 'meter that did not look for a while',
        observed: compareReadings(whole.readings, blinded.readings),
      },
      { expected: { code: 'measure.run-failed' }, fault: 'engine killed for its memory', observed: killed },
      {
        expected: { code: 'measure.incomplete', identity: 'a run failed: measure.run-failed' },
        fault: 'budget kept by a run that was killed',
        observed: judged(runs({ failure: 'measure.run-failed' })),
      },
      {
        expected: { code: 'measure.incomplete', identity: '4 runs of 5' },
        fault: 'budget judged by too few runs',
        observed: judged(runs()),
      },
      {
        expected: { code: 'measure.incomplete', identity: 'residentPeakBytes is missing in a run' },
        fault: 'budget judged without its counter',
        observed: judged(runs({ readings: [{ counters: {}, missing: ['kernel'], phase: 'start' }] })),
      },
    ]);
  },
};

const baselineHolds: Check = {
  id: 'H5.baseline-holds',
  kind: 'requirement',
  run: async ({ pin }) => {
    const baseline = await loadBaseline();
    const rejections = await rejectBaseline(baseline, pin);
    const budgets = await loadBudgets();
    const judgements = judgeBaseline(budgets, baseline);
    const beyond = new Set(WORKLOADS.filter(({ isBeyondReference }) => isBeyondReference).map(({ id }) => id));
    const unjudged = budgets.criteria.filter(
      ({ id, workload }) =>
        !beyond.has(workload) &&
        judgements.some(({ criterion, verdict }) => criterion === id && verdict === 'incomplete'),
    );
    const verdicts = Object.fromEntries(judgements.map(({ criterion, verdict }) => [criterion, verdict]));
    return rejections.length === 0 && unjudged.length === 0
      ? passed('measure.baseline-holds', { budgets: budgets.status, verdicts })
      : failed('measure.baseline-unsound', {
          rejections: rejections.map((rejection) => ({ ...rejection })),
          unjudged: unjudged.map(({ id }) => id),
        });
  },
};

type Measured = Baseline['workloads'][string];

const rejectsUnsoundBaseline: Check = {
  id: 'H5.rejects-unsound-baseline',
  kind: 'challenge',
  run: async ({ pin }) => {
    const sound = await loadBaseline();
    const [found] = await rejectBaseline(sound, pin);
    if (found !== undefined) {
      throw new VerificationRefusal('measure.baseline-unsound', `The baseline is unsound: ${found.code}.`);
    }
    const id = 'incremental';
    const altered = (change: (measured: Measured) => Measured): Baseline => ({
      ...sound,
      workloads: { ...sound.workloads, [id]: change(sound.workloads[id] as Measured) },
    });
    const { [id]: _, ...others } = sound.workloads;
    const stale = { code: 'measure.baseline-stale', identity: id };
    const incomplete = { code: 'measure.baseline-incomplete', identity: id };
    const cases: readonly { readonly baseline: Baseline; readonly expected: Rejection; readonly fault: string }[] = [
      {
        baseline: { ...sound, referenceCommit: '0'.repeat(40) },
        expected: { code: 'measure.baseline-stale', identity: 'referenceCommit' },
        fault: 'measured on another commit',
      },
      {
        baseline: { ...sound, instrumentsSha256: '0'.repeat(64) },
        expected: { code: 'measure.baseline-stale', identity: 'instrumentsSha256' },
        fault: 'measured with other instruments',
      },
      {
        baseline: altered((measured) => ({ ...measured, fixtureSha256: '0'.repeat(64) })),
        expected: stale,
        fault: 'measured on another history',
      },
      { baseline: { ...sound, workloads: others }, expected: incomplete, fault: 'workload nobody measured' },
      {
        baseline: altered((measured) => ({ ...measured, repetitions: measured.repetitions.slice(1) })),
        expected: incomplete,
        fault: 'run left out',
      },
      {
        baseline: altered((measured) => ({
          ...measured,
          repetitions: [{ failure: 'measure.run-failed' }, ...measured.repetitions.slice(1)],
        })),
        expected: { code: 'measure.baseline-failed', identity: id },
        fault: 'run that failed',
      },
      {
        baseline: altered(({ repetitions, ...measured }) => ({
          ...measured,
          repetitions: repetitions.map((repetition) =>
            'readings' in repetition
              ? { readings: repetition.readings.map((reading) => ({ ...reading, missing: ['samples'] })) }
              : repetition,
          ),
        })),
        expected: incomplete,
        fault: 'instrument that failed',
      },
    ];
    return judgeChallenges(
      await Promise.all(
        cases.map(async ({ baseline, expected, fault }) => ({
          expected,
          fault,
          observed: await rejectBaseline(baseline, pin),
        })),
      ),
    );
  },
};

export const h5 = definePacket(import.meta.path, [
  measuresKnownWork,
  measuresEngine,
  scheduleHolds,
  detectsScheduleFaults,
  detectsHiddenWork,
  detectsInstrumentFailures,
  baselineHolds,
  rejectsUnsoundBaseline,
]);
