import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import type { Rejection } from '../checks';
import { concurrently } from '../concurrently';
import type { Implementation } from '../packets/comparisons';
import { VerificationRefusal } from '../refusal';
import { overheard } from '../replay/confidential';
import { INNER } from '../sandbox/environment';
import { withSandbox } from '../sandbox/sandbox';
import { type Baseline, REPETITIONS, type Repetition } from './baseline';
import { type Budgets, compareReadings, type Judgement, judge } from './judge';
import type { Reading } from './reading';
import { readTimeline, type SourceRun, SUCCESS } from './timeline';
import { AT, machineWith, prepareMachine, WORKLOADS, type Workload } from './workloads';

/** As long as the reference has, in `campaign.ts`. */
const [PATIENCE_MS, LIFETIME_MS] = [600_000, 1_800_000];

/**
 * They ask a page in the words of the library of the reference, or start its command line by the name of its source.
 * The other workloads talk to the engine alone, whose protocol a candidate shares.
 */
const NEEDS_THE_REFERENCE: ReadonlySet<string> = new Set(['quota-only', 'responsiveness', 'surfaces']);

/** One is more than the reference can do. An engine that does nothing there would look as good as one that can. */
const hasReference = ({ failsWith }: Workload): boolean => failsWith === undefined;

/** The workloads to run on a candidate: those that are named, or every one that can be. */
export const workloadsForCandidate = (requested: readonly string[]): readonly Workload[] => {
  const unknown = requested.find((id) => !WORKLOADS.some((workload) => workload.id === id));
  if (unknown !== undefined) {
    throw new VerificationRefusal('measure.unknown-workload', `There is no workload ${unknown}.`);
  }
  const impossible = requested.find((id) => NEEDS_THE_REFERENCE.has(id));
  if (impossible !== undefined) {
    throw new VerificationRefusal(
      'measure.not-for-a-candidate',
      `The workload ${impossible} asks a page or the command line in a way that only the reference understands.`,
    );
  }
  const named = WORKLOADS.filter(({ id }) =>
    requested.length === 0 ? !NEEDS_THE_REFERENCE.has(id) : requested.includes(id),
  );
  const alone = named.find((workload) => !hasReference(workload));
  if (alone !== undefined && requested.length > 0) {
    throw new VerificationRefusal(
      'measure.nothing-to-compare-with',
      `The reference never finishes the workload ${alone.id}, so that nothing says what a candidate has to do in it.`,
    );
  }
  return named.filter(hasReference);
};

/** How often each source ended in each way, by its name. By the account the engine gives of itself. */
type RunsOfSources = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** One run of a workload, or why there is none. */
export type MeasuredRun =
  | { readonly failure: string }
  | { readonly readings: readonly Reading[]; readonly sources: RunsOfSources };

const countBySource = (runs: readonly SourceRun[]): RunsOfSources => {
  const counts: Record<string, Record<string, number>> = {};
  for (const { id, outcome } of runs) {
    const ofSource = counts[id] ?? {};
    counts[id] = { ...ofSource, [outcome]: (ofSource[outcome] ?? 0) + 1 };
  }
  return counts;
};

/**
 * One workload on a machine of its own. `campaign.ts` does the same for the reference, without the libraries that native
 * programs need. It is one of the instruments, so the numbers of the reference would be lost with a change of it.
 */
const runOnce = async (
  { machine, memoryBytes, patienceMs = PATIENCE_MS, run }: Workload,
  { adapter, ...implementation }: Implementation,
  temporaryDirectory: string,
): Promise<MeasuredRun> => {
  const options = { adapter, clock: { at: AT, mode: 'advancing' }, patienceMs } as const;
  const { home, product } = adapter.places;
  return await withSandbox(
    {
      ...implementation,
      fixture: machineWith(machine, path.posix.relative(INNER.work, home)),
      layout: { home, product },
      limits: { lifetimeMs: LIFETIME_MS, memoryBytes },
      root: path.join(await mkdtemp(path.join(temporaryDirectory, 'run-')), 'sandbox'),
    },
    async (sandbox) => {
      await prepareMachine(sandbox, options, machine);
      const runs: SourceRun[] = [];
      // The readings tell how many runs there were and not of what, and those of the reference are kept as they are.
      const heard = overheard(sandbox, ({ ending, exitCode, stdout }, { command }) => {
        const isWhole = ending === 'exited' && exitCode === 0;
        if (isWhole && command.some((part) => part.endsWith('/watch-engine.ts'))) {
          runs.push(...readTimeline(stdout).runs);
        }
      });
      const readings = await run(heard, options);
      return { readings, sources: countBySource(runs) };
    },
  );
};

export interface MeasuredWorkload {
  /** Only for what its sources did, which the recorded runs do not say. Its numbers are the recorded ones. */
  readonly reference: MeasuredRun;
  readonly repetitions: readonly MeasuredRun[];
}

