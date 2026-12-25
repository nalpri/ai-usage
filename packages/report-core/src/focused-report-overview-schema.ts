import * as Schema from 'effect/Schema';
import { exceedsMeasuredSessions } from './focused-report-coverage';
import {
  focusedTimelineDimensions,
  focusedTimelineGranularities,
  MAX_EXECUTIVE_GROUPS,
  MAX_TIMELINE_SERIES,
  OTHER_MEMBER_SUMMARY_LIMIT,
} from './focused-report-model';
import {
  exactLength,
  FiniteNonNegativeSchema,
  FiniteSchema,
  FocusedDateDomainSchema,
  finiteJson,
  IsoTimestampSchema,
  NonEmptyTrimmedStringSchema,
  NonNegativeSafeIntegerSchema,
  PositiveSafeIntegerSchema,
  PriceMeasurementSchema,
  presentStringList,
  pricedAt,
  ReportFiltersSchema,
  ReportTimeZoneSchema,
  uniqueBy,
  unmeasuredWithinSessionCount,
  unmeasuredWithinSessions,
} from './focused-report-result-schema';
import {
  exceedsSessionCount,
  LOCAL_DAY_KEY,
  matchesAdvancedSummary,
  matchesKnownCost,
} from './focused-report-validation';
import type { ApiPriceMeasurement } from './provenance';
import { decodeOwned } from './schema-boundary';
import { SessionPresentationRowSchema } from './session-query';
import { isOriginProvenanceKind } from './types';

const FocusedReportSummarySchema = Schema.Struct({
  actualCost: FiniteNonNegativeSchema,
  cacheRead: FiniteNonNegativeSchema,
  cacheWrite: FiniteNonNegativeSchema,
  costQuota: FiniteNonNegativeSchema,
  fresh: FiniteNonNegativeSchema,
  meanCost: FiniteNonNegativeSchema,
  priceMeasurement: PriceMeasurementSchema,
  pricedMeasuredSessions: Schema.optionalKey(NonNegativeSafeIntegerSchema),
  pricedSessions: NonNegativeSafeIntegerSchema,
  rtkInput: FiniteNonNegativeSchema,
  rtkOutput: FiniteNonNegativeSchema,
  rtkSaved: FiniteNonNegativeSchema,
  rtkSessions: NonNegativeSafeIntegerSchema,
  sessionCount: NonNegativeSafeIntegerSchema,
  tokIn: FiniteNonNegativeSchema,
  tokOut: FiniteNonNegativeSchema,
  tools: FiniteNonNegativeSchema,
  totalCost: FiniteNonNegativeSchema,
  turns: FiniteNonNegativeSchema,
  unknownActual: NonNegativeSafeIntegerSchema,
  unmeasuredSessions: NonNegativeSafeIntegerSchema,
}).check(
  pricedAt(
    (summary) => summary.totalCost,
    (summary) => summary.priceMeasurement,
  ),
  unmeasuredWithinSessionCount,
  Schema.makeFilter(
    ({ pricedMeasuredSessions, sessionCount, unmeasuredSessions }) =>
      pricedMeasuredSessions === undefined ||
      !exceedsMeasuredSessions(pricedMeasuredSessions, sessionCount, unmeasuredSessions),
    { expected: 'priced sessions within measured sessions' },
  ),
);

const TimelineMemberSummarySchema = Schema.Struct({
  label: Schema.String,
  sessions: NonNegativeSafeIntegerSchema,
  total: FiniteNonNegativeSchema,
});

const TimelineSeriesSchema = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  labelConflict: Schema.optionalKey(Schema.Literal(true)),
  memberKeys: Schema.optionalKey(presentStringList()),
  memberSummaries: Schema.optionalKey(
    Schema.Array(TimelineMemberSummarySchema).check(Schema.isMaxLength(OTHER_MEMBER_SUMMARY_LIMIT)),
  ),
  priceMeasurement: PriceMeasurementSchema,
  sessions: NonNegativeSafeIntegerSchema,
  tokens: NonNegativeSafeIntegerSchema,
  total: FiniteNonNegativeSchema,
}).check(
  pricedAt(
    (series) => series.total,
    (series) => series.priceMeasurement,
  ),
);

