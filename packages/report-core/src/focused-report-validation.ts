import { isRecord } from './datasets';
import type { FocusedOverviewRequest } from './focused-report-model';
import type { ApiPriceMeasurement } from './provenance';

export const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
};

export const assertExactKeys = (value: Record<string, unknown>, keys: readonly string[], label: string): void => {
  const allowed = new Set(keys);
  if (Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error(`${label} has unknown or missing fields`);
  }
};

export const assertAllowedKeys = (
  value: Record<string, unknown>,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  label: string,
): void => {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  if (requiredKeys.some((key) => !Object.hasOwn(value, key)) || Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error(`${label} has unknown or missing fields`);
  }
};

export const isJsonValue = (value: unknown): boolean => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  return isRecord(value) && Object.values(value).every(isJsonValue);
};

export const LOCAL_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export const answersRequest = (
  result: { readonly requestFingerprint?: unknown; readonly revision?: unknown },
  revision: string,
  requestFingerprint: string,
): boolean => result.revision === revision && result.requestFingerprint === requestFingerprint;
export const containsReportRows = (value: Record<string, unknown>): boolean =>
  Object.hasOwn(value, 'rows') || Object.hasOwn(value, 'tableRows');
export const freshnessMatchesGeneration = (observedAt: unknown, generatedAt: unknown): boolean =>
  observedAt === generatedAt;

export const isFiniteBetween = (value: unknown, minimum: number, maximum: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;

export const isNonNegativeSafeInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
export const isPositiveSafeInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;

export const isBoundedStringArray = (value: unknown, maximumLength = Number.POSITIVE_INFINITY): value is string[] =>
  Array.isArray(value) && value.length <= maximumLength && !value.some((entry) => typeof entry !== 'string');

export const exceedsSessionCount = (unmeasured: number, sessions: number): boolean => unmeasured > sessions;

export const unpricedTokensMatch = (unpriced: unknown, unpricedFreshTokens: unknown): boolean =>
  unpriced !== 0 || unpricedFreshTokens === 0;
export const partialPriceMatches = (state: unknown, unpriced: boolean): boolean =>
  state !== 'partially measured' || unpriced;
export const lineCoverageMatches = (measured: number, total: number, sessions: unknown): boolean =>
  measured <= total && total === sessions;
export const matchesKnownCost = (measurement: ApiPriceMeasurement, expected: number): boolean =>
  measurement.knownCost === expected;
export const inDateOrder = (first: string, last: string): boolean => Date.parse(first) <= Date.parse(last);

export const matchesTimeline = (
  timeline: { readonly dimension?: unknown; readonly granularity?: unknown },
  expected: FocusedOverviewRequest['timeline'],
): boolean => timeline.dimension === expected.dimension && timeline.granularity === expected.granularity;

export const hasAdvancedAnalysis = (view: {
  readonly advancedSummary?: unknown;
  readonly punchcard?: unknown;
  readonly sessionShape?: unknown;
}): boolean => view.advancedSummary !== null || view.punchcard !== null || view.sessionShape !== null;

export const matchesAdvancedSummary = (
  summary: { readonly hasPunchcard?: unknown; readonly hasSessionShape?: unknown } | null,
  punchcard: unknown,
  sessionShape: unknown,
): boolean => {
  if (summary === null) {
    return punchcard === null && sessionShape === null;
  }
  return summary.hasPunchcard === (punchcard !== null) && summary.hasSessionShape === (sessionShape !== null);
};
