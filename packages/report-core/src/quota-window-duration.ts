declare const quotaWindowDurationBrand: unique symbol;

export type QuotaWindowDuration = number & {
  readonly [quotaWindowDurationBrand]: 'QuotaWindowDuration';
};

export type QuotaWindowGroup = '5h' | 'monthly' | 'weekly';

/** A number or a numeric string; anything else is no duration, and `Number()` of an object may throw. */
const numericValue = (value: unknown): number =>
  typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;

export const quotaWindowDurationFromSeconds = (value: unknown): QuotaWindowDuration | null => {
  const seconds = numericValue(value);
  return Number.isFinite(seconds) && seconds > 0 ? (seconds as QuotaWindowDuration) : null;
};

/** Minutes whose count of seconds is finite: `1e308` minutes is a finite number but no duration. */
export const quotaWindowDurationFromMinutes = (value: unknown): QuotaWindowDuration | null =>
  quotaWindowDurationFromSeconds(numericValue(value) * 60);

export const quotaWindowGroup = (duration: QuotaWindowDuration | null): QuotaWindowGroup | null => {
  if (duration === 18_000) {
    return '5h';
  }
  if (duration === 604_800) {
    return 'weekly';
  }
  if (duration !== null && duration >= 2_419_200 && duration <= 2_678_400) {
    return 'monthly';
  }
  return null;
};

export const quotaWindowLabel = (duration: QuotaWindowDuration | null, fallback = 'Quota window'): string => {
  if (duration === null) {
    return fallback;
  }
  const hours = duration / 3600;
  if (hours === 5) {
    return '5h';
  }
  const days = duration / 86_400;
  if (days === 7) {
    return 'Weekly';
  }
  if (days >= 28 && days <= 31) {
    return 'Monthly';
  }
  if (Number.isInteger(hours) && hours < 24) {
    return `${hours}h`;
  }
  if (Number.isInteger(days)) {
    return `${days}d`;
  }
  return fallback;
};