const TimelineGapSchema = Schema.NullOr(
  Schema.Struct({
    causes: Schema.Array(
      Schema.Struct({
        kind: Schema.declare(isOriginProvenanceKind, { expected: 'an origin provenance kind' }),
        sessions: NonNegativeSafeIntegerSchema,
      }),
    ).check(
      Schema.isMaxLength(3),
      uniqueBy((cause: { readonly kind: string }) => cause.kind, 'causes of distinct kinds'),
    ),
    priceMeasurement: PriceMeasurementSchema,
    sessions: NonNegativeSafeIntegerSchema,
    tokens: NonNegativeSafeIntegerSchema,
    total: FiniteNonNegativeSchema,
  }).check(
    pricedAt(
      (gap) => gap.total,
      (gap) => gap.priceMeasurement,
    ),
  ),
);

const TimelineEntriesSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    cost: FiniteNonNegativeSchema,
    priceMeasurement: PriceMeasurementSchema,
    sessions: NonNegativeSafeIntegerSchema,
    tokens: NonNegativeSafeIntegerSchema,
  }).check(
    pricedAt(
      (entry) => entry.cost,
      (entry) => entry.priceMeasurement,
    ),
  ),
).check(
  Schema.makeFilter((byKey: Readonly<Record<string, unknown>>) => Object.keys(byKey).length <= MAX_TIMELINE_SERIES, {
    expected: `at most ${MAX_TIMELINE_SERIES} series entries`,
  }),
);

const TimelineBucketSchema = Schema.Struct({
  byKey: TimelineEntriesSchema,
  date: IsoTimestampSchema,
  priceMeasurement: PriceMeasurementSchema,
  sessions: NonNegativeSafeIntegerSchema,
  tokens: NonNegativeSafeIntegerSchema,
  total: FiniteNonNegativeSchema,
  unclassified: TimelineGapSchema,
}).check(
  pricedAt(
    (bucket) => bucket.total,
    (bucket) => bucket.priceMeasurement,
  ),
);

const TimelineRangeTotalsSchema = Schema.NullOr(
  Schema.Struct({
    byKey: TimelineEntriesSchema,
    firstDay: Schema.String.check(Schema.isPattern(LOCAL_DAY_KEY)),
    lastDay: Schema.String.check(Schema.isPattern(LOCAL_DAY_KEY)),
    priceMeasurement: PriceMeasurementSchema,
    sessions: NonNegativeSafeIntegerSchema,
    tokens: NonNegativeSafeIntegerSchema,
    total: FiniteNonNegativeSchema,
    unclassified: TimelineGapSchema,
  }).check(
    Schema.makeFilter(({ firstDay, lastDay }) => firstDay <= lastDay, { expected: 'days in order' }),
    pricedAt(
      (totals) => totals.total,
      (totals) => totals.priceMeasurement,
    ),
  ),
);

/** Every series key a bucket or the range totals name is one of the timeline's series. */
const timelineKeysAreSeries = (timeline: {
  readonly buckets: readonly { readonly byKey: Readonly<Record<string, unknown>> }[];
  readonly rangeTotals: { readonly byKey: Readonly<Record<string, unknown>> } | null;
  readonly series: readonly { readonly key: string }[];
}): boolean => {
  const seriesKeys = new Set(timeline.series.map(({ key }) => key));
  const named = [
    ...timeline.buckets.map(({ byKey }) => byKey),
    ...(timeline.rangeTotals ? [timeline.rangeTotals.byKey] : []),
  ];
  return named.every((byKey) => Object.keys(byKey).every((key) => seriesKeys.has(key)));
};

const FocusedTimelineSchema = Schema.NullOr(
  Schema.Struct({
    buckets: Schema.Array(TimelineBucketSchema),
    dimension: Schema.Literals(focusedTimelineDimensions),
    first: IsoTimestampSchema,
    grandSessions: NonNegativeSafeIntegerSchema,
    grandTokens: NonNegativeSafeIntegerSchema,
    grandTotal: FiniteNonNegativeSchema,
    granularity: Schema.Literals(focusedTimelineGranularities),
    last: IsoTimestampSchema,
    maxBucketSessions: NonNegativeSafeIntegerSchema,
    maxBucketTokens: NonNegativeSafeIntegerSchema,
    maxBucketTotal: FiniteNonNegativeSchema,
    priceMeasurement: PriceMeasurementSchema,
    rangeTotals: TimelineRangeTotalsSchema,
    series: Schema.Array(TimelineSeriesSchema).check(
      Schema.isMaxLength(MAX_TIMELINE_SERIES),
      uniqueBy((series: { readonly key: string }) => series.key, 'series with unique keys'),
    ),
    unclassified: TimelineGapSchema,
  }).check(
    pricedAt(
      (timeline) => timeline.grandTotal,
      (timeline) => timeline.priceMeasurement,
    ),
    Schema.makeFilter(timelineKeysAreSeries, { expected: 'entries keyed by the timeline series' }),
  ),
);

