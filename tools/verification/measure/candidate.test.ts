import { describe, expect, test } from 'bun:test';
import type { Baseline } from './baseline';
import { judgeMeasured, type MeasuredRun, type MeasuredWorkload, workloadsForCandidate } from './candidate';
import type { Budgets } from './judge';
import type { Counters } from './reading';

const SOURCES = { 'claude.sessions': { warning: 1 }, 'opencode.sessions': { success: 2 } };
const DONE: Counters = { publications: 2, quotaPublications: 1, sourceRuns: 3, unsuccessfulRuns: 1 };

type Ran = Extract<MeasuredRun, { readonly readings: unknown }>;
const run = (counters: Counters, sources: Ran['sources'] = SOURCES): Ran => ({
  readings: [{ counters: { ...DONE, ...counters }, missing: [], phase: 'start' }],
  sources,
});
const five = <Run>(repetition: Run): Run[] => Array.from({ length: 5 }, () => repetition);
/** Beside a run of the reference that did all it has to. */
const beside = (...repetitions: readonly MeasuredRun[]): MeasuredWorkload => ({ reference: run({}), repetitions });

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

const besideReference = (...repetitions: readonly MeasuredRun[]) =>
  judgeMeasured(BUDGETS, REFERENCE, { incremental: beside(...repetitions) }).besideReference;

describe('what was measured of a candidate', () => {
  test('is held to the budgets of the workloads that ran, not to the numbers of the reference', () => {
    const measured = { incremental: beside(...five(run({ residentPeakBytes: 11 }))) };
    const judged = judgeMeasured(BUDGETS, REFERENCE, measured);
    expect(judged.besideReference).toEqual([]);
    expect(judged.judgements.map(({ criterion: id, verdict }) => [id, verdict])).toEqual([['memory', 'exceeded']]);
  });

  test('does not look cheap for work that was left out', () => {
    const idle = run({ sourceRuns: 0, unsuccessfulRuns: 0 }, {});
    expect(besideReference(run({}), idle, idle)).toEqual([
      { code: 'measure.less-work', identity: 'incremental/start' },
      { code: 'measure.less-work', identity: 'incremental/claude.sessions' },
      { code: 'measure.less-work', identity: 'incremental/opencode.sessions' },
    ]);
    // As many runs, and as many without success, but of something else.
    const others = { 'claude.sessions': { warning: 1 }, 'codex.sessions': { success: 2 } };
    expect(besideReference(run({}, others))).toEqual([
      { code: 'measure.less-work', identity: 'incremental/opencode.sessions' },
    ]);
  });

  test('does not look cheap for work that was given up', () => {
    const endingIn = (outcomes: Readonly<Record<string, number>>) =>
      besideReference(run({}, { ...SOURCES, 'claude.sessions': outcomes }));
    for (const outcome of ['failed', 'skipped', 'timed-out']) {
      expect(endingIn({ [outcome]: 1 })).toEqual([
        { code: 'measure.failed-work', identity: 'incremental/claude.sessions' },
      ]);
    }
    expect(endingIn({ success: 1 })).toEqual([]);
    expect(endingIn({ failed: 1, warning: 1 })).toEqual([]);
    expect(besideReference(run({}, { ...SOURCES, 'opencode.sessions': { success: 1, warning: 1 } }))).toEqual([
      { code: 'measure.failed-work', identity: 'incremental/opencode.sessions' },
    ]);
  });

  test('publishes as often as its Sessions make necessary, and need not for a quota', () => {
    expect(besideReference(run({ publications: 1, quotaPublications: 0 }))).toEqual([]);
    expect(besideReference(run({ publications: 1 }))).toEqual([
      { code: 'measure.fewer-publications', identity: 'incremental/start' },
    ]);
    expect(besideReference(run({ publications: 3 }))).toEqual([
      { code: 'measure.more-publications', identity: 'incremental/start' },
    ]);
  });

  test('is not whole with a run that failed, on either side', () => {
    const failed = { failure: 'measure.stopped' };
    const { besideReference: found, judgements } = judgeMeasured(BUDGETS, REFERENCE, {
      incremental: beside(run({}), failed),
    });
    expect(found).toEqual([{ code: 'measure.stopped', identity: 'incremental' }]);
    expect(judgements.map(({ verdict }) => verdict)).toEqual(['incomplete']);
    const alone = [{ code: 'measure.nothing-to-compare-with', identity: 'incremental' }];
    for (const reference of [failed, run({}, {})]) {
      const measured = { incremental: { reference, repetitions: [run({})] } };
      expect(judgeMeasured(BUDGETS, REFERENCE, measured).besideReference).toEqual(alone);
    }
    expect(
      judgeMeasured(BUDGETS, { ...REFERENCE, workloads: {} }, { incremental: beside(run({})) }).besideReference,
    ).toEqual(alone);
  });
});

test('a candidate is asked nothing that only the reference understands, or that it never does', () => {
  expect(workloadsForCandidate(['incremental']).map(({ id }) => id)).toEqual(['incremental']);
  const every = workloadsForCandidate([]).map(({ id }) => id);
  expect(every).toContain('publication-50000');
  expect(every).not.toContain('publication-160000');
  expect(every).not.toContain('surfaces');
  expect(() => workloadsForCandidate(['publication-160000'])).toThrow('never finishes');
  expect(() => workloadsForCandidate(['surfaces'])).toThrow('only the reference understands');
  expect(() => workloadsForCandidate(['nothing'])).toThrow('no workload nothing');
});
