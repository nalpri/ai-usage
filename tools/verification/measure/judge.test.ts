import { describe, expect, test } from 'bun:test';
import type { Repetition } from './baseline';
import { type Criterion, compareReadings, judge } from './judge';
import { type Counters, type Reading, readingOf } from './reading';

const MEBIBYTE = 1024 * 1024;

const reading = (counters: Counters, missing: Reading['missing'] = []): Reading => ({
  counters,
  missing,
  phase: 'start',
});
const runs = (...peaks: readonly number[]): Repetition[] =>
  peaks.map((residentPeakBytes) => ({ readings: [reading({ residentPeakBytes })] }));

const AT_MOST_TEN: Criterion = {
  atMost: 10,
  counter: 'residentPeakBytes',
  id: 'peak',
  phase: 'start',
  source: 'plan 163',
  workload: 'any',
};

describe('a budget', () => {
  test('is decided by the worst run', () => {
    expect(judge(AT_MOST_TEN, runs(1, 2, 10, 3, 4))).toEqual({
      criterion: 'peak',
      spread: { max: 10, median: 3, min: 1 },
      verdict: 'met',
    });
    expect(judge(AT_MOST_TEN, runs(1, 2, 11, 3, 4)).verdict).toBe('exceeded');
  });

  test('is not decided by runs that are too few, failed or incomplete', () => {
    const five = runs(1, 1, 1, 1, 1);
    expect(judge(AT_MOST_TEN, five.slice(1)).verdict).toBe('incomplete');
    expect(judge(AT_MOST_TEN, [...five.slice(1), { failure: 'measure.run-failed' }]).verdict).toBe('incomplete');
    expect(judge(AT_MOST_TEN, [...five, { readings: [reading({}, ['kernel'])] }]).verdict).toBe('incomplete');
    expect(judge({ ...AT_MOST_TEN, phase: 'never' }, five).verdict).toBe('incomplete');
  });
});

describe('a candidate beside the reference', () => {
  const reference = [
    reading({ descendantsResidentPeakBytes: 30 * MEBIBYTE, publications: 1, sourceRuns: 3, unsuccessfulRuns: 1 }),
  ];
  const against = (counters: Counters, missing: Reading['missing'] = []) =>
    compareReadings(reference, [reading({ unsuccessfulRuns: 1, ...counters }, missing)]).map(({ code }) => code);

  test('may use less', () => {
    expect(against({ descendantsResidentPeakBytes: 0, publications: 0, sourceRuns: 3 })).toEqual([]);
  });

  test('may not hide in its children what it saves itself', () => {
    expect(against({ descendantsResidentPeakBytes: 70 * MEBIBYTE, publications: 1, sourceRuns: 3 })).toEqual([
      'measure.heavier-children',
    ]);
  });

  test('may not write more reports', () => {
    expect(against({ descendantsResidentPeakBytes: 0, publications: 2, sourceRuns: 3 })).toEqual([
      'measure.more-publications',
    ]);
  });

  test('may not look cheap by leaving work out', () => {
    expect(against({ descendantsResidentPeakBytes: 0, publications: 0, sourceRuns: 0 })).toEqual(['measure.less-work']);
    expect(against({ descendantsResidentPeakBytes: 0, publications: 0, sourceRuns: 3, unsuccessfulRuns: 3 })).toEqual([
      'measure.failed-work',
    ]);
  });

  test('is not judged by what an instrument missed', () => {
    expect(against({ publications: 1 }, ['samples'])).toEqual(['measure.incomplete']);
    expect(compareReadings(reference, [])).toEqual([{ code: 'measure.incomplete', identity: 'start' }]);
    expect(against({ descendantsResidentPeakBytes: 0, publications: 1 })).toEqual(['measure.incomplete']);
    expect(compareReadings([reading({}, ['samples'])], reference)).toEqual([
      { code: 'measure.incomplete', identity: 'start' },
    ]);
  });
});

test('an instrument that failed leaves its counters out instead of at zero', () => {
  expect(readingOf('start', 5, { events: { publications: 1 }, kernel: 'failed' })).toEqual({
    counters: { publications: 1, wallMs: 5 },
    missing: ['kernel'],
    phase: 'start',
  });
});
