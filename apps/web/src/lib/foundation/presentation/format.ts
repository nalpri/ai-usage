const numberFormatter = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const THOUSANDS_GROUP_PATTERN = /\B(?=(\d{3})+(?!\d))/g;
const dateTimeFormatter = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
  minute: '2-digit',
});
const dateOnlyFormatter = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: '2-digit',
  year: 'numeric',
});

export const fmtNum = (value: number): string => numberFormatter.format(value);

export const fmtCount = (count: number, noun: string, plural = `${noun}s`): string =>
  `${fmtNum(count)} ${count === 1 ? noun : plural}`;

export const fmtMoney = (value: number | null | undefined): string =>
  value == null ? '—' : `$${value.toFixed(2).replace(THOUSANDS_GROUP_PATTERN, ',')}`;

// One decimal only where it carries information. An exact zero gains nothing from `0.0%`, and the
// extra digit made it the odd entry in columns whose other rows print whole percentages.
export const fmtPct = (value: number): string => `${value.toFixed(value === 0 || value >= 10 ? 0 : 1)}%`;

export const fmtMaybeNum = (value: number | null | undefined): string => (value == null ? '—' : fmtNum(value));

export const fmtCompact = (value: number): string => {
  if (Math.abs(value) >= 1e9) {
    return `${(value / 1e9).toFixed(2)}B`;
  }
  if (Math.abs(value) >= 1e6) {
    return `${(value / 1e6).toFixed(1)}M`;
  }
  if (Math.abs(value) >= 1e5) {
    return `${Math.round(value / 1e3)}k`;
  }
  return fmtNum(value);
};

const compactColumnFormatter = new Intl.NumberFormat('en', {
  maximumSignificantDigits: 3,
  notation: 'compact',
});

/**
 * One notation for values that are compared down a column: up to three
 * significant digits and a k/M/B suffix from 1,000 up (`999`, `1.23k`,
 * `37k`, `188k`, `10.9M`). `fmtCompact` keeps exact separators below
 * 100,000 for prose and single tiles, where nothing is compared.
 */
export const fmtCompactColumn = (value: number): string => compactColumnFormatter.format(value).replace('K', 'k');

export const fmtDate = (value: string | null): string => (value ? dateTimeFormatter.format(new Date(value)) : '—');

export const fmtDateOnly = (value: string | Date | null): string =>
  value ? dateOnlyFormatter.format(value instanceof Date ? value : new Date(value)) : '—';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * A measured duration, where zero is a reading: `0m`, `40s` (at least `1s`), `45m`, `1h 30m`,
 * `2h`. Hours keep counting past a day; there is no day unit.
 */
export const fmtMeasuredDuration = (milliseconds: number): string => {
  if (milliseconds <= 0) {
    return '0m';
  }
  const seconds = Math.round(milliseconds / SECOND_MS);
  if (seconds < 60) {
    return `${Math.max(1, seconds)}s`;
  }
  const totalMinutes = Math.round(milliseconds / MINUTE_MS);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
};

/** A duration whose zero means "not measured": `null`, `NaN` or `≤ 0` is `—`, anything else is measured. */
export const fmtDuration = (milliseconds: number | null): string =>
  milliseconds !== null && milliseconds > 0 ? fmtMeasuredDuration(milliseconds) : '—';

/** Coarse, honest ages: minutes under an hour, hours under two days, days beyond. */
export const fmtAge = (elapsedMs: number): string => {
  if (elapsedMs < MINUTE_MS) {
    return 'just now';
  }
  if (elapsedMs < HOUR_MS) {
    return `${Math.floor(elapsedMs / MINUTE_MS)}m ago`;
  }
  if (elapsedMs < 2 * DAY_MS) {
    return `${Math.floor(elapsedMs / HOUR_MS)}h ago`;
  }
  return `${Math.floor(elapsedMs / DAY_MS)}d ago`;
};

const BYTES_PER_UNIT = 1024;
const SIZE_UNITS = ['KB', 'MB', 'GB', 'TB'] as const;

/**
 * Exact bytes below one kibibyte, otherwise the largest unit up to TB, to one decimal with a
 * trailing `.0` dropped. The value is rounded before the unit is chosen, so it never reads
 * "1024 KB": below TB, a size that rounds to 1024 of a unit moves up to the next one. TB is the
 * largest unit, so larger sizes stay in TB ("2560 TB").
 */
export const fmtBytes = (bytes: number): string => {
  if (bytes < BYTES_PER_UNIT) {
    return `${bytes} B`;
  }
  let value = bytes / BYTES_PER_UNIT;
  let unitIndex = 0;
  while (Math.round(value * 10) / 10 >= BYTES_PER_UNIT && unitIndex < SIZE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unitIndex += 1;
  }
  return `${Math.round(value * 10) / 10} ${SIZE_UNITS[unitIndex]}`;
};

export const median = (values: readonly number[]): number => {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};
