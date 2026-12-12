import { describe, expect, test } from 'bun:test';
import {
  buildReportActivityRange,
  localDayKeyForTime,
  parseReportActivityRange,
  reportActivityWindow,
} from './report-activity-range';

// Local wall-clock instants, so every expectation holds in whatever time zone the suite runs.
const localInstant = (year: number, month: number, day: number, hour = 0, minute = 0, ms = 0): string =>
  new Date(year, month - 1, day, hour, minute, 0, ms).toISOString();

describe('report activity window', () => {
  test('spans thirty consecutive calendar days ending on the named day', () => {
    const window = reportActivityWindow('2026-06-11');

    expect(window.to).toBe('2026-06-11');
    expect(window.from).toBe('2026-05-13');
    expect(window.dates).toHaveLength(30);
    expect(window.dates[0]).toBe('2026-05-13');
    expect(window.dates.at(-1)).toBe('2026-06-11');
  });

  test('crosses month, year and leap-day boundaries by calendar arithmetic', () => {
    expect(reportActivityWindow('2028-01-15').from).toBe('2027-12-17');
    expect(reportActivityWindow('2028-03-01').dates).toContain('2028-02-29');
    expect(reportActivityWindow('2027-03-01').dates).not.toContain('2027-02-29');
    expect(reportActivityWindow('2026-03-30').dates).toContain('2026-03-29');
  });

  test('refuses an impossible day', () => {
    expect(() => reportActivityWindow('2026-02-30')).toThrow('Invalid activity day.');
    expect(() => reportActivityWindow('20260611')).toThrow('Invalid activity day.');
  });

  test('keys an instant by its local calendar day', () => {
    expect(localDayKeyForTime(Date.parse(localInstant(2026, 6, 11, 23, 59, 59_999)))).toBe('2026-06-11');
    expect(localDayKeyForTime(Date.parse(localInstant(2026, 6, 12)))).toBe('2026-06-12');
    expect(() => localDayKeyForTime(Number.NaN)).toThrow();
  });
});

describe('buildReportActivityRange', () => {
  const generatedAt = '2026-06-11T12:00:00.000Z';

  test('lays counts onto a dense window with zero days', () => {
    const range = buildReportActivityRange({
      generatedAt,
      revision: 'revision-1',
      sessionsByDay: new Map([
        ['2026-05-13', 2],
        ['2026-06-11', 5],
      ]),
      to: '2026-06-11',
    });

    expect(range).toMatchObject({ from: '2026-05-13', generatedAt, revision: 'revision-1', to: '2026-06-11' });
    expect(range.days).toHaveLength(30);
    expect(range.days[0]).toEqual({ date: '2026-05-13', sessions: 2 });
    expect(range.days[1]).toEqual({ date: '2026-05-14', sessions: 0 });
    expect(range.days.at(-1)).toEqual({ date: '2026-06-11', sessions: 5 });
    expect(range.days.reduce((total, day) => total + day.sessions, 0)).toBe(7);
  });

  test('answers only the window days when the counts cover a wider scan', () => {
    const range = buildReportActivityRange({
      generatedAt,
      revision: 'revision-1',
      sessionsByDay: new Map([
        ['2026-05-12', 9],
        ['2026-06-11', 1],
        ['2026-06-12', 9],
      ]),
      to: '2026-06-11',
    });
    expect(range.days.reduce((total, day) => total + day.sessions, 0)).toBe(1);
  });

  test('an empty history is thirty zero days, not an absent range', () => {
    const range = buildReportActivityRange({
      generatedAt,
      revision: 'revision-1',
      sessionsByDay: new Map(),
      to: '2026-06-11',
    });
    expect(range.days).toHaveLength(30);
    expect(range.days.every(({ sessions }) => sessions === 0)).toBe(true);
  });

  test('accepts a neighbouring local day of generatedAt and refuses a farther one', () => {
    for (const to of ['2026-06-10', '2026-06-12']) {
      expect(buildReportActivityRange({ generatedAt, revision: 'r', sessionsByDay: new Map(), to }).to).toBe(to);
    }
    expect(() =>
      buildReportActivityRange({ generatedAt, revision: 'r', sessionsByDay: new Map(), to: '2026-06-13' }),
    ).toThrow('is not a local day of');
  });

  test('refuses an invalid count, revision or anchor', () => {
    const base = { generatedAt, revision: 'revision-1', sessionsByDay: new Map<string, number>(), to: '2026-06-11' };
    expect(() => buildReportActivityRange({ ...base, sessionsByDay: new Map([['2026-06-11', -1]]) })).toThrow(
      'Invalid activity session count.',
    );
    expect(() => buildReportActivityRange({ ...base, sessionsByDay: new Map([['2026-06-11', 0.5]]) })).toThrow(
      'Invalid activity session count.',
    );
    expect(() => buildReportActivityRange({ ...base, revision: ' bad' })).toThrow();
    expect(() => buildReportActivityRange({ ...base, generatedAt: '2026-06-11' })).toThrow();
  });
});

describe('parseReportActivityRange', () => {
  const valid = buildReportActivityRange({
    generatedAt: '2026-06-11T12:00:00.000Z',
    revision: 'revision-1',
    sessionsByDay: new Map([['2026-06-01', 3]]),
    to: '2026-06-11',
  });
  const wire = JSON.parse(JSON.stringify(valid)) as Record<string, unknown>;
  const windowEndingOn = (to: string) => {
    const window = reportActivityWindow(to);
    return {
      ...wire,
      days: window.dates.map((date) => ({ date, sessions: 0 })),
      from: window.from,
      to: window.to,
    };
  };

  test('round-trips a built range', () => {
    expect(parseReportActivityRange(wire)).toEqual(valid);
  });

  test.each([
    ['an extra key', { ...wire, extra: true }],
    ['a missing key', { ...wire, revision: undefined }],
    ['a short window', { ...wire, days: valid.days.slice(1) }],
    ['a gap', { ...wire, days: [valid.days[1], ...valid.days.slice(1)] }],
    ['a negative count', { ...wire, days: [{ date: valid.from, sessions: -1 }, ...valid.days.slice(1)] }],
    ['a fractional count', { ...wire, days: [{ date: valid.from, sessions: 1.5 }, ...valid.days.slice(1)] }],
    ['an extra day key', { ...wire, days: [{ date: valid.from, sessions: 0, x: 1 }, ...valid.days.slice(1)] }],
    ['a to that is not from + 29 days', { ...wire, to: valid.from }],
    ['a window far from generatedAt', windowEndingOn('2026-06-16')],
    ['a non-canonical generatedAt', { ...wire, generatedAt: 'yesterday' }],
    ['an invalid revision', { ...wire, revision: '' }],
    ['an impossible date', { ...wire, from: '2026-02-30' }],
    ['a non-record', []],
  ])('refuses %s', (_label, value) => {
    expect(() => parseReportActivityRange(value)).toThrow();
  });
});
