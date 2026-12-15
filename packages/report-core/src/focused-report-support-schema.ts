import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isRecord } from './datasets';
import { MAX_SUPPORT_ITEMS } from './focused-report-model';
import {
  AnalyticsGroupSchema,
  accepts,
  FiniteNonNegativeSchema,
  FocusedDateDomainSchema,
  finiteJson,
  IsoTimestampSchema,
  NonEmptyStringSchema,
  NonNegativeSafeIntegerSchema,
  presentStringList,
  ReportFiltersSchema,
  ReportTimeZoneSchema,
  UsageReportWarningsSchema,
  uniqueBy,
} from './focused-report-result-schema';
import { containsReportRows, freshnessMatchesGeneration } from './focused-report-validation';
import { parseProviderStatusDataset } from './provider-status';
import { parseUsageReportPayload } from './report-data';
import { decodeOwned } from './schema-boundary';
import { type SessionPresentationRow, SessionPresentationRowSchema } from './session-query';

const FocusedMachineFreshnessSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('unavailable'),
    observedAt: IsoTimestampSchema,
    omittedMachines: NonNegativeSafeIntegerSchema,
    reason: Schema.Literals(['bootstrap-budget', 'not-captured']),
    skippedRows: NonNegativeSafeIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal('available'),
    machines: Schema.Array(
      Schema.Struct({ id: NonEmptyStringSchema, label: NonEmptyStringSchema, lastSeenAt: IsoTimestampSchema }),
    ).check(
      Schema.isMaxLength(MAX_SUPPORT_ITEMS),
      uniqueBy((machine: { readonly id: string }) => machine.id, 'machines with unique IDs'),
    ),
    observedAt: IsoTimestampSchema,
    omittedMachines: NonNegativeSafeIntegerSchema,
    skippedRows: NonNegativeSafeIntegerSchema,
  }),
]);

const decodeFocusedMachineFreshness = decodeOwned(FocusedMachineFreshnessSchema);

const AnalyticsSummarySchema = Schema.Struct({
  averageDurationMs: Schema.NullOr(FiniteNonNegativeSchema),
  byHarness: Schema.Array(AnalyticsGroupSchema),
  byModel: Schema.Array(AnalyticsGroupSchema),
  byProvider: Schema.Array(AnalyticsGroupSchema),
  costPer100Lines: Schema.NullOr(FiniteNonNegativeSchema),
  durationMs: FiniteNonNegativeSchema,
  durationRows: NonNegativeSafeIntegerSchema,
  lineCount: FiniteNonNegativeSchema,
  linesA: FiniteNonNegativeSchema,
  linesD: FiniteNonNegativeSchema,
  meanCost: FiniteNonNegativeSchema,
  medianCost: FiniteNonNegativeSchema,
  pricedCount: NonNegativeSafeIntegerSchema,
  recentSessions: NonNegativeSafeIntegerSchema,
  sessionCount: NonNegativeSafeIntegerSchema,
  tools: FiniteNonNegativeSchema,
  totalCost: FiniteNonNegativeSchema,
  turns: FiniteNonNegativeSchema,
  unpricedCount: NonNegativeSafeIntegerSchema,
});

const BootstrapSupportSchema = Schema.Struct({
  analytics: AnalyticsSummarySchema,
  datasets: Schema.optionalKey(
    Schema.Struct({
      providerStatus: Schema.optionalKey(
        Schema.declare((value: unknown): value is unknown => parseProviderStatusDataset(value) !== null, {
          expected: 'a provider status dataset',
        }),
      ),
    }),
  ),
  filters: ReportFiltersSchema,
  generatedAt: IsoTimestampSchema,
  omittedRows: NonNegativeSafeIntegerSchema,
  timeZone: ReportTimeZoneSchema,
  warnings: Schema.optionalKey(UsageReportWarningsSchema),
});

const decodeSessionPresentationRow = decodeOwned(SessionPresentationRowSchema);

/** At most 100 presentation rows. A declared list: the rows have always been read with holes skipped (and kept). */
const SupportProviderRowsSchema = Schema.declare(
  (value: unknown): value is readonly SessionPresentationRow[] =>
    Array.isArray(value) &&
    value.length <= MAX_SUPPORT_ITEMS &&
    value.every((row) => Result.isSuccess(decodeSessionPresentationRow(row))),
  { expected: 'at most 100 presentation rows' },
);

const FocusedSupportResultSchema = finiteJson(
  Schema.Struct({
    dateDomain: FocusedDateDomainSchema,
    filterOptions: Schema.Struct({
      harness: presentStringList(MAX_SUPPORT_ITEMS),
      machine: Schema.Array(Schema.Struct({ label: NonEmptyStringSchema, value: NonEmptyStringSchema })).check(
        Schema.isMaxLength(MAX_SUPPORT_ITEMS),
        uniqueBy((option: { readonly value: string }) => option.value, 'machine options with unique values'),
      ),
      truncated: Schema.Boolean,
    }),
    machineFreshness: FocusedMachineFreshnessSchema,
    providerRows: SupportProviderRowsSchema,
    requestFingerprint: Schema.String,
    revision: Schema.String,
    support: BootstrapSupportSchema,
    truncation: Schema.Struct({
      filterProjectOmitted: NonNegativeSafeIntegerSchema,
      filterSinceOmitted: NonNegativeSafeIntegerSchema,
      harnessOptionsOmitted: NonNegativeSafeIntegerSchema,
      machineOptionsOmitted: NonNegativeSafeIntegerSchema,
      providerRowsOmitted: NonNegativeSafeIntegerSchema,
      providerStatusesOmitted: NonNegativeSafeIntegerSchema,
      warningsOmitted: NonNegativeSafeIntegerSchema,
    }),
  }).check(
    Schema.makeFilter(
      ({ machineFreshness, support }) => freshnessMatchesGeneration(machineFreshness.observedAt, support.generatedAt),
      {
        expected: 'machine freshness observed at the bootstrap generation timestamp',
      },
    ),
  ),
);

export const decodeFocusedSupportResult = decodeOwned(FocusedSupportResultSchema);

/**
 * Stored report support: a usage report payload without rows (read by `parseUsageReportPayload`, embedded
 * as it is), with an optional machine freshness.
 */
const isFocusedReportSupportShape = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value) || containsReportRows(value)) {
    return false;
  }
  const { machineFreshness: _machineFreshness, ...usageReportSupport } = value;
  return (
    accepts(parseUsageReportPayload)({ ...usageReportSupport, rows: [], tableRows: [] }) &&
    (value.facets === undefined || isRecord(value.facets))
  );
};

export const FocusedReportSupportSchema = Schema.declare(isFocusedReportSupportShape, {
  expected: 'a usage report payload without rows',
}).check(
  Schema.makeFilter(
    (support: Record<string, unknown>) =>
      support.machineFreshness === undefined ||
      Result.isSuccess(decodeFocusedMachineFreshness(support.machineFreshness)),
    { expected: 'a valid machine freshness' },
  ),
);

export const decodeFocusedReportSupport = decodeOwned(FocusedReportSupportSchema);
