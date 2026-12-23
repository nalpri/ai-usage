import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, type Rejection, refusalOf } from '../checks';
import { concurrently } from '../concurrently';
import { digestJson, type JsonValue } from '../digest';
import { EXTRA_PUBLICATION, SHORT_CADENCE, SHORT_CADENCE_MS, SKIPPED_POLL } from '../faults/measure';
import { type Baseline, loadBaseline, type Repetition, rejectBaseline } from '../measure/baseline';
import type { Subject } from '../measure/campaign';
import { measureProgram } from '../measure/engine-run';
import { type Criterion, compareReadings, judge, judgeBaseline, loadBudgets } from '../measure/judge';
import { type Counter, type Instrument, isComplete, type Reading } from '../measure/reading';
import type { Exemption } from '../measure/schedule';
import {
  assessPolls,
  QUOTA_METHOD,
  runSmall as runSmallAt,
  type SmallResult,
  type SmallRun as SmallRunAt,
  summarizePolls,
} from '../measure/small-machine';
import { requestTo, WORKLOADS } from '../measure/workloads';
import { VerificationRefusal } from '../refusal';
import { referenceAdapter, relocatedAdapter } from '../replay/adapter';
import { withAlteration } from '../replay/alterations';
import { INNER } from '../sandbox/environment';
import type { ToolBehaviour } from '../sandbox/fake-tools';
import { withSandbox } from '../sandbox/sandbox';
import { codexTool } from '../scenarios/synthetic';
import { definePacket } from './define';

const MEBIBYTE = 1024 * 1024;
const PATIENCE_MS = 30_000;
/** Machines at once. More would keep each other from what they are timed at. */
const AT_ONCE = 3;
const RESETS_AT = '2026-07-15T13:00:00.000Z';

/** A run that a check names. It works in the directory of the check. */
type SmallRun = Omit<SmallRunAt, 'root'> & { readonly name: string };

const runSmall = ({ temporaryDirectory }: CheckContext, { name, ...run }: SmallRun): Promise<SmallResult> =>
  runSmallAt({ ...run, root: path.join(temporaryDirectory, name) });

const NOTHING_NEW = [
  requestTo(1, { command: 'run-source', sourceId: 'claude.sessions' }),
  requestTo(2, { command: 'publish' }),
];

const startThenNothingNew: SmallRun['during'] = async ({ phase, send }) => {
  await phase('start');
  await phase('nothing new', () => send(NOTHING_NEW));
};

/** What an instrument missed says nothing of the product, so the check has no verdict. */
const assertSeen = (readings: readonly Reading[], instruments: readonly Instrument[]): void => {
  const blind = readings.find((reading) => !isComplete(reading, instruments));
  if (blind !== undefined) {
    throw new VerificationRefusal('measure.incomplete', `Not every instrument saw all of "${blind.phase}".`);
  }
};

const KNOWN = { allocatedMegabytes: 64, childMegabytes: 48, spinMs: 200, writtenMegabytes: 32 } as const;

/** How much more each counter must show, and how much more it may: what is known, and room for how it is done. */
const EXPECTED_MORE = {
  anonymousPeakBytes: [KNOWN.allocatedMegabytes * MEBIBYTE, 96 * MEBIBYTE],
  childResidentPeakBytes: [KNOWN.childMegabytes * MEBIBYTE, 96 * MEBIBYTE],
  childrenSeen: [1, 1],
  cpuMs: [KNOWN.spinMs, 1000],
  descendantsResidentPeakBytes: [KNOWN.childMegabytes * MEBIBYTE, 96 * MEBIBYTE],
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
        const program = sandbox.start({
          command: [INNER.bun, '--no-env-file', `${INNER.verifier}/known-work.ts`],
          stdin: JSON.stringify(work),
          timeoutMs: PATIENCE_MS,
        });
        return await measureProgram(sandbox, name, program);
      });
    const nothing = await measure('nothing', { allocatedMegabytes: 0, spinMs: 0, writtenMegabytes: 0 });
    const known = await measure('known', { ...amounts, child: [`${INNER.tools}/hold`] });
    assertSeen([nothing, known], ['kernel', 'samples']);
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

/** What the reference does on a small machine. A command that is not carried out would leave its run out. */
const EXPECTED_WORK = {
  'nothing new': { publications: 0, sourceRuns: 1 },
  start: { publications: 1, sourceRuns: 3 },
} as const;

