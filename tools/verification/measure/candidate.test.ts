import { describe, expect, test } from 'bun:test';
import type { Baseline, Repetition } from './baseline';
import { judgeMeasured, workloadsForCandidate } from './candidate';
import type { Budgets } from './judge';
import type { Counters } from './reading';

const run = (counters: Counters): Repetition => ({
  readings: [
    { counters: { publications: 1, sourceRuns: 3, unsuccessfulRuns: 0, ...counters }, missing: [], phase: 'start' },
  ],
});
const five = (repetition: Repetition): Repetition[] => Array.from({ length: 5 }, () => repetition);

const REFERENCE: Baseline = {
  host: { architecture: 'x64', cores: 1, kernel: '6', memoryGiB: 1 },
  instrumentsSha256: '0',
  referenceCommit: '0',
  runtime: 'bun 1',
  version: 1,
  workloads: {
    incremental: {
      failedBefore: 0,
      fixtureSha256: '0',
      measuredOn: '2026-07-15',
      repetitions: five(run({ residentPeakBytes: 100 })) as Baseline['workloads'][string]['repetitions'],
    },
  },
};
const criterion = (id: string, workload: string): Budgets['criteria'][number] => ({
  atMost: 10,
  counter: 'residentPeakBytes',
  id,
  phase: 'start',
  source: 'plan 163',
  workload,
});
const BUDGETS: Budgets = {
  criteria: [criterion('memory', 'incremental'), criterion('memory-of-another', 'resident')],
  status: 'provisional',
  version: 1,
};

describe('what was measured of a candidate', () => {
  test('is held to the budgets of the workloads that ran, not to the numbers of the reference', () => {
    const { besideReference, judgements } = judgeMeasured(BUDGETS, REFERENCE, {
      incremental: five(run({ residentPeakBytes: 11 })),
    });
    expect(besideReference).toEqual([]);
    expect(judgements.map(({ criterion: id, verdict }) => [id, verdict])).toEqual([['memory', 'exceeded']]);
  });

  test('does not look cheap for work that was left out, or for a run that failed', () => {
    const [first, ...others] = five(run({ residentPeakBytes: 1 }));
    const idle = run({ residentPeakBytes: 1, sourceRuns: 0 });
    expect(
      judgeMeasured(BUDGETS, REFERENCE, { incremental: [idle, idle, ...others.slice(1)] }).besideReference,
    ).toEqual([{ code: 'measure.less-work', identity: 'incremental/start' }]);
    const failed = judgeMeasured(BUDGETS, REFERENCE, {
      incremental: [first as Repetition, { failure: 'measure.stopped' }],
    });
    expect(failed.besideReference).toEqual([{ code: 'measure.stopped', identity: 'incremental' }]);
    expect(failed.judgements.map(({ verdict }) => verdict)).toEqual(['incomplete']);
  });
});

test('a candidate is asked nothing that only the reference understands', () => {
  expect(workloadsForCandidate(['incremental']).map(({ id }) => id)).toEqual(['incremental']);
  expect(workloadsForCandidate([]).map(({ id }) => id)).not.toContain('surfaces');
  expect(() => workloadsForCandidate(['surfaces'])).toThrow('only the reference understands');
  expect(() => workloadsForCandidate(['nothing'])).toThrow('no workload nothing');
});
