import {
  answersRequest,
  assertExactKeys,
  exceedsSessionCount,
  inDateOrder,
  isBoundedStringArray,
  isFiniteBetween,
  isJsonValue,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
  matchesKnownCost,
  requireRecord,
  unpricedTokensMatch,
} from './focused-report-validation';
import { type ApiPriceMeasurement, parseApiPriceMeasurement } from './provenance';
import { isStrictIsoTimestamp } from './serialized-usage-validation';

export const assertResultEnvelope = (
  value: unknown,
  keys: readonly string[],
  revision: string,
  requestFingerprint: string,
): Record<string, unknown> => {
  const record = requireRecord(value, 'focused report result');
  assertExactKeys(record, keys, 'focused report result');
  if (!(answersRequest(record, revision, requestFingerprint) && isJsonValue(record))) {
    throw new Error('Focused report result has an invalid revision, fingerprint, or JSON value');
  }
  return record;
};

export const requireFiniteNumber = (
  value: unknown,
  label: string,
  { maximum = Number.POSITIVE_INFINITY, minimum = 0 }: { maximum?: number; minimum?: number } = {},
): number => {
  if (!isFiniteBetween(value, minimum, maximum)) {
    throw new Error(`${label} must be a finite number between ${minimum} and ${maximum}`);
  }
  return value;
};

export const requireNonNegativeSafeInteger = (value: unknown, label: string): number => {
  if (!isNonNegativeSafeInteger(value)) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return value;
};

export const requirePositiveSafeInteger = (value: unknown, label: string): number => {
  if (!isPositiveSafeInteger(value)) {
    throw new Error(`${label} must be a positive safe integer`);
  }
  return value;
};

export const requireString = (value: unknown, label: string): string => {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`);
  }
  return value;
};

export const assertApiPriceMeasurement = (value: unknown, label: string, expectedKnownCost?: number): void => {
  let measurement: ApiPriceMeasurement;
  try {
    measurement = parseApiPriceMeasurement(value);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : 'API price measurement is invalid';
    throw new Error(`${label}: ${reason}`, { cause });
  }
  if (expectedKnownCost !== undefined && !matchesKnownCost(measurement, expectedKnownCost)) {
    throw new Error(`${label}.knownCost must match its aggregate cost`);
  }
};

export const requireIsoTimestamp = (value: unknown, label: string): string => {
  if (!isStrictIsoTimestamp(value)) {
    throw new Error(`${label} must be a strict ISO timestamp`);
  }
  return value;
};

export const assertStringArray: (value: unknown, label: string, maximumLength?: number) => asserts value is string[] = (
  value,
  label,
  maximumLength,
) => {
  if (!isBoundedStringArray(value, maximumLength)) {
    throw new Error(`${label} must be a bounded string array`);
  }
};

export const assertReportFilters = (value: unknown, label: string): void => {
  const filters = requireRecord(value, label);
  assertExactKeys(filters, ['limit', 'minTokens', 'project', 'since', 'sort'], label);
  if (filters.limit !== null) {
    requireNonNegativeSafeInteger(filters.limit, `${label}.limit`);
  }
  requireNonNegativeSafeInteger(filters.minTokens, `${label}.minTokens`);
  if (filters.project !== null) {
    requireString(filters.project, `${label}.project`);
  }
  if (filters.since !== null) {
    requireIsoTimestamp(filters.since, `${label}.since`);
  }
  if (!(filters.sort === 'cost' || filters.sort === 'date' || filters.sort === 'tokens')) {
    throw new Error(`${label}.sort is invalid`);
  }
};

export const ANALYTICS_GROUP_KEYS = [
  'ambiguous',
  'cache',
  'cacheHitPct',
  'costPer100Lines',
  'costPercent',
  'costPerSession',
  'costSum',
  'fresh',
  'harness',
  'inp',
  'key',
  'lineCount',
  'linesA',
  'linesD',
  'medianCost',
  'priced',
  'provider',
  'sessions',
  'tools',
  'turns',
  'unpriced',
  'unpricedFreshTokens',
  'usageUnavailable',
] as const;

export const assertAnalyticsGroup = (value: unknown, label: string): void => {
  const group = requireRecord(value, label);
  assertExactKeys(group, ANALYTICS_GROUP_KEYS, label);
  for (const key of ['harness', 'key', 'provider'] as const) {
    requireString(group[key], `${label}.${key}`);
  }
  for (const key of ANALYTICS_GROUP_KEYS) {
    if (key === 'harness' || key === 'key' || key === 'provider') {
      continue;
    }
    if (key === 'costPer100Lines' || key === 'costPerSession' || key === 'medianCost') {
      if (group[key] !== null) {
        requireFiniteNumber(group[key], `${label}.${key}`);
      }
      continue;
    }
    requireFiniteNumber(group[key], `${label}.${key}`, {
      maximum: key === 'cacheHitPct' || key === 'costPercent' ? 100 : Number.POSITIVE_INFINITY,
    });
  }
  for (const key of [
    'ambiguous',
    'priced',
    'sessions',
    'unpriced',
    'unpricedFreshTokens',
    'usageUnavailable',
  ] as const) {
    requireNonNegativeSafeInteger(group[key], `${label}.${key}`);
  }
  if (!unpricedTokensMatch(group.unpriced, group.unpricedFreshTokens)) {
    throw new Error(`${label}.unpricedFreshTokens requires an unpriced session`);
  }
};

/** A group's sessions without token counters: a non-negative safe integer not above its sessions (ADR 0118). */
export const assertUnmeasuredWithinSessions = (value: unknown, sessions: number, label: string): void => {
  if (exceedsSessionCount(requireNonNegativeSafeInteger(value, `${label}.unmeasuredSessions`), sessions)) {
    throw new Error(`${label}.unmeasuredSessions exceeds its sessions`);
  }
};

export const assertFocusedDateDomain = (value: unknown, label: string): void => {
  if (value === null) {
    return;
  }
  const domain = requireRecord(value, label);
  assertExactKeys(domain, ['first', 'last'], label);
  const first = requireIsoTimestamp(domain.first, `${label}.first`);
  const last = requireIsoTimestamp(domain.last, `${label}.last`);
  if (!inDateOrder(first, last)) {
    throw new Error(`${label}.first must not be later than ${label}.last`);
  }
};
