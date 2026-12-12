import { describe, expect, test } from 'bun:test';
import * as Schema from 'effect/Schema';
import {
  buildReportActivityRange,
  defaultReportActivitySelection,
  localDayKeyForTime,
  parseReportActivityRange,
  REPORT_ACTIVITY_RANGE_MAX_DAYS,
  type ReportActivityHour,
  type ReportActivityPeriodDays,
  ReportActivitySelectionSchema,
  reportActivityDayCount,
  reportActivityPeriodDays,
} from './report-activity-range';

// Local wall-clock instants, so every expectation holds in whatever time zone the suite runs.
const localInstant = (year: number, month: number, day: number, hour = 0, minute = 0, ms = 0): string =>
  new Date(year, month - 1, day, hour, minute, 0, ms).toISOString();

const generatedAt = '2026-06-11T12:00:00.000Z';
const generatedTime = Date.parse(generatedAt);
const DAY_MS = 86_400_000;

/** A fixed clock: the UTC day, so the period arithmetic is asserted apart from the process time zone. */
const utcDay = (time: number): string => new Date(time).toISOString().slice(0, 10);

const counted = (day: string, hourOfDay: number, sessions: number, minutesBefore = 600): ReportActivityHour => ({
  day,
  hour: hourOfDay,
  latest: generatedTime - minutesBefore * 60_000,
  sessions,
});

const period = (from: string | null, to: string | null, today = '2026-06-11'): ReportActivityPeriodDays => ({
  from,
  to,
  today,
});

describe('local day keys', () => {
  test('keys an instant by its local calendar day', () => {
    expect(localDayKeyForTime(Date.parse(localInstant(2026, 6, 11, 23, 59, 59_999)))).toBe('2026-06-11');
    expect(localDayKeyForTime(Date.parse(localInstant(2026, 6, 12)))).toBe('2026-06-12');
    expect(() => localDayKeyForTime(Number.NaN)).toThrow();
  });
});

describe('reportActivityPeriodDays', () => {
  test('today is the report day alone', () => {
    expect(reportActivityPeriodDays('today', generatedTime, utcDay)).toEqual({
      from: '2026-06-11',
      to: '2026-06-11',
      today: '2026-06-11',
    });
  });

  test.each([
    ['7d', '2026-06-04'],
    ['30d', '2026-05-12'],
    ['90d', '2026-03-13'],
  ])('%s opens on the local day of the instant that many days before, and stays open', (range, from) => {
    expect(reportActivityPeriodDays(range, generatedTime, utcDay)).toEqual({ from, to: null, today: '2026-06-11' });
  });

  test('a rolling period names its first day with the caller clock, not with calendar subtraction', () => {
    // A clock thirteen hours ahead: the report and the instant thirty days back fall on the next local day.
    const ahead = (time: number): string => utcDay(time + 13 * 3_600_000);
    expect(reportActivityPeriodDays('30d', generatedTime, ahead)).toEqual({
      from: '2026-05-13',
      to: null,
      today: '2026-06-12',
    });
    expect(ahead(generatedTime - 30 * DAY_MS)).toBe('2026-05-13');
  });

  test.each([
    ['all', null, null],
    ['custom', null, null],
    ['2026-01-05..2026-02-01', '2026-01-05', '2026-02-01'],
    ['2026-01-05..', '2026-01-05', null],
    ['..2026-02-01', null, '2026-02-01'],
    ['..', null, null],
  ])('%s bounds what its form names', (range, from, to) => {
    expect(reportActivityPeriodDays(range, generatedTime, utcDay)).toEqual({ from, to, today: '2026-06-11' });
  });

  test.each(['', '14d', '2026-02-30..', '2026-1-5..2026-02-01', 'today..', '2026-01-05'])('refuses %p', (range) => {
    expect(() => reportActivityPeriodDays(range, generatedTime, utcDay)).toThrow('Invalid activity range form.');
  });
});

describe('ReportActivitySelectionSchema', () => {
  const decode = Schema.decodeUnknownSync(ReportActivitySelectionSchema);

  test('accepts the default selection and a filtered one', () => {
    expect(decode(defaultReportActivitySelection)).toEqual(defaultReportActivitySelection);
    expect(
      decode({ harness: ['codex'], machine: ['laptop'], origin: ['human', 'subagent'], range: '2026-01-05..' }),
    ).toEqual({ harness: ['codex'], machine: ['laptop'], origin: ['human', 'subagent'], range: '2026-01-05..' });
  });

  test.each([
    ['an unknown period', { ...defaultReportActivitySelection, range: '14d' }],
    ['an impossible day', { ...defaultReportActivitySelection, range: '2026-02-30..' }],
    ['an unknown origin', { ...defaultReportActivitySelection, origin: ['robot'] }],
    ['too many origins', { ...defaultReportActivitySelection, origin: ['human', 'human', 'human', 'human'] }],
    ['a missing filter', { harness: [], machine: [], range: '30d' }],
  ])('refuses %s', (_label, value) => {
    expect(() => decode(value)).toThrow();
  });
});

