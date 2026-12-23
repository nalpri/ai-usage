import path from 'node:path';
import { Schema } from 'effect';
import type { Rejection } from '../checks';
import { readRecordFile } from '../decode';
import { medianOf } from './answers';
import { type Baseline, REPETITIONS, type Repetition } from './baseline';
import { type Counter, INSTRUMENTS, type Reading } from './reading';

export const BUDGETS_PATH = path.join(import.meta.dir, 'budgets.json');
/** What children may add to a group beyond what they add in the reference: about one more small process. */
const CHILDREN_TOLERANCE_BYTES = 32 * 1024 * 1024;

const COUNTERS = [...Object.values(INSTRUMENTS).flat(), 'wallMs'] as const;

const Criterion = Schema.Struct({
  atMost: Schema.Number,
  counter: Schema.Literals(COUNTERS),
  id: Schema.String,
  phase: Schema.String,
  /** The plan proposed it, or the measured reference suggests it. */
  source: Schema.Literals(['measured', 'plan 163']),
  workload: Schema.String,
});

const Budgets = Schema.Struct({
  criteria: Schema.Array(Criterion),
  /** They bind nobody before the operator froze them. */
  status: Schema.Literals(['frozen', 'provisional']),
  version: Schema.Literal(1),
});

export type Criterion = typeof Criterion.Type;
export type Budgets = typeof Budgets.Type;

export const loadBudgets = (file: string = BUDGETS_PATH): Promise<Budgets> =>
  readRecordFile(Budgets, file, 'measure.invalid-budgets', 'The performance budgets');

export interface Spread {
  readonly max: number;
  readonly median: number;
  readonly min: number;
}

export type Judgement =
  | { readonly criterion: string; readonly reason: string; readonly verdict: 'incomplete' }
  | { readonly criterion: string; readonly spread: Spread; readonly verdict: 'exceeded' | 'met' };

const spreadOf = (values: readonly number[]): Spread => ({
  max: Math.max(...values),
  median: medianOf(values),
  min: Math.min(...values),
});

const readingIn = (repetition: Repetition, phase: string): Reading | undefined =>
  'readings' in repetition ? repetition.readings.find((reading) => reading.phase === phase) : undefined;

/** One value of every run, or the first reason why that cannot be had. A run that failed did not use little. */
export const valuesOf = (
  repetitions: readonly Repetition[],
  phase: string,
  counter: Counter,
): readonly number[] | string => {
  if (repetitions.length < REPETITIONS) {
    return `${repetitions.length} runs of ${REPETITIONS}`;
  }
  const failed = repetitions.find((repetition) => 'failure' in repetition);
  if (failed !== undefined && 'failure' in failed) {
    return `a run failed: ${failed.failure}`;
  }
  const values = repetitions.map((repetition) => readingIn(repetition, phase)?.counters[counter]);
  return values.every((value) => value !== undefined) ? values : `${counter} is missing in a run`;
};

/** The worst run decides, not the typical one. */
export const judge = (criterion: Criterion, repetitions: readonly Repetition[]): Judgement => {
  const values = valuesOf(repetitions, criterion.phase, criterion.counter);
  if (typeof values === 'string') {
    return { criterion: criterion.id, reason: values, verdict: 'incomplete' };
  }
  const spread = spreadOf(values);
  return { criterion: criterion.id, spread, verdict: spread.max <= criterion.atMost ? 'met' : 'exceeded' };
};

/** Every criterion against what was measured. A workload nobody ran has no runs. */
export const judgeBaseline = ({ criteria }: Budgets, { workloads }: Baseline): readonly Judgement[] =>
  criteria.map((criterion) =>
    judge(criterion, (workloads[criterion.workload]?.repetitions ?? []) as readonly Repetition[]),
  );

const addedByChildren = ({ counters }: Reading): number =>
  (counters.groupResidentPeakBytes ?? 0) - (counters.residentPeakBytes ?? 0);

/**
 * What a candidate does that no budget of its own process would show: memory it moved into children, and reports it
 * writes where the reference writes none. An instrument that failed is a rejection too, since it may hide either.
 */
export const compareReadings = (reference: readonly Reading[], candidate: readonly Reading[]): Rejection[] =>
  reference.flatMap((expected): Rejection[] => {
    const { phase } = expected;
    const observed = candidate.find((reading) => reading.phase === phase);
    const missing = observed === undefined ? Object.keys(INSTRUMENTS) : observed.missing;
    if (observed === undefined || missing.length > 0) {
      return [{ code: 'measure.incomplete', identity: phase }];
    }
    const heavier = addedByChildren(observed) - addedByChildren(expected) > CHILDREN_TOLERANCE_BYTES;
    const more = (observed.counters.publications ?? 0) > (expected.counters.publications ?? 0);
    return [
      ...(heavier ? [{ code: 'measure.heavier-children', identity: phase }] : []),
      ...(more ? [{ code: 'measure.more-publications', identity: phase }] : []),
    ];
  });