/**
 * As many runs of the candidate as the reference has, and one of the reference: one at a time, unless the workload
 * mostly waits. One that fails is kept as one.
 */
export const measureCandidate = async (
  workload: Workload,
  { candidate, reference }: { readonly candidate: Implementation; readonly reference: Implementation },
  temporaryDirectory: string,
): Promise<MeasuredWorkload> => {
  const implementations = [reference, ...Array.from({ length: REPETITIONS }, () => candidate)];
  const [ofReference, ...repetitions] = await concurrently(
    implementations,
    workload.isWaiting === true ? implementations.length : 1,
    async (implementation): Promise<MeasuredRun> => {
      try {
        return await runOnce(workload, implementation, temporaryDirectory);
      } catch (error) {
        if (!(error instanceof VerificationRefusal)) {
          throw error;
        }
        return { failure: error.code };
      }
    },
  );
  return { reference: ofReference as MeasuredRun, repetitions };
};

/** The runs of each workload, by its name. */
export type Measured = Readonly<Record<string, MeasuredWorkload>>;

export interface MeasuredCandidate {
  /** Work it leaves out, or does where no budget of the engine would show it. */
  readonly besideReference: readonly Rejection[];
  readonly judgements: readonly Judgement[];
}

/** Reports that something else than a quota made necessary. Whether a quota alone is worth one, a port may decide. */
const ownPublications = ({ counters: { publications = 0, quotaPublications = 0 } }: Reading): number =>
  publications - quotaPublications;

const fewerPublications = (reference: readonly Reading[], candidate: readonly Reading[]): Rejection[] =>
  reference.flatMap((expected) => {
    const observed = candidate.find(({ phase }) => phase === expected.phase);
    return observed !== undefined && ownPublications(observed) < ownPublications(expected)
      ? [{ code: 'measure.fewer-publications', identity: expected.phase }]
      : [];
  });

/** A run with warnings did its work. One that failed, was skipped or ran out of time did not. */
const WITH_WARNINGS = 'warning';

/** A source that ran less often than in the reference, or ended as well less often, whatever ran in its place. */
const lessOfSources = (reference: RunsOfSources, candidate: RunsOfSources): Rejection[] =>
  Object.entries(reference).flatMap(([source, expected]) => {
    const observed = candidate[source] ?? {};
    const isFewer = (outcomes: readonly string[]): boolean => {
      const [here = 0, there = 0] = [observed, expected].map((counts) =>
        outcomes.reduce((sum, outcome) => sum + (counts[outcome] ?? 0), 0),
      );
      return here < there;
    };
    if (isFewer([...new Set([observed, expected].flatMap(Object.keys))])) {
      return [{ code: 'measure.less-work', identity: source }];
    }
    return isFewer([SUCCESS]) || isFewer([SUCCESS, WITH_WARNINGS])
      ? [{ code: 'measure.failed-work', identity: source }]
      : [];
  });

/** Whether the events of its engine were all read, and tell of any run. Otherwise nothing would be held against it. */
const tellsItsSources = (run: MeasuredRun): run is Extract<MeasuredRun, { readonly sources: unknown }> =>
  'sources' in run && Object.keys(run.sources).length > 0 && run.readings.every(({ missing }) => missing.length === 0);

const rejectionsOf = (
  recorded: Repetition | undefined,
  reference: MeasuredRun,
  candidate: MeasuredRun,
): Rejection[] => {
  if ('failure' in candidate) {
    return [{ code: candidate.failure }];
  }
  if (recorded === undefined || 'failure' in recorded || !tellsItsSources(reference)) {
    return [{ code: 'measure.nothing-to-compare-with' }];
  }
  return [
    ...compareReadings(recorded.readings, candidate.readings),
    ...fewerPublications(recorded.readings, candidate.readings),
    ...lessOfSources(reference.sources, candidate.sources),
  ];
};

/** What was measured of a candidate against the budgets, and run by run beside what the reference did. */
export const judgeMeasured = (budgets: Budgets, baseline: Baseline, measured: Measured): MeasuredCandidate => {
  const found = Object.entries(measured).flatMap(([id, { reference, repetitions }]) =>
    repetitions.flatMap((repetition, index) => {
      const recorded = baseline.workloads[id]?.repetitions[index] as Repetition | undefined;
      return rejectionsOf(recorded, reference, repetition).map(({ code, identity }) => ({
        code,
        identity: identity === undefined ? id : `${id}/${identity}`,
      }));
    }),
  );
  return {
    besideReference: [...new Map(found.map((each) => [`${each.code} ${each.identity}`, each])).values()],
    judgements: budgets.criteria.flatMap((criterion) => {
      const ofWorkload = measured[criterion.workload];
      return ofWorkload === undefined ? [] : [judge(criterion, ofWorkload.repetitions)];
    }),
  };
};
