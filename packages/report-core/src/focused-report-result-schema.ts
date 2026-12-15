import * as Schema from 'effect/Schema';
import {
  exceedsSessionCount,
  inDateOrder,
  isBoundedStringArray,
  isFiniteBetween,
  isJsonValue,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
  matchesKnownCost,
  unpricedTokensMatch,
} from './focused-report-validation';
import { type ApiPriceMeasurement, parseApiPriceMeasurement } from './provenance';
import { isStrictIsoTimestamp, isUsageReportWarnings } from './serialized-usage-validation';
import { isReportTimeZone } from './time-zone';

/** Whether `parse` (a hand guard of another module, embedded as it is) accepts the value. */
export const accepts =
  (parse: (value: unknown) => unknown) =>
  (value: unknown): boolean => {
    try {
      parse(value);
      return true;
    } catch {
      return false;
    }
  };

const finiteBetween = (minimum: number, maximum = Number.POSITIVE_INFINITY) =>
  Schema.Number.check(
    Schema.makeFilter((value: number) => isFiniteBetween(value, minimum, maximum), {
      expected: `a finite number between ${minimum} and ${maximum}`,
    }),
  );
export const FiniteNonNegativeSchema = finiteBetween(0);
export const FiniteSchema = finiteBetween(Number.NEGATIVE_INFINITY);
export const NonNegativeSafeIntegerSchema = Schema.Number.check(
  Schema.makeFilter(isNonNegativeSafeInteger, {
    expected: 'a non-negative safe integer',
  }),
);
export const PositiveSafeIntegerSchema = Schema.Number.check(
  Schema.makeFilter(isPositiveSafeInteger, {
    expected: 'a positive safe integer',
  }),
);
export const NonEmptyStringSchema = Schema.String.check(Schema.isMinLength(1));
export const NonEmptyTrimmedStringSchema = Schema.String.check(
  Schema.makeFilter((value: string) => value.length > 0 && value === value.trim(), {
    expected: 'a non-empty trimmed string',
  }),
);
export const IsoTimestampSchema = Schema.declare(isStrictIsoTimestamp, { expected: 'a strict ISO timestamp' });
export const PriceMeasurementSchema = Schema.declare(
  (value: unknown): value is ApiPriceMeasurement => accepts(parseApiPriceMeasurement)(value),
  { expected: 'an API price measurement' },
);
export const JsonValueSchema = Schema.declare((value: unknown): value is unknown => isJsonValue(value), {
  expected: 'a finite JSON value',
});
export const ReportTimeZoneSchema = Schema.declare(isReportTimeZone, { expected: 'a report time zone' });
export const UsageReportWarningsSchema = Schema.declare(isUsageReportWarnings, { expected: 'usage report warnings' });

/** A count of unmeasured sessions that does not exceed the session count beside it (ADR 0118). */
export const unmeasuredWithinSessionCount = Schema.makeFilter(
  ({ sessionCount, unmeasuredSessions }: { readonly sessionCount: number; readonly unmeasuredSessions: number }) =>
    !exceedsSessionCount(unmeasuredSessions, sessionCount),
  { expected: 'unmeasured sessions that do not exceed the session count' },
);

/** A group's count of unmeasured sessions that does not exceed its sessions (ADR 0118). */
export const unmeasuredWithinSessions = Schema.makeFilter(
  ({ sessions, unmeasuredSessions }: { readonly sessions: number; readonly unmeasuredSessions: number }) =>
    !exceedsSessionCount(unmeasuredSessions, sessions),
  { expected: 'unmeasured sessions that do not exceed the sessions' },
);

/** A measurement whose known cost is the aggregate cost beside it. */
export const pricedAt = <T>(cost: (value: T) => number, measurement: (value: T) => ApiPriceMeasurement) =>
  Schema.makeFilter((value: T) => matchesKnownCost(measurement(value), cost(value)), {
    expected: 'a price measurement whose known cost matches its aggregate cost',
  });

export const exactLength = (length: number) =>
  Schema.makeFilter((value: readonly unknown[]) => value.length === length, {
    expected: `an array of exactly ${length} entries`,
  });

export const uniqueBy = <T>(key: (value: T) => string, expected: string) =>
  Schema.makeFilter((values: readonly T[]) => new Set(values.map(key)).size === values.length, { expected });

/**
 * A string list read as the answer has always read it: holes are skipped (and kept), every present entry
 * is a string. A declared list rather than `Schema.Array`, which refuses holes.
 */
export const presentStringList = (maximumLength = Number.POSITIVE_INFINITY) =>
  Schema.declare((value: unknown): value is readonly string[] => isBoundedStringArray(value, maximumLength), {
    expected: `a list of at most ${maximumLength} strings`,
  });

/**
 * Checks that the whole answer is finite JSON before the structure reads it, as the answer has always
 * been checked (holes are skipped).
 */
export const finiteJson = <S extends Schema.Top>(schema: S) =>
  Schema.declare((value: unknown): value is S['Encoded'] => isJsonValue(value), {
    expected: 'a finite JSON value',
  }).pipe(Schema.decodeTo(schema));

export const ReportFiltersSchema = Schema.Struct({
  limit: Schema.NullOr(NonNegativeSafeIntegerSchema),
  minTokens: NonNegativeSafeIntegerSchema,
  project: Schema.NullOr(Schema.String),
  since: Schema.NullOr(IsoTimestampSchema),
  sort: Schema.Literals(['cost', 'date', 'tokens']),
});

export const FocusedDateDomainSchema = Schema.NullOr(
  Schema.Struct({ first: IsoTimestampSchema, last: IsoTimestampSchema }).check(
    Schema.makeFilter(({ first, last }) => inDateOrder(first, last), {
      expected: 'a first date not later than the last',
    }),
  ),
);

export const analyticsGroupFields = {
  ambiguous: NonNegativeSafeIntegerSchema,
  cache: FiniteNonNegativeSchema,
  cacheHitPct: finiteBetween(0, 100),
  costPer100Lines: Schema.NullOr(FiniteNonNegativeSchema),
  costPercent: finiteBetween(0, 100),
  costPerSession: Schema.NullOr(FiniteNonNegativeSchema),
  costSum: FiniteNonNegativeSchema,
  fresh: FiniteNonNegativeSchema,
  harness: Schema.String,
  inp: FiniteNonNegativeSchema,
  key: Schema.String,
  lineCount: FiniteNonNegativeSchema,
  linesA: FiniteNonNegativeSchema,
  linesD: FiniteNonNegativeSchema,
  medianCost: Schema.NullOr(FiniteNonNegativeSchema),
  priced: NonNegativeSafeIntegerSchema,
  provider: Schema.String,
  sessions: NonNegativeSafeIntegerSchema,
  tools: FiniteNonNegativeSchema,
  turns: FiniteNonNegativeSchema,
  unpriced: NonNegativeSafeIntegerSchema,
  unpricedFreshTokens: NonNegativeSafeIntegerSchema,
  usageUnavailable: NonNegativeSafeIntegerSchema,
};
export const unpricedFreshTokensBesideUnpriced = Schema.makeFilter(
  ({ unpriced, unpricedFreshTokens }: { readonly unpriced: number; readonly unpricedFreshTokens: number }) =>
    unpricedTokensMatch(unpriced, unpricedFreshTokens),
  { expected: 'unpriced fresh tokens only beside an unpriced session' },
);
export const AnalyticsGroupSchema = Schema.Struct(analyticsGroupFields).check(unpricedFreshTokensBesideUnpriced);