const overviewSessionItemFields = {
  costApprox: FiniteNonNegativeSchema,
  costKnown: Schema.Boolean,
  durationMs: Schema.NullOr(FiniteNonNegativeSchema),
  harness: Schema.String,
  kind: Schema.Literals(['campaign', 'session']),
  label: Schema.String,
  row: SessionPresentationRowSchema,
  sessionCount: PositiveSafeIntegerSchema,
  unmeasuredSessions: NonNegativeSafeIntegerSchema,
};
const OverviewSessionItemSchema = Schema.Struct(overviewSessionItemFields).check(unmeasuredWithinSessionCount);
const OverviewSessionPointSchema = Schema.Struct({
  ...overviewSessionItemFields,
  aggregateCount: PositiveSafeIntegerSchema,
}).check(unmeasuredWithinSessionCount);

const counterCoverageWithinBucket = Schema.makeFilter(
  ({ sessions, unmeasuredSessions }: { readonly sessions: number; readonly unmeasuredSessions?: number }) =>
    unmeasuredSessions === undefined || !exceedsSessionCount(unmeasuredSessions, sessions),
  { expected: 'unmeasured sessions within the bucket session count' },
);

const pricedWithinBucket = Schema.makeFilter(
  ({ cost, priceMeasurement }: { readonly cost: number; readonly priceMeasurement?: ApiPriceMeasurement }) =>
    priceMeasurement === undefined || matchesKnownCost(priceMeasurement, cost),
  { expected: 'a price measurement whose known cost matches the bucket cost' },
);

const HeatmapSchema = Schema.NullOr(
  Schema.Struct({
    monthLabels: presentStringList(106),
    todayKey: Schema.String,
    weeks: Schema.Array(
      Schema.Struct({
        days: Schema.Array(
          Schema.NullOr(
            Schema.Struct({
              cost: FiniteNonNegativeSchema,
              date: IsoTimestampSchema,
              level: NonNegativeSafeIntegerSchema.check(Schema.makeFilter((level: number) => level <= 4)),
              priceMeasurement: PriceMeasurementSchema,
              sessions: NonNegativeSafeIntegerSchema,
              unmeasuredSessions: Schema.optionalKey(NonNegativeSafeIntegerSchema),
            }).check(
              counterCoverageWithinBucket,
              pricedAt(
                (day) => day.cost,
                (day) => day.priceMeasurement,
              ),
            ),
          ),
        ).check(exactLength(7)),
      }),
    ).check(Schema.isMaxLength(106)),
  }).check(
    Schema.makeFilter(({ monthLabels, weeks }) => monthLabels.length === weeks.length, {
      expected: 'one month label per week',
    }),
  ),
);

const PunchcardSchema = Schema.NullOr(
  Schema.Struct({
    cells: Schema.Array(
      Schema.Array(
        Schema.Struct({
          cost: FiniteNonNegativeSchema,
          priceMeasurement: Schema.optionalKey(PriceMeasurementSchema),
          sessions: NonNegativeSafeIntegerSchema,
          unmeasuredSessions: Schema.optionalKey(NonNegativeSafeIntegerSchema),
        }).check(counterCoverageWithinBucket, pricedWithinBucket),
      ).check(exactLength(24)),
    ).check(exactLength(7)),
    maxSessions: NonNegativeSafeIntegerSchema,
  }),
);

const OverviewRecordsSchema = Schema.NullOr(
  Schema.Struct({
    busiest: Schema.NullOr(
      Schema.Struct({
        cost: FiniteNonNegativeSchema,
        date: IsoTimestampSchema,
        priceMeasurement: Schema.optionalKey(PriceMeasurementSchema),
        sessions: PositiveSafeIntegerSchema,
        unmeasuredSessions: Schema.optionalKey(NonNegativeSafeIntegerSchema),
      }).check(counterCoverageWithinBucket, pricedWithinBucket),
    ),
    longest: Schema.NullOr(OverviewSessionItemSchema),
    streak: NonNegativeSafeIntegerSchema,
    streakEnd: Schema.NullOr(IsoTimestampSchema),
    topCost: Schema.NullOr(OverviewSessionItemSchema),
  }),
);