const measuresEngine: Check = {
  id: 'H5.measures-engine',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const [reference, relocated] = await Promise.all([
      runSmall(context, { during: startThenNothingNew, name: 'one', subject: { adapter: referenceAdapter, tree } }),
      runSmall(context, { during: startThenNothingNew, name: 'other', subject: { adapter: relocatedAdapter, tree } }),
    ]);
    assertSeen([...reference.readings, ...relocated.readings], ['events', 'kernel', 'samples']);
    const rejections = compareReadings(reference.readings, relocated.readings);
    const work = Object.fromEntries(
      reference.readings.map(({ counters: { publications = null, sourceRuns = null }, phase }) => [
        phase,
        { publications, sourceRuns },
      ]),
    );
    return rejections.length === 0 && digestJson(work) === digestJson(EXPECTED_WORK)
      ? passed('measure.agrees', { work })
      : failed('measure.disagrees', { rejections: rejections.map((rejection) => ({ ...rejection })), work });
  },
};

const WATCHED_MS = 12_000;
/** Long enough for more than one kind of rejection when nobody declares it. */
const ASLEEP_MS = 8000;

interface Watched {
  readonly asleep?: Exemption;
  readonly run: SmallResult;
}

interface Watch {
  readonly isSuspended?: true;
  readonly name: string;
  readonly tool?: ToolBehaviour;
  readonly tree: Subject['tree'];
}

/** Lets an engine poll by itself for a while, and suspends it in the middle if asked to. */
const watchSchedule = async (context: CheckContext, { isSuspended, name, tool, tree }: Watch): Promise<Watched> => {
  let asleep: Exemption | undefined;
  const run = await runSmall(context, {
    during: async ({ pause }) => {
      await Bun.sleep(WATCHED_MS / 2);
      if (isSuspended === true) {
        asleep = { ...(await pause(ASLEEP_MS)), reason: 'asleep' };
      }
      await Bun.sleep(WATCHED_MS / 2);
    },
    name,
    subject: { adapter: referenceAdapter, tree },
    ...(tool === undefined ? {} : { tool }),
  });
  return { run, ...(asleep === undefined ? {} : { asleep }) };
};

const { [QUOTA_METHOD]: _quota, ...WITHOUT_QUOTA } = codexTool(25, RESETS_AT).results;
/** A provider that is signed in and refuses every request for a quota. */
const REFUSING_PROVIDER: ToolBehaviour = { ...codexTool(25, RESETS_AT), results: WITHOUT_QUOTA };

const scheduleHolds: Check = {
  id: 'H5.schedule-holds',
  isLeftOutOfFastRun: true,
  kind: 'requirement',
  run: async (context) => {
    const tree = await withAlteration(await context.webTree(), SHORT_CADENCE);
    const watched = await Promise.all([
      watchSchedule(context, { name: 'awake', tree }),
      watchSchedule(context, { isSuspended: true, name: 'suspended', tree }),
    ]);
    const polls = watched.map(({ asleep, run }) =>
      assessPolls(run, SHORT_CADENCE_MS, asleep === undefined ? [] : [asleep]),
    );
    const rejections = polls.flatMap((each) => each.rejections);
    // A schedule without a poll would show no gap between two of them either.
    const hasPolls = polls.every(({ schedule }) => schedule.attempts > 1);
    const hasRecovered = polls[1]?.schedule.exempt.every(({ recoveredAfterMs }) => recoveredAfterMs !== null) === true;
    const evidence = { cadenceMs: SHORT_CADENCE_MS, schedules: polls.map(summarizePolls) };
    return rejections.length === 0 && hasPolls && hasRecovered
      ? passed('schedule.holds', evidence)
      : failed('schedule.broken', { ...evidence, rejections: rejections.map((rejection) => ({ ...rejection })) });
  },
};

const detectsScheduleFaults: Check = {
  id: 'H5.detects-schedule-faults',
  isLeftOutOfFastRun: true,
  kind: 'challenge',
  run: async (context) => {
    const short = await withAlteration(await context.webTree(), SHORT_CADENCE);
    const [skipped, suspended, refused] = await Promise.all([
      watchSchedule(context, { name: 'skipped', tree: await withAlteration(short, SKIPPED_POLL) }),
      watchSchedule(context, { isSuspended: true, name: 'suspended', tree: short }),
      watchSchedule(context, { name: 'refused', tool: REFUSING_PROVIDER, tree: short }),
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
        {
          expected: { code: 'schedule.poll-failed' },
          fault: 'the provider refuses every poll and nobody says so',
          watched: refused,
        },
      ].map(({ expected, fault, watched }) => ({
        expected,
        fault,
        observed: assessPolls(watched.run, SHORT_CADENCE_MS).rejections,
      })),
    );
  },
};

const HEAVY_CHILD: ToolBehaviour = { ...codexTool(25, RESETS_AT), ballastMegabytes: 96 };
/** Long enough to be seen before the phase in which it began is over. */
const HEAVY_ORPHAN: ToolBehaviour = { ...HEAVY_CHILD, ballastOutlivesMs: 1000 };

const startThenWait: SmallRun['during'] = ({ phase }) => phase('start', () => Bun.sleep(1500));

