import { describe, expect, test } from 'bun:test';
import { assessSchedule, rejectSchedule } from './schedule';

const MINUTE = 60_000;
const CADENCE = 5 * MINUTE;

const minutes = (...values: readonly number[]): number[] => values.map((value) => value * MINUTE);
const during = (toMinute: number, attempts: readonly number[]) => ({
  attempts,
  cadenceMs: CADENCE,
  fromMs: 0,
  toMs: toMinute * MINUTE,
});

describe('a schedule of polls', () => {
  test('shows nothing when every poll comes in time', () => {
    const schedule = assessSchedule(during(20, minutes(0.1, 5.2, 10.3, 15.4)));
    expect(schedule).toMatchObject({ absent: [], attempts: 4, early: [], late: [] });
    expect(rejectSchedule(schedule, CADENCE)).toEqual([]);
  });

  test('tells a late poll from one that never came', () => {
    const schedule = assessSchedule(during(24, minutes(0, 7, 12, 22)));
    expect(schedule.late.map(({ fromMs, toMs }) => [fromMs, toMs])).toEqual([[0, 7 * MINUTE]]);
    expect(schedule.absent.map(({ absent, fromMs }) => [fromMs, absent])).toEqual([[12 * MINUTE, 1]]);
    expect(rejectSchedule(schedule, CADENCE)).toEqual([{ code: 'schedule.poll-absent' }]);
  });

  test('misses the polls before the first and after the last', () => {
    expect(assessSchedule(during(30, minutes(11, 16))).absent.map(({ absent }) => absent)).toEqual([1, 2]);
    expect(assessSchedule(during(30, [])).absent.map(({ absent }) => absent)).toEqual([5]);
  });

  test('rejects more than three cadences without a poll', () => {
    const schedule = assessSchedule(during(40, minutes(1, 6, 22, 27, 32, 37)));
    expect(schedule.longestAwakeMs).toBe(16 * MINUTE);
    expect(rejectSchedule(schedule, CADENCE)).toEqual([
      { code: 'schedule.poll-absent' },
      { code: 'schedule.gap-too-long' },
    ]);
  });

  test('rejects a source that is asked all the time', () => {
    expect(rejectSchedule(assessSchedule(during(10, minutes(0, 1, 5, 10))), CADENCE)).toEqual([
      { code: 'schedule.poll-early' },
    ]);
  });

  test('sets a time apart in which no poll could be expected, and says how long it took to recover', () => {
    const asleep = { fromMs: 6 * MINUTE, reason: 'asleep', toMs: 66 * MINUTE } as const;
    const schedule = assessSchedule({ ...during(71, minutes(0, 5, 67)), exemptions: [asleep] });
    expect(rejectSchedule(schedule, CADENCE)).toEqual([]);
    expect(schedule.exempt).toEqual([{ ...asleep, attempts: 0, recoveredAfterMs: MINUTE }]);
  });

  test('says that nothing came after an exemption', () => {
    const stopped = { fromMs: 6 * MINUTE, reason: 'stopped', toMs: 10 * MINUTE } as const;
    const { exempt } = assessSchedule({ ...during(11, minutes(0, 5)), exemptions: [stopped] });
    expect(exempt).toEqual([{ ...stopped, attempts: 0, recoveredAfterMs: null }]);
  });
});
