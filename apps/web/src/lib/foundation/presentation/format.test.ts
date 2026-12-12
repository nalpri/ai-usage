import { describe, expect, test } from 'bun:test';
import {
  fmtAge,
  fmtBytes,
  fmtCompact,
  fmtCompactColumn,
  fmtCount,
  fmtDate,
  fmtDateOnly,
  fmtDuration,
  fmtMaybeNum,
  fmtMeasuredDuration,
  fmtMoney,
  fmtNum,
  fmtPct,
  median,
} from './format';

describe('framework-neutral presentation formatting', () => {
  test('preserves report number and value labels', () => {
    expect(fmtNum(12_345)).toBe('12,345');
    expect(fmtMoney(12.345)).toBe('$12.35');
    expect(fmtMoney(12_345.6)).toBe('$12,345.60');
    expect(fmtMoney(1.005)).toBe('$1.00');
    expect(fmtMoney(1000)).toBe('$1,000.00');
    expect(fmtMoney(-1234.5)).toBe('$-1,234.50');
    expect(fmtMoney(null)).toBe('—');
    expect(fmtPct(9.94)).toBe('9.9%');
    expect(fmtPct(10.4)).toBe('10%');
    expect(fmtMaybeNum(undefined)).toBe('—');
    expect(fmtCompact(999_999)).toBe('1000k');
    expect(fmtCompact(1_000_000)).toBe('1.0M');
    expect(fmtCount(1, 'session')).toBe('1 session');
    expect(fmtCount(1234, 'session')).toBe('1,234 sessions');
    expect(fmtCount(0, 'day')).toBe('0 days');
  });

  test('preserves empty date and duration labels', () => {
    expect(fmtDate(null)).toBe('—');
    expect(fmtDateOnly(null)).toBe('—');
    expect(fmtDuration(null)).toBe('—');
  });

  test('writes a measured duration in one notation, from seconds to hours, with no day unit', () => {
    expect(fmtMeasuredDuration(0)).toBe('0m');
    expect(fmtMeasuredDuration(1)).toBe('1s');
    expect(fmtMeasuredDuration(499)).toBe('1s');
    expect(fmtMeasuredDuration(40_000)).toBe('40s');
    expect(fmtMeasuredDuration(59_499)).toBe('59s');
    expect(fmtMeasuredDuration(59_500)).toBe('1m');
    expect(fmtMeasuredDuration(60_000)).toBe('1m');
    expect(fmtMeasuredDuration(45 * 60_000)).toBe('45m');
    expect(fmtMeasuredDuration(59 * 60_000 + 29_000)).toBe('59m');
    expect(fmtMeasuredDuration(59 * 60_000 + 30_000)).toBe('1h');
    expect(fmtMeasuredDuration(60 * 60_000)).toBe('1h');
    expect(fmtMeasuredDuration(90 * 60_000)).toBe('1h 30m');
    expect(fmtMeasuredDuration(2 * 3_600_000)).toBe('2h');
    expect(fmtMeasuredDuration(26 * 3_600_000 + 5 * 60_000)).toBe('26h 5m');
  });

  test('keeps a missing or zero duration absent and writes a positive one as measured', () => {
    expect(fmtDuration(null)).toBe('—');
    expect(fmtDuration(0)).toBe('—');
    expect(fmtDuration(-1)).toBe('—');
    expect(fmtDuration(Number.NaN)).toBe('—');
    expect(fmtDuration(40_000)).toBe('40s');
    expect(fmtDuration(89 * 60_000)).toBe('1h 29m');
    expect(fmtDuration(90 * 60_000)).toBe('1h 30m');
  });

  test('writes an age in minutes under an hour, hours under two days and days beyond', () => {
    expect(fmtAge(-5000)).toBe('just now');
    expect(fmtAge(0)).toBe('just now');
    expect(fmtAge(59_999)).toBe('just now');
    expect(fmtAge(60_000)).toBe('1m ago');
    expect(fmtAge(12 * 60_000)).toBe('12m ago');
    expect(fmtAge(3_599_999)).toBe('59m ago');
    expect(fmtAge(3_600_000)).toBe('1h ago');
    expect(fmtAge(47 * 3_600_000 + 59 * 60_000)).toBe('47h ago');
    expect(fmtAge(48 * 3_600_000)).toBe('2d ago');
    expect(fmtAge(4 * 24 * 3_600_000 + 3_600_000)).toBe('4d ago');
  });

  test('writes bytes below one kibibyte exactly and larger sizes in the largest unit to one decimal', () => {
    expect(fmtBytes(0)).toBe('0 B');
    expect(fmtBytes(1023)).toBe('1023 B');
    expect(fmtBytes(1024)).toBe('1 KB');
    expect(fmtBytes(1536)).toBe('1.5 KB');
    expect(fmtBytes(10_291)).toBe('10 KB');
    expect(fmtBytes(1_572_864)).toBe('1.5 MB');
    expect(fmtBytes(2 * 1024 ** 2)).toBe('2 MB');
    expect(fmtBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(fmtBytes(1024 ** 4)).toBe('1 TB');
    expect(fmtBytes(2.5 * 1024 ** 5)).toBe('2560 TB');
  });

  test('rounds within a unit before choosing it, so a size never reads 1024 of a smaller unit', () => {
    expect(fmtBytes(1_048_575)).toBe('1 MB');
    expect(fmtBytes(1024 ** 2 - 52)).toBe('1023.9 KB');
    expect(fmtBytes(1024 ** 3 - 1)).toBe('1 GB');
    expect(fmtBytes(1024 ** 4 - 1)).toBe('1 TB');
  });

  test('uses one compact notation down comparable token columns', () => {
    expect(fmtCompactColumn(999)).toBe('999');
    expect(fmtCompactColumn(1234)).toBe('1.23k');
    expect(fmtCompactColumn(36_971)).toBe('37k');
    expect(fmtCompactColumn(188_312)).toBe('188k');
    expect(fmtCompactColumn(999_999)).toBe('1M');
    expect(fmtCompactColumn(10_912_345)).toBe('10.9M');
    expect(fmtCompactColumn(2000)).toBe('2k');
    expect(fmtCompactColumn(0)).toBe('0');
  });

  test('calculates medians without mutating the input', () => {
    const values = [9, 1, 5, 3];
    expect(median(values)).toBe(4);
    expect(values).toEqual([9, 1, 5, 3]);
    expect(median([])).toBe(0);
  });
});