/** A command that the engine refuses, because it knows no such source. */
const REFUSED = [requestTo(1, { command: 'run-source', sourceId: 'no.such-source' })];

const detectsHiddenWork: Check = {
  id: 'H5.detects-hidden-work',
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const subject = { adapter: referenceAdapter, tree };
    const during = startThenNothingNew;
    const [reference, heavy, orphan, eager] = await concurrently<SmallRun, SmallResult>(
      [
        { during, name: 'reference', subject },
        { during, name: 'heavy-child', subject, tool: HEAVY_CHILD },
        { during: startThenWait, name: 'heavy-orphan', subject, tool: HEAVY_ORPHAN },
        {
          during,
          name: 'extra-publication',
          subject: { ...subject, tree: await withAlteration(tree, EXTRA_PUBLICATION) },
        },
      ],
      AT_ONCE,
      (run) => runSmall(context, run),
    );
    const phases = reference?.readings ?? [];
    const against = (candidate: SmallResult | undefined, expected: readonly Reading[] = phases): Rejection[] =>
      compareReadings(expected, candidate?.readings ?? []);
    const refused = await refusalOf(() =>
      runSmall(context, { during: ({ send }) => send(REFUSED), name: 'refused', subject }),
    );
    const idle = phases.map((reading) => ({ ...reading, counters: { ...reading.counters, sourceRuns: 0 } }));
    return judgeChallenges([
      {
        expected: { code: 'measure.heavier-children', identity: 'start' },
        fault: 'memory held by a child that the engine starts',
        observed: against(heavy),
      },
      {
        expected: { code: 'measure.heavier-children', identity: 'start' },
        fault: 'memory held by a process that outlives the one that started it',
        observed: against(orphan, phases.slice(0, 1)),
      },
      {
        expected: { code: 'measure.request-refused' },
        fault: 'work that is refused instead of done',
        observed: refused,
      },
      {
        expected: phases.map(({ phase }) => ({ code: 'measure.less-work', identity: phase })),
        fault: 'work that is accepted and never done',
        observed: compareReadings(phases, idle),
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
  isLeftOutOfFastRun: true,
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
      {
        expected: incomplete,
        fault: 'reference that was not seen whole itself',
        observed: compareReadings(blinded.readings, whole.readings),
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
    const beyond = new Set(WORKLOADS.filter(({ failsWith }) => failsWith !== undefined).map(({ id }) => id));
    const unjudged = budgets.criteria.filter(
      ({ id, workload }) =>
        !beyond.has(workload) &&
        judgements.some(({ criterion, verdict }) => criterion === id && verdict === 'incomplete'),
    );
    const failedBefore = Object.values(baseline.workloads).reduce(
      (total, measured) => total + measured.failedBefore,
      0,
    );
    const verdicts = Object.fromEntries(judgements.map(({ criterion, verdict }) => [criterion, verdict]));
    return rejections.length === 0 && unjudged.length === 0
      ? passed('measure.baseline-holds', { budgets: budgets.status, failedBefore, verdicts })
      : failed('measure.baseline-unsound', {
          rejections: rejections.map((rejection) => ({ ...rejection })),
          unjudged: unjudged.map(({ id }) => id),
        });
  },
};

type Measured = Baseline['workloads'][string];
type Readings = Extract<Measured['repetitions'][number], { readonly readings: unknown }>['readings'];
/** The workload that the reference cannot do. */
const BEYOND = 'publication-160000';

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
    const altered = (change: (measured: Measured) => Measured, workload: string = id): Baseline => ({
      ...sound,
      workloads: { ...sound.workloads, [workload]: change(sound.workloads[workload] as Measured) },
    });
    const withReadings =
      (change: (readings: Readings) => Readings) =>
      ({ repetitions, ...measured }: Measured): Measured => ({
        ...measured,
        repetitions: repetitions.map((repetition) =>
          'readings' in repetition ? { readings: change(repetition.readings) } : repetition,
        ),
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
        baseline: altered(
          withReadings((readings) => readings.map((reading) => ({ ...reading, missing: ['samples'] }))),
        ),
        expected: incomplete,
        fault: 'instrument that failed',
      },
      {
        baseline: altered(withReadings((readings) => readings.slice(1))),
        expected: incomplete,
        fault: 'phase left out',
      },
      {
        baseline: altered(
          withReadings((readings) =>
            readings.map(({ counters: { cpuMs: _cpuMs, ...counters }, ...reading }) => ({ ...reading, counters })),
          ),
        ),
        expected: incomplete,
        fault: 'counter left out',
      },
      {
        baseline: altered(
          (measured) => ({
            ...measured,
            repetitions: measured.repetitions.map(() => ({ failure: 'sandbox.unavailable' })),
          }),
          BEYOND,
        ),
        expected: { code: 'measure.baseline-failed', identity: BEYOND },
        fault: 'failure for another reason than the known one',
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