describe('buildReportActivityRange', () => {
  test('lays hourly counts onto the period as sparse cells ordered by day then hour', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-11', 9, 5, 45), counted('2026-05-13', 22, 2), counted('2026-05-13', 3, 1)],
      period: period('2026-05-12', null),
      revision: 'revision-1',
    });

    expect(range).toEqual({
      cells: [
        [1, 3, 1],
        [1, 22, 2],
        [30, 9, 5],
      ],
      from: '2026-05-12',
      generatedAt,
      latest: { day: 30, hour: 9, minutesAgo: 45 },
      revision: 'revision-1',
      to: '2026-06-11',
    });
    expect(reportActivityDayCount(range)).toBe(31);
  });

  test('adds the counts a reader reports twice for one hour', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-11', 9, 2), counted('2026-06-11', 9, 3)],
      period: period('2026-06-11', '2026-06-11'),
      revision: 'revision-1',
    });
    expect(range.cells).toEqual([[0, 9, 5]]);
    expect(range.hourBoundaries).toHaveLength(25);
    expect(range.hourBoundaries?.[9]).toBe(new Date(2026, 5, 11, 9).getTime());
    expect(parseReportActivityRange(range)).toEqual(range);
    expect(() => parseReportActivityRange({ ...range, hourBoundaries: [] })).toThrow();
    expect(() => parseReportActivityRange({ ...range, hourBoundaries: range.hourBoundaries?.toReversed() })).toThrow();
  });

  test('answers only the period days when the counts cover a wider scan', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-03', 9, 9, 5), counted('2026-06-08', 9, 1, 90), counted('2026-06-12', 9, 9, 1)],
      period: period('2026-06-04', '2026-06-11'),
      revision: 'revision-1',
    });
    expect(range.cells).toEqual([[4, 9, 1]]);
    expect(range.latest).toEqual({ day: 4, hour: 9, minutesAgo: 90 });
  });

  test('an open end stops on the report day, or on later activity when the store holds some', () => {
    const quiet = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-09', 9, 1)],
      period: period('2026-06-04', null),
      revision: 'revision-1',
    });
    expect([quiet.from, quiet.to]).toEqual(['2026-06-04', '2026-06-11']);

    const ahead = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-12', 1, 1, 0)],
      period: period('2026-06-04', null),
      revision: 'revision-1',
    });
    expect([ahead.from, ahead.to]).toEqual(['2026-06-04', '2026-06-12']);
    expect(ahead.cells).toEqual([[8, 1, 1]]);
  });

  test('an open start begins on the first activity day', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-02-03', 14, 1), counted('2026-06-10', 9, 1)],
      period: period(null, null),
      revision: 'revision-1',
    });
    expect([range.from, range.to]).toEqual(['2026-02-03', '2026-06-11']);
    expect(range.cells[0]).toEqual([0, 14, 1]);
  });

  test('an empty selection is one flat window, not an absent range', () => {
    const everything = buildReportActivityRange({
      generatedAt,
      hours: [],
      period: period(null, null),
      revision: 'revision-1',
    });
    expect(everything).toMatchObject({ cells: [], from: '2026-06-11', latest: null, to: '2026-06-11' });

    const rolling = buildReportActivityRange({
      generatedAt,
      hours: [],
      period: period('2026-05-12', null),
      revision: 'revision-1',
    });
    expect(reportActivityDayCount(rolling)).toBe(31);
  });

  test('a period that ends before it starts answers its last day', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-08', 9, 1), counted('2026-06-01', 9, 1)],
      period: period('2026-06-09', '2026-06-01'),
      revision: 'revision-1',
    });
    expect(range).toMatchObject({ cells: [], from: '2026-06-01', latest: null, to: '2026-06-01' });
  });

  test('a period that starts after the report holds nothing, whatever the reader scanned around it', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-11', 9, 3, 45)],
      period: period('2026-06-12', null),
      revision: 'revision-1',
    });
    expect(range).toMatchObject({ cells: [], from: '2026-06-11', latest: null, to: '2026-06-11' });
  });

  test('keeps the most recent days of a period longer than the bound', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2015-01-01', 9, 4), counted('2026-06-10', 9, 1)],
      period: period(null, null),
      revision: 'revision-1',
    });
    expect(reportActivityDayCount(range)).toBe(REPORT_ACTIVITY_RANGE_MAX_DAYS);
    expect(range.to).toBe('2026-06-11');
    expect(range.cells).toEqual([[REPORT_ACTIVITY_RANGE_MAX_DAYS - 2, 9, 1]]);
  });

  test('the latest session never dates from after the report', () => {
    const range = buildReportActivityRange({
      generatedAt,
      hours: [counted('2026-06-11', 12, 1, -3)],
      period: period('2026-06-11', '2026-06-11'),
      revision: 'revision-1',
    });
    expect(range.latest).toEqual({ day: 0, hour: 12, minutesAgo: 0 });
  });

  test('refuses an invalid count, hour, instant, revision or anchor', () => {
    const base = { generatedAt, hours: [], period: period('2026-06-11', '2026-06-11'), revision: 'revision-1' };
    const withHour = (entry: ReportActivityHour) => () => buildReportActivityRange({ ...base, hours: [entry] });
    expect(withHour(counted('2026-06-11', 9, 0))).toThrow('Invalid activity session count.');
    expect(withHour(counted('2026-06-11', 9, 0.5))).toThrow('Invalid activity session count.');
    expect(withHour(counted('2026-06-11', 24, 1))).toThrow('Invalid activity hour.');
    expect(withHour({ ...counted('2026-06-11', 9, 1), latest: Number.NaN })).toThrow('Invalid activity instant.');
    expect(() => buildReportActivityRange({ ...base, revision: ' bad' })).toThrow();
    expect(() => buildReportActivityRange({ ...base, generatedAt: '2026-06-11' })).toThrow();
  });
});

