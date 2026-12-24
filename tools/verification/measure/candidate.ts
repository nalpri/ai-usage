import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import type { Rejection } from '../checks';
import { concurrently } from '../concurrently';
import type { Implementation } from '../packets/comparisons';
import { VerificationRefusal } from '../refusal';
import { INNER } from '../sandbox/environment';
import { withSandbox } from '../sandbox/sandbox';
import { type Baseline, REPETITIONS, type Repetition } from './baseline';
import { type Budgets, compareReadings, type Judgement, judge } from './judge';
import type { Reading } from './reading';
import { AT, machineWith, prepareMachine, WORKLOADS, type Workload } from './workloads';

/** As long as the reference has, in `campaign.ts`. */
const [PATIENCE_MS, LIFETIME_MS] = [600_000, 1_800_000];

/**
 * They ask a page in the words of the library of the reference, or start its command line by the name of its source.
 * The other workloads talk to the engine alone, whose protocol a candidate shares.
 */
const NEEDS_THE_REFERENCE: ReadonlySet<string> = new Set(['quota-only', 'responsiveness', 'surfaces']);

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
  return WORKLOADS.filter(({ id }) => (requested.length === 0 ? !NEEDS_THE_REFERENCE.has(id) : requested.includes(id)));
};

/**
 * One workload on a machine of its own. `campaign.ts` does the same for the reference, without the libraries that native
 * programs need. It is one of the instruments, so the numbers of the reference would be lost with a change of it.
 */
const runOnce = async (
  { machine, memoryBytes, patienceMs = PATIENCE_MS, run }: Workload,
  { adapter, ...implementation }: Implementation,
  temporaryDirectory: string,
): Promise<readonly Reading[]> => {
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
      return await run(sandbox, options);
    },
  );
};

/** As many runs as the reference has, one at a time unless the workload mostly waits. One that fails is kept as one. */
export const measureCandidate = (
  workload: Workload,
  candidate: Implementation,
  temporaryDirectory: string,
): Promise<Repetition[]> =>
  concurrently(
    Array.from({ length: REPETITIONS }, () => workload),
    workload.isWaiting === true ? REPETITIONS : 1,
    async (each): Promise<Repetition> => {
      try {
        return { readings: await runOnce(each, candidate, temporaryDirectory) };
      } catch (error) {
        if (!(error instanceof VerificationRefusal)) {
          throw error;
        }
        return { failure: error.code };
      }
    },
  );

/** The runs of each workload, by its name. */
export type Measured = Readonly<Record<string, readonly Repetition[]>>;

export interface MeasuredCandidate {
  /** Work it leaves out, or does where no budget of the engine would show it. */
  readonly besideReference: readonly Rejection[];
  readonly judgements: readonly Judgement[];
}

const rejectionsOf = (workload: string, reference: Repetition | undefined, candidate: Repetition): Rejection[] => {
  if ('failure' in candidate) {
    return [{ code: candidate.failure, identity: workload }];
  }
  // One workload is more than the reference can do. Nothing stands beside a candidate that can.
  return reference === undefined || 'failure' in reference
    ? []
    : compareReadings(reference.readings, candidate.readings).map(({ code, identity }) => ({
        code,
        identity: `${workload}/${identity}`,
      }));
};

/** What was measured of a candidate against the budgets, and run by run beside what the reference did. */
export const judgeMeasured = (budgets: Budgets, reference: Baseline, measured: Measured): MeasuredCandidate => {
  const found = Object.entries(measured).flatMap(([id, repetitions]) =>
    repetitions.flatMap((repetition, index) =>
      rejectionsOf(id, reference.workloads[id]?.repetitions[index] as Repetition | undefined, repetition),
    ),
  );
  return {
    besideReference: [...new Map(found.map((each) => [`${each.code} ${each.identity}`, each])).values()],
    judgements: budgets.criteria.flatMap((criterion) => {
      const repetitions = measured[criterion.workload];
      return repetitions === undefined ? [] : [judge(criterion, repetitions)];
    }),
  };
};