const AxisDomainSchema = Schema.Struct({ max: FiniteSchema, min: FiniteSchema }).check(
  Schema.makeFilter(({ max, min }) => min <= max, { expected: 'a minimum that does not exceed its maximum' }),
);
const axisTicks = (maximumLength: number) =>
  Schema.Array(Schema.Struct({ label: Schema.String, value: FiniteNonNegativeSchema })).check(
    Schema.isMaxLength(maximumLength),
  );

const SessionShapeSchema = Schema.NullOr(
  Schema.Struct({
    harnesses: presentStringList(240),
    harnessSummaries: Schema.Array(
      Schema.Struct({
        costMax: FiniteNonNegativeSchema,
        costMin: FiniteNonNegativeSchema,
        durationMax: FiniteNonNegativeSchema,
        durationMin: FiniteNonNegativeSchema,
        groups: NonNegativeSafeIntegerSchema,
        harness: Schema.String,
        sessions: NonNegativeSafeIntegerSchema,
      }),
    ).check(Schema.isMaxLength(240)),
    outliers: Schema.Array(OverviewSessionItemSchema).check(Schema.isMaxLength(6)),
    points: Schema.Array(OverviewSessionPointSchema).check(Schema.isMaxLength(240)),
    totalPoints: NonNegativeSafeIntegerSchema,
    xDomain: AxisDomainSchema,
    xTicks: axisTicks(4),
    yDomain: AxisDomainSchema,
    yTicks: axisTicks(5),
  }),
);

const ExecutiveGroupsSchema = Schema.Array(
  Schema.Struct({
    key: NonEmptyTrimmedStringSchema,
    label: NonEmptyTrimmedStringSchema,
    priceMeasurement: PriceMeasurementSchema,
    processedTokens: FiniteNonNegativeSchema,
    sessions: NonNegativeSafeIntegerSchema,
    total: FiniteNonNegativeSchema,
    unmeasuredSessions: NonNegativeSafeIntegerSchema,
  }).check(
    pricedAt(
      (group) => group.total,
      (group) => group.priceMeasurement,
    ),
    unmeasuredWithinSessions,
  ),
).check(
  Schema.isMaxLength(MAX_EXECUTIVE_GROUPS),
  uniqueBy((group: { readonly key: string }) => group.key, 'groups with unique keys'),
);

const OverviewViewSchema = Schema.Struct({
  advancedSummary: Schema.NullOr(
    Schema.Struct({ hasPunchcard: Schema.Boolean, hasSessionShape: Schema.Boolean, summary: Schema.String }),
  ),
  executive: Schema.Struct({ harnesses: ExecutiveGroupsSchema, models: ExecutiveGroupsSchema }),
  heatmap: HeatmapSchema,
  previousSummary: Schema.NullOr(FocusedReportSummarySchema),
  punchcard: PunchcardSchema,
  records: OverviewRecordsSchema,
  sessionShape: SessionShapeSchema,
  topSessions: Schema.Array(OverviewSessionItemSchema).check(Schema.isMaxLength(5)),
}).check(
  Schema.makeFilter(
    ({ advancedSummary, punchcard, sessionShape }) => matchesAdvancedSummary(advancedSummary, punchcard, sessionShape),
    { expected: 'an advanced summary that names exactly the included analyses' },
  ),
);

export const FocusedOverviewResultSchema = finiteJson(
  Schema.Struct({
    dateDomain: FocusedDateDomainSchema,
    metadata: Schema.Struct({
      filters: ReportFiltersSchema,
      generatedAt: IsoTimestampSchema,
      omittedRows: NonNegativeSafeIntegerSchema,
      timeZone: ReportTimeZoneSchema,
    }),
    requestFingerprint: Schema.String,
    revision: Schema.String,
    summary: FocusedReportSummarySchema,
    timeline: FocusedTimelineSchema,
    view: OverviewViewSchema,
  }),
);

export const decodeFocusedOverviewResult = decodeOwned(FocusedOverviewResultSchema);