describe('parseReportActivityRange', () => {
  const valid = buildReportActivityRange({
    generatedAt,
    hours: [counted('2026-06-01', 8, 3), counted('2026-06-01', 17, 1), counted('2026-06-11', 9, 2, 12)],
    period: period('2026-05-12', null),
    revision: 'revision-1',
  });
  const wire = JSON.parse(JSON.stringify(valid)) as Record<string, unknown>;

  test('round-trips a built range', () => {
    expect(parseReportActivityRange(wire)).toEqual(valid);
  });

  test('accepts a window of the longest bound and an empty one', () => {
    expect(parseReportActivityRange({ ...wire, cells: [], from: '2021-06-08', latest: null }).cells).toEqual([]);
  });

  test.each([
    ['an extra key', { ...wire, extra: true }],
    ['a missing key', { ...wire, revision: undefined }],
    ['a window that ends before it starts', { ...wire, from: '2026-06-12' }],
    ['a window longer than the bound', { ...wire, from: '2021-06-07' }],
    ['a cell outside the window', { ...wire, cells: [[31, 0, 1]] }],
    ['an hour outside the day', { ...wire, cells: [[0, 24, 1]] }],
    ['a zero count', { ...wire, cells: [[0, 1, 0]] }],
    ['a fractional count', { ...wire, cells: [[0, 1, 1.5]] }],
    [
      'an hour answered twice',
      {
        ...wire,
        cells: [
          [0, 1, 1],
          [0, 1, 1],
        ],
      },
    ],
    [
      'cells out of order',
      {
        ...wire,
        cells: [
          [3, 1, 1],
          [2, 5, 1],
        ],
      },
    ],
    ['a cell with a fourth value', { ...wire, cells: [[0, 1, 1, 1]] }],
    ['a latest session outside the window', { ...wire, latest: { day: 31, hour: 0, minutesAgo: 0 } }],
    ['a latest session with an extra key', { ...wire, latest: { day: 0, hour: 0, minutesAgo: 0, x: 1 } }],
    ['a negative age', { ...wire, latest: { day: 0, hour: 0, minutesAgo: -1 } }],
    ['a non-canonical generatedAt', { ...wire, generatedAt: 'yesterday' }],
    ['an invalid revision', { ...wire, revision: '' }],
    ['an impossible date', { ...wire, from: '2026-02-30' }],
    ['a non-record', []],
  ])('refuses %s', (_label, value) => {
    expect(() => parseReportActivityRange(value)).toThrow();
  });
});
