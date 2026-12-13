// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127

import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import {
  type AnalyticsGroup,
  type AnalyticsRowInput,
  accumulateLineMeasurement,
  compareAnalyticsKeys,
  createLineMeasurementAccumulator,
  groupAnalytics,
  groupApiPriceMeasurements,
  groupModelAnalytics,
  harnessProviderAnalyticsKey,
  type LineMeasurementAccumulator,
  processedTokensForAnalytics,
} from './analytics';
import { isRecord, parseReportDatasets, withoutRetiredCursorFacet } from './datasets';
import { fnv1a64 } from './fnv1a64';
import { buildTokenFlow, parseTokenFlow, type TokenFlow } from './observatory';
import { parseProjectGroupConfigs } from './project-group';
import {
  type ApiPriceMeasurement,
  apiPriceMeasurement,
  combineApiPriceMeasurements,
  parseApiPriceMeasurement,
} from './provenance';
import { parseProviderStatusDataset } from './provider-status';
import { MAX_SERVED_BOOTSTRAP_BYTES } from './report-budgets';
import { parseUsageReportPayload, type SerializedRow, type UsageReportPayload } from './report-data';
import { type BoundaryIssue, boundaryFailureMessage, decodeOwned } from './schema-boundary';
import { isStrictIsoTimestamp, isUsageReportWarnings } from './serialized-usage-validation';
import { isServedRevision, parseServedRevision } from './served-revision';
import {
  buildSessionCampaignTimelineIdentities,
  buildSessionCampaignViews,
  canonicalSessionQueryFilters,
  enrichSessionPresentationRow,
  fieldValues,
  localTimeCellForTimestamp,
  matchesSessionQuery,
  NormalizedSessionQueryFiltersSchema,
  parseSessionPresentationRow,
  parseSessionQueryRequest,
  type SessionCampaignView,
  type SessionPresentationRow,
  SessionPresentationRowSchema,
  type SessionQueryFilters,
  SessionQueryFiltersSchema,
  type SessionQueryRange,
  SessionQueryRangeSchema,
  sessionCampaignDisplayRow,
  sessionCampaignIdentityForRow,
  sessionModelKeys,
  sessionOriginLabel,
} from './session-query';
import { isReportTimeZone } from './time-zone';
import { isOriginProvenanceKind, type OriginProvenanceKind } from './types';
import {
  codexForkUsageOwnedByRoot,
  usageModelSegmentApiPriceMeasurement,
  usageRowApiPriceMeasurement,
  usageRowModelApiPriceMeasurements,
  usageRowModelContributions,
} from './usage-row';

export interface FocusedMachineFreshnessEntry {
  id: string;
  label: string;
  lastSeenAt: string;
}

export type FocusedMachineFreshness =
  | {
      kind: 'available';
      machines: readonly FocusedMachineFreshnessEntry[];
      observedAt: string;
      omittedMachines: number;
      skippedRows: number;
    }
  | {
      kind: 'unavailable';
      observedAt: string;
      omittedMachines: number;
      reason: 'bootstrap-budget' | 'not-captured';
      skippedRows: number;
    };

export type FocusedReportSupport = Omit<UsageReportPayload, 'rows' | 'tableRows'> & {
  machineFreshness?: FocusedMachineFreshness;
};
export type FocusedBootstrapSupport = Pick<
  FocusedReportSupport,
  'analytics' | 'filters' | 'generatedAt' | 'omittedRows' | 'timeZone' | 'warnings'
> & {
  datasets?: Pick<NonNullable<FocusedReportSupport['datasets']>, 'providerStatus'>;
};

export interface FocusedReportQueryScope {
  filters: SessionQueryFilters;
  range: SessionQueryRange;
  revision: string;
}

export const focusedTimelineDimensionDefinitions = [
  { label: 'Campaign', value: 'campaign' },
  { label: 'Harness', value: 'harness' },
  { label: 'Machine', value: 'machine' },
  { label: 'Model', value: 'model' },
  { label: 'Origin', value: 'origin' },
  { label: 'Provider', value: 'provider' },
  { label: 'Project', value: 'project' },
] as const;
export type FocusedTimelineDimension = (typeof focusedTimelineDimensionDefinitions)[number]['value'];
export const focusedTimelineDimensions: readonly FocusedTimelineDimension[] = focusedTimelineDimensionDefinitions.map(
  ({ value }) => value,
);
const focusedTimelineDimensionSet = new Set<string>(focusedTimelineDimensions);
export const isFocusedTimelineDimension = (value: unknown): value is FocusedTimelineDimension =>
  typeof value === 'string' && focusedTimelineDimensionSet.has(value);
export const focusedTimelineDimensionLabel = (dimension: FocusedTimelineDimension): string =>
  focusedTimelineDimensionDefinitions.find(({ value }) => value === dimension)?.label ?? dimension;
export type FocusedTimelineGranularity = 'day' | 'month' | 'week';

export interface FocusedDateDomain {
  first: string;
  last: string;
}

export interface FocusedOverviewRequest {
  includeAdvanced: boolean;
  /** Ask for the per-bucket counts. Earlier clients validate the exact keys of each bucket. */
  includeCounterCoverage?: true;
  query: FocusedReportQueryScope;
  timeline: { dimension: FocusedTimelineDimension; granularity: FocusedTimelineGranularity };
}

// A partition request without Observatory asks only for counts. The standard
// breakdown groups and context remain empty, avoiding analytics on each keystroke.
// An empty list asks for the value suggestions of every dimension. One or two
// dimensions request counts for those levels over the complete filtered set.
export interface FocusedBreakdownRequest {
  includeObservatory?: true;
  partition?: readonly FocusedTimelineDimension[];
  partitionText?: string;
  query: FocusedReportQueryScope;
}

export interface FocusedRevisionRequest {
  revision: string;
}

export interface FocusedReportSummary {
  actualCost: number;
  cacheRead: number;
  cacheWrite: number;
  costQuota: number;
  fresh: number;
  meanCost: number;
  /** Sessions with counters and no unpriced tokens. The mean still uses pricedSessions. */
  pricedMeasuredSessions?: number;
  pricedSessions: number;
  priceMeasurement: ApiPriceMeasurement;
  rtkInput: number;
  rtkOutput: number;
  rtkSaved: number;
  rtkSessions: number;
  sessionCount: number;
  tokIn: number;
  tokOut: number;
  tools: number;
  totalCost: number;
  turns: number;
  unknownActual: number;
  /** Sessions among `sessionCount` without token counters, as `unmeasuredSessionCount` counts them (ADR 0118). */
  unmeasuredSessions: number;
}

export interface FocusedTimelineBucketEntry {
  cost: number;
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  tokens: number;
}

export interface FocusedTimelineGapCause {
  kind: OriginProvenanceKind;
  sessions: number;
}

export interface FocusedTimelineGap {
  causes: FocusedTimelineGapCause[];
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  tokens: number;
  total: number;
}

export interface FocusedTimelineBucket {
  byKey: Record<string, FocusedTimelineBucketEntry>;
  date: string;
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  tokens: number;
  total: number;
  unclassified: FocusedTimelineGap | null;
}

/** One named member of an aggregated `Other` timeline series, for disclosure only. */
export interface FocusedTimelineMemberSummary {
  label: string;
  sessions: number;
  total: number;
}

export interface FocusedTimelineSeries {
  key: string;
  label: string;
  /** Present only when rows of this key carried more than one label; the label shown is the smallest. */
  labelConflict?: true;
  memberKeys?: string[];
  /** Present only on an aggregated series, and bounded: the highest-ranked members. */
  memberSummaries?: FocusedTimelineMemberSummary[];
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  tokens: number;
  total: number;
}

/**
 * Totals of exactly the local days a request's range covers, so a window figure never borrows the
 * days outside the range that a week or month bucket also holds.
 */
export interface FocusedTimelineRangeTotals {
  byKey: Record<string, FocusedTimelineBucketEntry>;
  /** Local `YYYY-MM-DD` of the range start, or of the first activity day when the range opens there. */
  firstDay: string;
  /** Local `YYYY-MM-DD` of the range end, or of the last activity day when the range is open there. */
  lastDay: string;
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  tokens: number;
  total: number;
  unclassified: FocusedTimelineGap | null;
}

export interface FocusedTimelineData {
  buckets: FocusedTimelineBucket[];
  dimension: FocusedTimelineDimension;
  first: string;
  grandSessions: number;
  grandTokens: number;
  grandTotal: number;
  granularity: FocusedTimelineGranularity;
  last: string;
  maxBucketSessions: number;
  maxBucketTokens: number;
  maxBucketTotal: number;
  priceMeasurement: ApiPriceMeasurement;
  /** Totals of the requested range's local days; null when the request has no range bound. */
  rangeTotals: FocusedTimelineRangeTotals | null;
  series: FocusedTimelineSeries[];
  unclassified: FocusedTimelineGap | null;
}

/** A storage-side timeline subtotal for one local calendar day and series key. */
export type FocusedTimelineAggregate =
  | {
      cost: number;
      kind: 'series';
      key: string;
      label: string;
      /** Set by a storage read that already folded more than one label of this key into `label`. */
      labelConflict?: true;
      priceMeasurement: ApiPriceMeasurement;
      sessions: number;
      time: number;
      tokens: number;
    }
  | {
      cause?: OriginProvenanceKind;
      cost: number;
      kind: 'unclassified';
      priceMeasurement: ApiPriceMeasurement;
      sessions: number;
      time: number;
      tokens: number;
    };

export interface FocusedOverviewResult {
  dateDomain: FocusedDateDomain | null;
  metadata: Pick<FocusedReportSupport, 'filters' | 'generatedAt' | 'omittedRows' | 'timeZone'>;
  requestFingerprint: string;
  revision: string;
  summary: FocusedReportSummary;
  timeline: FocusedTimelineData | null;
  view: FocusedOverviewView;
}

export interface FocusedHeatDay {
  cost: number;
  date: string;
  level: number;
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  unmeasuredSessions?: number;
}

export interface FocusedCalendarHeatmap {
  monthLabels: string[];
  todayKey: string;
  weeks: { days: (FocusedHeatDay | null)[] }[];
}

/** A storage-side subtotal for one local calendar day. */
export interface FocusedDayAggregate {
  cost: number;
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  time: number;
  unmeasuredSessions?: number;
}

/** A storage-side subtotal for one local weekday/hour cell. */
export interface FocusedPunchcardAggregate {
  cost: number;
  day: number;
  hour: number;
  sessions: number;
}

export interface FocusedOverviewSessionItem {
  costApprox: number;
  costKnown: boolean;
  durationMs: number | null;
  harness: string;
  kind: 'campaign' | 'session';
  label: string;
  row: SessionPresentationRow;
  sessionCount: number;
  /** Sessions among `sessionCount` without token counters, as `unmeasuredSessionCount` counts them (ADR 0118). */
  unmeasuredSessions: number;
}

export interface FocusedSessionShape {
  harnesses: string[];
  harnessSummaries: {
    costMax: number;
    costMin: number;
    durationMax: number;
    durationMin: number;
    groups: number;
    harness: string;
    sessions: number;
  }[];
  outliers: FocusedOverviewSessionItem[];
  points: (FocusedOverviewSessionItem & { aggregateCount: number })[];
  totalPoints: number;
  xDomain: { max: number; min: number };
  xTicks: { label: string; value: number }[];
  yDomain: { max: number; min: number };
  yTicks: { label: string; value: number }[];
}

export interface FocusedOverviewRecords {
  busiest: { cost: number; date: string; sessions: number; unmeasuredSessions?: number } | null;
  longest: FocusedOverviewSessionItem | null;
  streak: number;
  streakEnd: string | null;
  topCost: FocusedOverviewSessionItem | null;
}

export interface FocusedExecutiveGroup {
  key: string;
  label: string;
  priceMeasurement: ApiPriceMeasurement;
  processedTokens: number;
  sessions: number;
  total: number;
  /** Sessions among `sessions` without token counters, as `unmeasuredSessionCount` counts them (ADR 0118). */
  unmeasuredSessions: number;
}

export interface FocusedExecutiveOverview {
  harnesses: FocusedExecutiveGroup[];
  models: FocusedExecutiveGroup[];
}

export interface FocusedPunchcard {
  cells: { cost: number; sessions: number; unmeasuredSessions?: number }[][];
  maxSessions: number;
}

export interface FocusedOverviewView {
  advancedSummary: { hasPunchcard: boolean; hasSessionShape: boolean; summary: string } | null;
  executive: FocusedExecutiveOverview;
  heatmap: FocusedCalendarHeatmap | null;
  previousSummary: FocusedReportSummary | null;
  punchcard: FocusedPunchcard | null;
  records: FocusedOverviewRecords | null;
  sessionShape: FocusedSessionShape | null;
  topSessions: FocusedOverviewSessionItem[];
}

export interface FocusedProjectGroup extends LineMeasurementAccumulator {
  cache: number;
  cost: number;
  fresh: number;
  key: string;
  label: string;
  /** Sessions whose own model has a price (`row.costKnown`), as `AnalyticsGroup.priced` counts them. */
  priced: number;
  /** The project's price measurement: partial only when a session has tokens on a model without a price. */
  priceMeasurement: ApiPriceMeasurement;
  sessions: number;
  tools: number;
  turns: number;
  /** Sessions among `sessions` without token counters, as `unmeasuredSessionCount` counts them (ADR 0118). */
  unmeasuredSessions: number;
}

/**
 * One group of a Breakdown answer, computed per request and never stored: the analytics group (its counts keep
 * counting a session by its own price flag), the group's price measurement, which alone says whether its API
 * value is a lower bound (ADR 0018), and its sessions without token counters (ADR 0118), which exclude the Codex
 * forks whose usage a measured root of the same group holds (`AnalyticsGroup.usageUnavailable` counts them).
 */
export type FocusedBreakdownGroup = AnalyticsGroup & {
  priceMeasurement: ApiPriceMeasurement;
  unmeasuredSessions: number;
};

export const MAX_SELECTION_GROUPS = 200;
const SelectionGroupSchema = Schema.Struct({
  dimension: Schema.Literals(focusedTimelineDimensions),
  key: Schema.NullOr(Schema.String),
  label: Schema.String,
  parent: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sessions: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
});
export type SelectionGroup = typeof SelectionGroupSchema.Type;
export interface FocusedBreakdownResult {
  context: {
    projectGroupConfigs?: NonNullable<FocusedReportSupport['projectGroupConfigs']>;
    projectGroups?: NonNullable<FocusedReportSupport['projectGroups']>;
    warnings?: NonNullable<FocusedReportSupport['warnings']>;
  };
  groups: {
    harnesses: FocusedBreakdownGroup[];
    harnessProviders: FocusedBreakdownGroup[];
    models: FocusedBreakdownGroup[];
    projects: FocusedProjectGroup[];
    providers: FocusedBreakdownGroup[];
  };
  partitions?: readonly SelectionGroup[];
  requestFingerprint: string;
  revision: string;
  tokenFlow?: TokenFlow;
}

export interface FocusedFilterOption {
  label: string;
  value: string;
}

export interface FocusedSupportResult {
  dateDomain: FocusedDateDomain | null;
  filterOptions: { harness: string[]; machine: FocusedFilterOption[]; truncated: boolean };
  machineFreshness: FocusedMachineFreshness;
  providerRows: SessionPresentationRow[];
  requestFingerprint: string;
  revision: string;
  support: FocusedBootstrapSupport;
  truncation: {
    filterProjectOmitted: number;
    filterSinceOmitted: number;
    harnessOptionsOmitted: number;
    machineOptionsOmitted: number;
    providerRowsOmitted: number;
    providerStatusesOmitted: number;
    warningsOmitted: number;
  };
}

export interface FocusedSupportSourceOmissions {
  harnessOptionsOmitted?: number;
  machineOptionsOmitted?: number;
  providerRowsOmitted?: number;
}

export interface FocusedSupportProjectionOptions {
  dateDomain?: FocusedDateDomain | null;
  providerRows?: SessionPresentationRow[];
  sourceOmissions?: FocusedSupportSourceOmissions;
}

export type FocusedReportQueryKind = 'breakdown' | 'overview' | 'support';
export type FocusedReportQueryResult = FocusedBreakdownResult | FocusedOverviewResult | FocusedSupportResult;

const MAX_EXECUTIVE_GROUPS = 5;
const OTHER_EXECUTIVE_GROUP_KEY = '__ai_usage_other__';
const MAX_TIMELINE_SERIES = 12;
const OTHER_TIMELINE_SERIES_KEY = '__ai_usage_other__';
/**
 * How many of the aggregated tail's members the `Other` series names. The keys
 * already travel in `memberKeys`; these add a display label and totals so a
 * reader can see what the series contains. They are bounded because a
 * pathological store can push hundreds of categories into that tail.
 */
const OTHER_MEMBER_SUMMARY_LIMIT = 10;
const focusedTimelineGranularities = ['day', 'month', 'week'] as const satisfies readonly FocusedTimelineGranularity[];
const timelineGranularities = new Set<FocusedTimelineGranularity>(focusedTimelineGranularities);

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
};

const assertExactKeys = (value: Record<string, unknown>, keys: readonly string[], label: string): void => {
  const allowed = new Set(keys);
  if (Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error(`${label} has unknown or missing fields`);
  }
};

const parseRevision = (value: unknown): string => parseServedRevision(value, 'revision');

// ---------------------------------------------------------------------------------------------------
// Request schemas. They decide whether a request is valid; the parsers then build the request from the
// value they were given. A refused request keeps its message: the checks run in the order they always
// have, after the schema refused it (the fallback, never reached while the two agree, names the first
// schema issue).
// ---------------------------------------------------------------------------------------------------

const ServedRevisionSchema = Schema.declare((value: unknown): value is string => isServedRevision(value), {
  expected: 'a canonical opaque identifier',
});

/** The scope every focused read shares: the Session filters and range at one served revision. */
const FocusedReportQueryScopeInputSchema = Schema.Struct({
  filters: SessionQueryFiltersSchema,
  range: SessionQueryRangeSchema,
  revision: ServedRevisionSchema,
});

type FocusedReportQueryScopeInput = (typeof FocusedReportQueryScopeInputSchema)['Type'];

const decodeFocusedReportQueryScope = decodeOwned(FocusedReportQueryScopeInputSchema);

/** The scope a valid input reads as, normalized as a Session query normalizes its filters. */
const buildFocusedReportQueryScope = (scope: FocusedReportQueryScopeInput): FocusedReportQueryScope => {
  const parsed = parseSessionQueryRequest({
    cursor: null,
    filters: scope.filters,
    pageSize: 1,
    range: scope.range,
    revision: scope.revision,
    sort: [{ desc: true, id: 'date' }],
  });
  return { filters: parsed.filters, range: parsed.range, revision: parsed.revision };
};

/** A scope once normalized: its query carries no bound, as a normalized Session query's does not. */
const NormalizedFocusedReportQueryScopeSchema = Schema.Struct({
  ...FocusedReportQueryScopeInputSchema.fields,
  filters: NormalizedSessionQueryFiltersSchema,
});

const decodeNormalizedFocusedReportQueryScope = decodeOwned(NormalizedFocusedReportQueryScopeSchema);

/** The scope as `parseFocusedReportQueryScope` returns it: decided by the same schema, normalized by the same build. */
const FocusedReportQueryScopeSchema = FocusedReportQueryScopeInputSchema.pipe(
  Schema.decodeTo(
    // A normalized scope has the shape of a scope, its query unbounded.
    Schema.declare(
      (value: unknown): value is FocusedReportQueryScope =>
        Result.isSuccess(decodeNormalizedFocusedReportQueryScope(value)),
      { expected: 'a normalized focused report scope' },
    ),
    SchemaTransformation.transform<FocusedReportQueryScope, FocusedReportQueryScopeInput>({
      decode: (scope) => buildFocusedReportQueryScope(scope),
      encode: (scope) => scope,
    }),
  ),
);

const refuseFocusedReportQueryScope = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'focused report query');
  assertExactKeys(record, ['filters', 'range', 'revision'], 'focused report query');
  parseSessionQueryRequest({
    cursor: null,
    filters: record.filters,
    pageSize: 1,
    range: record.range,
    revision: record.revision,
    sort: [{ desc: true, id: 'date' }],
  });
  throw new Error(boundaryFailureMessage('focused report query', issues));
};

export const parseFocusedReportQueryScope = (value: unknown): FocusedReportQueryScope => {
  const decoded = decodeFocusedReportQueryScope(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedReportQueryScope(value, decoded.failure);
  }
  return buildFocusedReportQueryScope(value as FocusedReportQueryScopeInput);
};

/** An overview request, its scope normalized as the parser normalizes it. Exported for the web contract. */
export const FocusedOverviewRequestSchema = Schema.Struct({
  includeAdvanced: Schema.Boolean,
  includeCounterCoverage: Schema.optionalKey(Schema.Literal(true)),
  query: FocusedReportQueryScopeSchema,
  timeline: Schema.Struct({
    dimension: Schema.Literals(focusedTimelineDimensions),
    granularity: Schema.Literals(focusedTimelineGranularities),
  }),
});

const decodeFocusedOverviewRequest = decodeOwned(FocusedOverviewRequestSchema);

const refuseFocusedOverviewRequest = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'overview request');
  assertAllowedKeys(record, ['includeAdvanced', 'query', 'timeline'], ['includeCounterCoverage'], 'overview request');
  if (typeof record.includeAdvanced !== 'boolean') {
    throw new Error('overview request includeAdvanced must be a boolean');
  }
  const timeline = requireRecord(record.timeline, 'timeline');
  assertExactKeys(timeline, ['dimension', 'granularity'], 'timeline');
  if (
    !(
      isFocusedTimelineDimension(timeline.dimension) &&
      timelineGranularities.has(timeline.granularity as FocusedTimelineGranularity)
    )
  ) {
    throw new Error('timeline contains an unsupported dimension or granularity');
  }
  parseFocusedReportQueryScope(record.query);
  throw new Error(boundaryFailureMessage('overview request', issues));
};

export const parseFocusedOverviewRequest = (value: unknown): FocusedOverviewRequest => {
  const decoded = decodeFocusedOverviewRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedOverviewRequest(value, decoded.failure);
  }
  const request = value as Omit<FocusedOverviewRequest, 'query'> & { readonly query: FocusedReportQueryScopeInput };
  return {
    includeAdvanced: request.includeAdvanced,
    ...(request.includeCounterCoverage ? { includeCounterCoverage: true } : {}),
    query: buildFocusedReportQueryScope(request.query),
    timeline: { dimension: request.timeline.dimension, granularity: request.timeline.granularity },
  };
};

const FocusedBreakdownRequestInputSchema = Schema.Struct({
  partitionText: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  partition: Schema.optionalKey(
    Schema.Array(Schema.Literals(focusedTimelineDimensions)).check(
      Schema.isMaxLength(2),
      Schema.makeFilter((values) => new Set(values).size === values.length, {
        expected: 'distinct grouping dimensions',
      }),
    ),
  ),
  includeObservatory: Schema.optional(Schema.Literal(true)),
  query: FocusedReportQueryScopeInputSchema,
});

type FocusedBreakdownRequestInput = (typeof FocusedBreakdownRequestInputSchema)['Type'];

const decodeFocusedBreakdownRequest = decodeOwned(FocusedBreakdownRequestInputSchema);

const decodeNormalizedFocusedBreakdownRequest = decodeOwned(
  Schema.Struct({ ...FocusedBreakdownRequestInputSchema.fields, query: NormalizedFocusedReportQueryScopeSchema }),
);

const buildFocusedBreakdownRequest = (request: FocusedBreakdownRequestInput): FocusedBreakdownRequest => ({
  query: buildFocusedReportQueryScope(request.query),
  ...(request.partition ? { partition: request.partition } : {}),
  ...(request.partitionText ? { partitionText: request.partitionText } : {}),
  ...(request.includeObservatory === true ? { includeObservatory: true } : {}),
});

/** A breakdown request as `parseFocusedBreakdownRequest` returns it. Exported for the web contract. */
export const FocusedBreakdownRequestSchema = FocusedBreakdownRequestInputSchema.pipe(
  Schema.decodeTo(
    // A normalized request has the shape of a request, its query unbounded.
    Schema.declare(
      (value: unknown): value is FocusedBreakdownRequest =>
        Result.isSuccess(decodeNormalizedFocusedBreakdownRequest(value)),
      { expected: 'a normalized breakdown request' },
    ),
    SchemaTransformation.transform<FocusedBreakdownRequest, FocusedBreakdownRequestInput>({
      decode: (request) => buildFocusedBreakdownRequest(request),
      encode: (request) => request,
    }),
  ),
);

const refuseFocusedBreakdownRequest = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'breakdown request');
  assertAllowedKeys(record, ['query'], ['includeObservatory', 'partition', 'partitionText'], 'breakdown request');
  if (record.includeObservatory !== undefined && record.includeObservatory !== true) {
    throw new Error('Invalid observatory request');
  }
  parseFocusedReportQueryScope(record.query);
  throw new Error(boundaryFailureMessage('breakdown request', issues));
};

export const parseFocusedBreakdownRequest = (value: unknown): FocusedBreakdownRequest => {
  const decoded = decodeFocusedBreakdownRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedBreakdownRequest(value, decoded.failure);
  }
  return buildFocusedBreakdownRequest(value as FocusedBreakdownRequestInput);
};

/** A request for the support of one served revision. Exported for the web contract. */
export const FocusedRevisionRequestSchema = Schema.Struct({ revision: ServedRevisionSchema });

const decodeFocusedRevisionRequest = decodeOwned(FocusedRevisionRequestSchema);

export const parseFocusedRevisionRequest = (value: unknown): FocusedRevisionRequest => {
  const decoded = decodeFocusedRevisionRequest(value);
  if (Result.isFailure(decoded)) {
    const record = requireRecord(value, 'focused revision request');
    assertExactKeys(record, ['revision'], 'focused revision request');
    parseRevision(record.revision);
    throw new Error(boundaryFailureMessage('focused revision request', decoded.failure));
  }
  return { revision: (value as FocusedRevisionRequest).revision };
};

const fingerprint = (kind: FocusedReportQueryKind, scope: unknown): string =>
  `focused-${kind}-v1:${fnv1a64(JSON.stringify(scope))}`;

// Each fingerprint hashes the parsed request rebuilt with its keys in one fixed order, so the text never
// depends on the order in which a parsed (or decoded) object holds its keys.
const canonicalFocusedScope = (scope: FocusedReportQueryScope) => ({
  filters: canonicalSessionQueryFilters(scope.filters),
  range: { from: scope.range.from, to: scope.range.to },
  revision: scope.revision,
});

export const focusedOverviewFingerprint = (input: FocusedOverviewRequest): string => {
  const request = parseFocusedOverviewRequest(input);
  return fingerprint('overview', {
    includeAdvanced: request.includeAdvanced,
    ...(request.includeCounterCoverage ? { includeCounterCoverage: true } : {}),
    query: canonicalFocusedScope(request.query),
    timeline: { dimension: request.timeline.dimension, granularity: request.timeline.granularity },
  });
};

export const focusedBreakdownFingerprint = (input: FocusedBreakdownRequest): string => {
  const request = parseFocusedBreakdownRequest(input);
  return fingerprint('breakdown', {
    query: canonicalFocusedScope(request.query),
    ...(request.partition ? { partition: request.partition } : {}),
    ...(request.partitionText ? { partitionText: request.partitionText } : {}),
    ...(request.includeObservatory === true ? { includeObservatory: true } : {}),
  });
};

export const focusedRevisionFingerprint = (kind: 'support', input: FocusedRevisionRequest): string =>
  fingerprint(kind, { revision: parseFocusedRevisionRequest(input).revision });

export const matchesFocusedReportQuery = (
  row: SessionPresentationRow,
  query: FocusedReportQueryScope,
  timeZone = 'UTC',
): boolean => matchesSessionQuery(row, query, timeZone);

const emptySummary = (): FocusedReportSummary => ({
  actualCost: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costQuota: 0,
  fresh: 0,
  meanCost: 0,
  priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
  pricedSessions: 0,
  rtkInput: 0,
  rtkOutput: 0,
  rtkSaved: 0,
  rtkSessions: 0,
  sessionCount: 0,
  tokIn: 0,
  tokOut: 0,
  tools: 0,
  totalCost: 0,
  turns: 0,
  unknownActual: 0,
  unmeasuredSessions: 0,
});

/** One session of an aggregate, as the unmeasured count reads it (the SQLite engine reads the same served columns). */
export interface UnmeasuredSessionFacts {
  /** The served campaign of the session (`campaign_key`), or null when it has none. */
  readonly campaignKey: string | null;
  /** The session is its campaign's root (`campaign_root`), resolved over every row of the revision. */
  readonly campaignRoot: boolean;
  /** `codexForkUsageOwnedByRoot` holds for the session. */
  readonly rootOwnedFork: boolean;
  /** The harness recorded no token counters for the session (`usage_unavailable`). */
  readonly usageUnavailable: boolean;
}

/**
 * The sessions of one aggregate without token counters (ADR 0118): every usage-unavailable session, except a
 * Codex fork whose usage its root owns when that campaign root is a session of the same aggregate and is
 * measured. Its zeros mean "counted in the root", so it lowers nothing.
 */
export const unmeasuredSessionCount = (sessions: readonly UnmeasuredSessionFacts[]): number => {
  const measuredRoots = new Set<string>();
  for (const session of sessions) {
    if (session.campaignRoot && !session.usageUnavailable && session.campaignKey !== null) {
      measuredRoots.add(session.campaignKey);
    }
  }
  let unmeasured = 0;
  for (const session of sessions) {
    const covered =
      session.rootOwnedFork &&
      !session.campaignRoot &&
      session.campaignKey !== null &&
      measuredRoots.has(session.campaignKey);
    if (session.usageUnavailable && !covered) {
      unmeasured++;
    }
  }
  return unmeasured;
};

/** Each row's served campaign, keyed by row id, as the served revision writes `campaign_key` and `campaign_root`. */
type CampaignMembership = ReadonlyMap<string, { readonly key: string; readonly root: boolean }>;

const campaignMembership = (campaigns: readonly SessionCampaignView[]): CampaignMembership => {
  const membership = new Map<string, { key: string; root: boolean }>();
  for (const campaign of campaigns) {
    for (const row of campaign.allRows) {
      membership.set(row.rowId, { key: campaign.campaignKey, root: row === campaign.root });
    }
  }
  return membership;
};

const unmeasuredSessionsIn = (rows: readonly SessionPresentationRow[], membership: CampaignMembership): number =>
  unmeasuredSessionCount(
    rows.map((row) => {
      const campaign = membership.get(row.rowId);
      const usageUnavailable = row.usageUnavailable === true;
      return {
        campaignKey: campaign?.key ?? null,
        campaignRoot: campaign?.root ?? false,
        rootOwnedFork: codexForkUsageOwnedByRoot({
          costKnown: row.costKnown,
          harness: row.source?.harnessKey ?? '',
          hasModelSegments: row.modelSegments !== undefined,
          hasParent: row.source?.parentSourceSessionId != null,
          usageUnavailable,
        }),
        usageUnavailable,
      };
    }),
  );

export const buildFocusedReportSummary = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
  includeCounterCoverage = false,
): FocusedReportSummary => {
  const summary = emptySummary();
  summary.unmeasuredSessions = unmeasuredSessionsIn(rows, membership);
  const priceMeasurements: ApiPriceMeasurement[] = [];
  let fullyPricedCost = 0;
  let unpriced = 0;
  for (const row of rows) {
    summary.sessionCount++;
    const measurement = usageRowApiPriceMeasurement(row);
    priceMeasurements.push(measurement);
    if (!row.usageUnavailable && measurement.state === 'partially measured') {
      unpriced++;
    }
    if (row.costKnown) {
      fullyPricedCost += row.costApprox;
      summary.pricedSessions++;
    }
    summary.actualCost += row.costActual ?? 0;
    summary.costQuota += row.costQuota ?? 0;
    summary.unknownActual += row.costActual === null ? 1 : 0;
    summary.fresh += row.freshTokens;
    summary.cacheRead += row.tokCr;
    summary.cacheWrite += row.tokCw;
    summary.tokIn += row.tokIn;
    summary.tokOut += row.tokOut;
    summary.rtkSaved += row.rtkSavedTokens ?? 0;
    summary.rtkInput += row.rtkInputTokens ?? 0;
    summary.rtkOutput += row.rtkOutputTokens ?? 0;
    summary.rtkSessions += row.rtkSavedTokens ? 1 : 0;
    summary.turns += row.turns;
    summary.tools += row.tools;
  }
  summary.priceMeasurement = combineApiPriceMeasurements(priceMeasurements);
  if (includeCounterCoverage) {
    summary.pricedMeasuredSessions = summary.sessionCount - summary.unmeasuredSessions - unpriced;
  }
  summary.totalCost = summary.priceMeasurement.knownCost;
  summary.meanCost = fullyPricedCost / (summary.pricedSessions || 1);
  return summary;
};

const startOfDay = (date: Date): Date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const shiftDays = (date: Date, days: number): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const bucketStartFor = (date: Date, granularity: FocusedTimelineGranularity): Date => {
  const day = startOfDay(date);
  if (granularity === 'week') {
    return shiftDays(day, -((day.getDay() + 6) % 7));
  }
  return granularity === 'month' ? new Date(day.getFullYear(), day.getMonth(), 1) : day;
};
const nextBucketStart = (date: Date, granularity: FocusedTimelineGranularity): Date => {
  if (granularity === 'week') {
    return shiftDays(date, 7);
  }
  return granularity === 'month' ? new Date(date.getFullYear(), date.getMonth() + 1, 1) : shiftDays(date, 1);
};
const dateKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export interface FocusedTimelineIdentity {
  key: string;
  label: string;
}

export const focusedTimelineIdentityForRow = (
  row: SessionPresentationRow,
  dimension: FocusedTimelineDimension,
  campaignIdentity: FocusedTimelineIdentity | undefined,
): FocusedTimelineIdentity | undefined => {
  // biome-ignore lint/style/useDefaultSwitchClause: Exhaustive by type so a future dimension fails compilation.
  switch (dimension) {
    case 'campaign':
      return campaignIdentity ?? { key: `session:${row.rowId}`, label: row.sessionLabel };
    case 'harness':
      return { key: row.harness, label: row.harness };
    case 'machine': {
      const key = row.source?.machineId ?? '';
      const label = row.source?.machineLabel ?? '';
      return { key, label: label || 'Unknown machine' };
    }
    case 'model':
      return { key: row.modelKey, label: row.modelKey };
    case 'origin':
      return row.origin === undefined ? undefined : { key: row.origin, label: sessionOriginLabel(row.origin) };
    case 'project':
      return { key: row.projectKey, label: row.projectLabel };
    case 'provider':
      return { key: row.providerDisplay, label: row.providerDisplay };
  }
};

const timelineAggregatesForRow = (
  row: SessionPresentationRow,
  dimension: FocusedTimelineDimension,
  campaignIdentity: FocusedTimelineIdentity | undefined,
): FocusedTimelineAggregate[] => {
  const time = row.activeTime;
  if (time === null) {
    return [];
  }
  if (dimension === 'model') {
    const contributions = usageRowModelContributions(row);
    const priceMeasurements = usageRowModelApiPriceMeasurements(row);
    const sessionKey = contributions.some(({ key }) => key === row.modelKey) ? row.modelKey : contributions[0]?.key;
    return contributions.map((contribution) => ({
      cost: contribution.costApprox,
      key: contribution.key,
      kind: 'series' as const,
      label: contribution.key,
      priceMeasurement: priceMeasurements.get(contribution.key) ?? usageModelSegmentApiPriceMeasurement(contribution),
      sessions: contribution.key === sessionKey ? 1 : 0,
      time,
      tokens: processedTokensForAnalytics({
        cache: contribution.tokCr,
        fresh: contribution.tokCw + contribution.tokIn + contribution.tokOut,
      }),
    }));
  }
  const priceMeasurement = usageRowApiPriceMeasurement(row);
  const tokens = processedTokensForAnalytics({
    cache: row.tokCr,
    fresh: row.tokCw + row.tokIn + row.tokOut,
  });
  if (dimension === 'origin' && row.origin === undefined) {
    return [
      {
        ...(row.originProvenance === undefined ? {} : { cause: row.originProvenance }),
        cost: priceMeasurement.knownCost,
        kind: 'unclassified',
        priceMeasurement,
        sessions: 1,
        time,
        tokens,
      },
    ];
  }
  const identity = focusedTimelineIdentityForRow(row, dimension, campaignIdentity);
  if (identity === undefined) {
    return [];
  }
  return [
    {
      cost: priceMeasurement.knownCost,
      key: identity.key,
      kind: 'series',
      label: identity.label,
      priceMeasurement,
      sessions: 1,
      time,
      tokens,
    },
  ];
};

const addTimelineGap = (
  current: FocusedTimelineGap | null,
  aggregate: Extract<FocusedTimelineAggregate, { kind: 'unclassified' }>,
): FocusedTimelineGap => {
  const causes = current ? [...current.causes] : [];
  if (aggregate.cause !== undefined) {
    const existing = causes.find((cause) => cause.kind === aggregate.cause);
    if (existing) {
      existing.sessions += aggregate.sessions;
    } else {
      causes.push({ kind: aggregate.cause, sessions: aggregate.sessions });
    }
  }
  return {
    causes,
    priceMeasurement: combineApiPriceMeasurements([
      current?.priceMeasurement ?? apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      aggregate.priceMeasurement,
    ]),
    sessions: (current?.sessions ?? 0) + aggregate.sessions,
    tokens: (current?.tokens ?? 0) + aggregate.tokens,
    total: (current?.total ?? 0) + aggregate.cost,
  };
};

const emptyTimelineEntry = (): FocusedTimelineBucketEntry => ({
  cost: 0,
  priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
  sessions: 0,
  tokens: 0,
});

const addTimelineEntry = (entry: FocusedTimelineBucketEntry, addition: FocusedTimelineBucketEntry): void => {
  entry.cost += addition.cost;
  entry.priceMeasurement = combineApiPriceMeasurements([entry.priceMeasurement, addition.priceMeasurement]);
  entry.sessions += addition.sessions;
  entry.tokens += addition.tokens;
};

const isLocalDayStart = (date: Date): boolean =>
  date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0 && date.getMilliseconds() === 0;

const isLocalDayEnd = (date: Date): boolean =>
  date.getHours() === 23 && date.getMinutes() === 59 && date.getSeconds() === 59 && date.getMilliseconds() === 999;

/**
 * The local days a range covers, when day totals can equal it. Aggregates are clipped by local day
 * key, not by instant, which keeps the pure path (exact times) and SQLite (day-stamped aggregates) in
 * parity; that is exact only for local-day bounds, which is what the web sends. A request with no
 * bound, or with a bound inside a day (the summary filters on the exact instant), gets none. An open
 * side ends at the activity extent, and never before the closed side, so a range past all activity
 * reads as one empty day instead of an inverted span.
 */
const timelineRangeDays = (
  range: SessionQueryRange,
  firstTime: number,
  lastTime: number,
): { firstDay: string; lastDay: string } | null => {
  if (range.from === null && range.to === null) {
    return null;
  }
  const from = range.from === null ? null : new Date(range.from);
  const to = range.to === null ? null : new Date(range.to);
  if ((from !== null && !isLocalDayStart(from)) || (to !== null && !isLocalDayEnd(to))) {
    return null;
  }
  if (from !== null && to !== null) {
    return { firstDay: dateKey(from), lastDay: dateKey(to) };
  }
  if (from !== null) {
    const firstDay = dateKey(from);
    const lastActivityDay = dateKey(new Date(lastTime));
    return { firstDay, lastDay: lastActivityDay < firstDay ? firstDay : lastActivityDay };
  }
  const lastDay = dateKey(to ?? new Date(lastTime));
  const firstActivityDay = dateKey(new Date(firstTime));
  return { firstDay: firstActivityDay > lastDay ? lastDay : firstActivityDay, lastDay };
};

const buildTimelineRangeTotals = (
  aggregates: readonly FocusedTimelineAggregate[],
  days: { firstDay: string; lastDay: string },
): FocusedTimelineRangeTotals => {
  const totals: FocusedTimelineRangeTotals = {
    byKey: {},
    firstDay: days.firstDay,
    lastDay: days.lastDay,
    priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
    sessions: 0,
    tokens: 0,
    total: 0,
    unclassified: null,
  };
  for (const aggregate of aggregates) {
    const day = dateKey(new Date(aggregate.time));
    if (day < days.firstDay || day > days.lastDay) {
      continue;
    }
    totals.total += aggregate.cost;
    totals.priceMeasurement = combineApiPriceMeasurements([totals.priceMeasurement, aggregate.priceMeasurement]);
    totals.sessions += aggregate.sessions;
    totals.tokens += aggregate.tokens;
    if (aggregate.kind === 'unclassified') {
      totals.unclassified = addTimelineGap(totals.unclassified, aggregate);
      continue;
    }
    const entry = totals.byKey[aggregate.key] ?? emptyTimelineEntry();
    addTimelineEntry(entry, aggregate);
    totals.byKey[aggregate.key] = entry;
  }
  return totals;
};

interface TimelineSeriesLabel {
  conflict: boolean;
  label: string;
}

/**
 * Keeps one deterministic label per key: the smallest seen, as SQL `MIN` picks, and whether the
 * key's rows carried more than one. Two projects that normalize to one key are still one series.
 */
const recordTimelineLabel = (
  labels: Map<string, TimelineSeriesLabel>,
  { key, label, labelConflict }: Pick<FocusedTimelineSeries, 'key' | 'label' | 'labelConflict'>,
): void => {
  const known = labels.get(key);
  if (known === undefined) {
    labels.set(key, { conflict: labelConflict === true, label });
    return;
  }
  labels.set(key, {
    conflict: known.conflict || labelConflict === true || known.label !== label,
    label: label < known.label ? label : known.label,
  });
};

/** Folds the members of the aggregated series into its key, exactly as the buckets are folded. */
const foldTimelineEntries = (
  byKey: Record<string, FocusedTimelineBucketEntry>,
  memberKeys: readonly string[],
  aggregateKey: string,
): void => {
  const aggregate = emptyTimelineEntry();
  for (const key of memberKeys) {
    const entry = byKey[key];
    if (entry) {
      addTimelineEntry(aggregate, entry);
      delete byKey[key];
    }
  }
  if (aggregate.sessions > 0 || aggregate.cost > 0 || aggregate.tokens > 0) {
    byKey[aggregateKey] = aggregate;
  }
};

export const buildFocusedTimelineFromAggregates = (
  aggregates: readonly FocusedTimelineAggregate[],
  options: FocusedOverviewRequest['timeline'],
  range: SessionQueryRange = { from: null, to: null },
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): FocusedTimelineData | null => {
  if (aggregates.length === 0) {
    return null;
  }
  const firstTime = Math.min(...aggregates.map(({ time }) => time));
  const lastTime = Math.max(...aggregates.map(({ time }) => time));
  const firstBucket = bucketStartFor(new Date(firstTime), options.granularity);
  const lastBucket = bucketStartFor(new Date(lastTime), options.granularity);
  const rangeDays = timelineRangeDays(range, firstTime, lastTime);
  const rangeTotals = rangeDays === null ? null : buildTimelineRangeTotals(aggregates, rangeDays);
  const buckets: FocusedTimelineBucket[] = [];
  const bucketByKey = new Map<string, FocusedTimelineBucket>();
  for (let cursor = firstBucket; cursor <= lastBucket; cursor = nextBucketStart(cursor, options.granularity)) {
    const bucket: FocusedTimelineBucket = {
      byKey: {},
      date: cursor.toISOString(),
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 0,
      tokens: 0,
      total: 0,
      unclassified: null,
    };
    buckets.push(bucket);
    bucketByKey.set(dateKey(cursor), bucket);
  }
  const totals = new Map<string, FocusedTimelineBucketEntry>();
  const labels = new Map<string, TimelineSeriesLabel>();
  let unclassified: FocusedTimelineGap | null = null;
  for (const aggregate of aggregates) {
    const bucket = bucketByKey.get(dateKey(bucketStartFor(new Date(aggregate.time), options.granularity)));
    if (!bucket) {
      continue;
    }
    if (aggregate.kind === 'unclassified') {
      bucket.unclassified = addTimelineGap(bucket.unclassified, aggregate);
      unclassified = addTimelineGap(unclassified, aggregate);
      bucket.total += aggregate.cost;
      bucket.priceMeasurement = combineApiPriceMeasurements([bucket.priceMeasurement, aggregate.priceMeasurement]);
      bucket.sessions += aggregate.sessions;
      bucket.tokens += aggregate.tokens;
      continue;
    }
    const { cost, key, priceMeasurement, sessions, tokens } = aggregate;
    recordTimelineLabel(labels, aggregate);
    const entry = bucket.byKey[key] ?? {
      cost: 0,
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 0,
      tokens: 0,
    };
    entry.cost += cost;
    entry.priceMeasurement = combineApiPriceMeasurements([entry.priceMeasurement, priceMeasurement]);
    entry.sessions += sessions;
    entry.tokens += tokens;
    bucket.byKey[key] = entry;
    bucket.total += cost;
    bucket.priceMeasurement = combineApiPriceMeasurements([bucket.priceMeasurement, priceMeasurement]);
    bucket.sessions += sessions;
    bucket.tokens += tokens;
    const total = totals.get(key) ?? {
      cost: 0,
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 0,
      tokens: 0,
    };
    total.cost += cost;
    total.priceMeasurement = combineApiPriceMeasurements([total.priceMeasurement, priceMeasurement]);
    total.sessions += sessions;
    total.tokens += tokens;
    totals.set(key, total);
  }
  const ranked = [...totals.entries()].sort(
    (left, right) =>
      right[1].cost - left[1].cost || right[1].sessions - left[1].sessions || compareAnalyticsKeys(left[0], right[0]),
  );
  const seriesFor = ([key, value]: [string, FocusedTimelineBucketEntry]): FocusedTimelineSeries => ({
    key,
    label: labels.get(key)?.label ?? key,
    ...(labels.get(key)?.conflict ? { labelConflict: true as const } : {}),
    priceMeasurement: value.priceMeasurement,
    sessions: value.sessions,
    tokens: value.tokens,
    total: value.cost,
  });
  let series: FocusedTimelineSeries[] = ranked.map(seriesFor);
  if (series.length > MAX_TIMELINE_SERIES) {
    const retained = ranked.slice(0, MAX_TIMELINE_SERIES - 1);
    const aggregated = ranked.slice(MAX_TIMELINE_SERIES - 1);
    let aggregateKey = OTHER_TIMELINE_SERIES_KEY;
    while (totals.has(aggregateKey)) {
      aggregateKey = `_${aggregateKey}`;
    }
    const memberKeys = aggregated.map(([key]) => key);
    const memberSummaries = aggregated
      .slice(0, OTHER_MEMBER_SUMMARY_LIMIT)
      .map(([key, value]) => ({ label: labels.get(key)?.label ?? key, sessions: value.sessions, total: value.cost }));
    for (const bucket of buckets) {
      foldTimelineEntries(bucket.byKey, memberKeys, aggregateKey);
    }
    if (rangeTotals) {
      foldTimelineEntries(rangeTotals.byKey, memberKeys, aggregateKey);
    }
    const aggregate = aggregated.reduce(
      (total, [, value]) => ({
        cost: total.cost + value.cost,
        priceMeasurement: combineApiPriceMeasurements([total.priceMeasurement, value.priceMeasurement]),
        sessions: total.sessions + value.sessions,
        tokens: total.tokens + value.tokens,
      }),
      {
        cost: 0,
        priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
        sessions: 0,
        tokens: 0,
      },
    );
    series = [
      ...retained.map(seriesFor),
      {
        key: aggregateKey,
        label: 'Other',
        memberKeys,
        memberSummaries,
        priceMeasurement: aggregate.priceMeasurement,
        sessions: aggregate.sessions,
        tokens: aggregate.tokens,
        total: aggregate.cost,
      },
    ];
  }
  const priceMeasurement = combineApiPriceMeasurements([
    ...ranked.map(([, value]) => value.priceMeasurement),
    ...(unclassified ? [unclassified.priceMeasurement] : []),
  ]);
  return {
    buckets,
    dimension: options.dimension,
    first: buckets[0]?.date ?? firstBucket.toISOString(),
    grandSessions: ranked.reduce((sum, [, value]) => sum + value.sessions, unclassified?.sessions ?? 0),
    grandTokens: ranked.reduce((sum, [, value]) => sum + value.tokens, unclassified?.tokens ?? 0),
    grandTotal: ranked.reduce((sum, [, value]) => sum + value.cost, unclassified?.total ?? 0),
    granularity: options.granularity,
    last: buckets.at(-1)?.date ?? lastBucket.toISOString(),
    maxBucketSessions: buckets.reduce((max, bucket) => Math.max(max, bucket.sessions), 0),
    maxBucketTokens: buckets.reduce((max, bucket) => Math.max(max, bucket.tokens), 0),
    maxBucketTotal: buckets.reduce((max, bucket) => Math.max(max, bucket.total), 0),
    priceMeasurement,
    rangeTotals,
    series,
    unclassified,
  };
};

export const buildFocusedDateDomain = (times: Iterable<number>): FocusedDateDomain | null => {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const time of times) {
    if (!Number.isFinite(time)) {
      continue;
    }
    first = Math.min(first, time);
    last = Math.max(last, time);
  }
  return Number.isFinite(first) ? { first: new Date(first).toISOString(), last: new Date(last).toISOString() } : null;
};

export const buildFocusedTimeline = (
  rows: readonly SessionPresentationRow[],
  options: FocusedOverviewRequest['timeline'],
  campaignRows: readonly SessionPresentationRow[] = rows,
  range: SessionQueryRange = { from: null, to: null },
): FocusedTimelineData | null => {
  const timelineRows = [...rows];
  const campaignIdentities = buildSessionCampaignTimelineIdentities([...campaignRows]);
  return buildFocusedTimelineFromAggregates(
    timelineRows.flatMap((row) => timelineAggregatesForRow(row, options.dimension, campaignIdentities.get(row.rowId))),
    options,
    range,
  );
};

// Known subtotal of every visible session — fully priced or not. Overview
// groups, breakdown groups, project groups and `buildFocusedReportSummary` must
// all sum this; only means use fully priced rows.
const analyticsInput = (row: SessionPresentationRow): AnalyticsRowInput => ({
  ambiguous: row.ambiguous ?? false,
  cache: row.tokCr,
  costLowerBound: usageRowApiPriceMeasurement(row).knownCost,
  fresh: row.freshTokens,
  harness: row.harness,
  inp: row.tokIn,
  linesAdded: row.linesAdded ?? 0,
  linesDeleted: row.linesDeleted ?? 0,
  pricedCost: row.costKnown ? row.costApprox : null,
  provider: row.provider,
  tools: row.tools,
  turns: row.turns,
  unpricedFreshTokens:
    row.priceMeasurement?.unpricedFreshTokens ?? usageRowApiPriceMeasurement(row).unpricedFreshTokens,
  usageUnavailable: row.usageUnavailable ?? false,
});

/**
 * The price measurement of an analytics group: its known cost and unpriced fresh tokens, partial only when `partial`
 * says one of its rows (or model segments) has tokens on a model without a price.
 */
const analyticsGroupPriceMeasurement = (
  group: Pick<AnalyticsGroup, 'costSum' | 'unpricedFreshTokens'>,
  partial: boolean,
): ApiPriceMeasurement =>
  apiPriceMeasurement({ costKnown: !partial, freshTokens: group.unpricedFreshTokens, knownCost: group.costSum });

/**
 * The sessions without token counters of each group (`unmeasuredSessionCount` over the group's own rows), keyed as
 * `keysOf` places a row: a Codex fork is covered only by a measured root in the same group.
 */
const groupUnmeasuredSessions = (
  rows: readonly SessionPresentationRow[],
  keysOf: (row: SessionPresentationRow) => readonly string[],
  membership: CampaignMembership,
): ReadonlyMap<string, number> => {
  const rowsByKey = new Map<string, SessionPresentationRow[]>();
  for (const row of rows) {
    for (const key of keysOf(row)) {
      const groupRows = rowsByKey.get(key) ?? [];
      groupRows.push(row);
      rowsByKey.set(key, groupRows);
    }
  }
  return new Map([...rowsByKey].map(([key, groupRows]) => [key, unmeasuredSessionsIn(groupRows, membership)] as const));
};

/**
 * The sessions without token counters of a whole set of session rows and of its groups (ADR 0118), with each campaign
 * resolved over that same set: the CLI text report counts its totals and its harness and provider groups this way, as
 * the Breakdown counts its groups.
 */
export const unmeasuredSessionCounter = (
  rows: readonly SessionPresentationRow[],
): {
  readonly byKey: (keyFn: (row: SessionPresentationRow) => string) => ReadonlyMap<string, number>;
  readonly total: number;
} => {
  const membership = campaignMembership(buildSessionCampaignViews([...rows], [...rows]));
  return {
    byKey: (keyFn) => groupUnmeasuredSessions(rows, (row) => [keyFn(row)], membership),
    total: unmeasuredSessionsIn(rows, membership),
  };
};

const groupCount = (counts: ReadonlyMap<string, number>, key: string): number => {
  const count = counts.get(key);
  if (count === undefined) {
    throw new Error(`analytics group ${key} has no rows to count`);
  }
  return count;
};

/**
 * Session-level groups measured by their rows (`groupApiPriceMeasurements` over the same rows and keys), with each
 * group's sessions without token counters.
 */
const measuredSessionGroups = (
  groups: readonly AnalyticsGroup[],
  rows: readonly SessionPresentationRow[],
  keyFn: (row: SessionPresentationRow) => string,
  membership: CampaignMembership,
): FocusedBreakdownGroup[] => {
  const measurements = groupApiPriceMeasurements(rows, keyFn);
  const unmeasured = groupUnmeasuredSessions(rows, (row) => [keyFn(row)], membership);
  return groups.map((group) => {
    const measured = measurements.get(group.key);
    if (measured === undefined) {
      throw new Error(`analytics group ${group.key} has no rows to measure`);
    }
    return {
      ...group,
      priceMeasurement: analyticsGroupPriceMeasurement(group, measured.state === 'partially measured'),
      unmeasuredSessions: groupCount(unmeasured, group.key),
    };
  });
};

/** The model groups a row belongs to: one per model it contributes a segment to, as `groupModelAnalytics` places it. */
const modelKeysOf = (row: SessionPresentationRow): readonly string[] =>
  usageRowModelContributions(row).map(({ key }) => key);

/**
 * Model groups are already on the rule: `groupModelAnalytics` counts a model segment as unpriced only when it has
 * tokens without a price (`segmentCostKnown`), so `unpriced` is the measurement's partiality. A fork is covered
 * by a measured root with a segment on the same model.
 */
const measuredModelGroups = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
): FocusedBreakdownGroup[] => {
  const unmeasured = groupUnmeasuredSessions(rows, modelKeysOf, membership);
  return groupModelAnalytics(rows).map((group) => ({
    ...group,
    priceMeasurement: analyticsGroupPriceMeasurement(group, group.unpriced > 0),
    unmeasuredSessions: groupCount(unmeasured, group.key),
  }));
};

const focusedExecutiveGroupFromBreakdown = (group: FocusedBreakdownGroup): FocusedExecutiveGroup => ({
  key: group.key,
  label: group.key,
  priceMeasurement: group.priceMeasurement,
  processedTokens: processedTokensForAnalytics(group),
  sessions: group.sessions,
  total: group.priceMeasurement.knownCost,
  unmeasuredSessions: group.unmeasuredSessions,
});

const unusedExecutiveGroupKey = (groups: readonly FocusedExecutiveGroup[]): string => {
  const keys = new Set(groups.map(({ key: groupKey }) => groupKey));
  let key = OTHER_EXECUTIVE_GROUP_KEY;
  while (keys.has(key)) {
    key = `_${key}`;
  }
  return key;
};

export const buildFocusedExecutiveGroups = (
  groups: readonly FocusedExecutiveGroup[],
  aggregateRemainder: boolean,
): FocusedExecutiveGroup[] => {
  const ranked = [...groups].sort(
    (left, right) => right.total - left.total || compareAnalyticsKeys(left.key, right.key),
  );
  if (ranked.length <= MAX_EXECUTIVE_GROUPS) {
    return ranked;
  }
  if (!aggregateRemainder) {
    return ranked.slice(0, MAX_EXECUTIVE_GROUPS);
  }
  const retained = ranked.slice(0, MAX_EXECUTIVE_GROUPS - 1);
  const remainder = ranked.slice(MAX_EXECUTIVE_GROUPS - 1);
  const priceMeasurement = combineApiPriceMeasurements(remainder.map((group) => group.priceMeasurement));
  return [
    ...retained,
    {
      key: unusedExecutiveGroupKey(ranked),
      label: 'Other',
      priceMeasurement,
      processedTokens: remainder.reduce((total, group) => total + group.processedTokens, 0),
      sessions: remainder.reduce((total, group) => total + group.sessions, 0),
      total: priceMeasurement.knownCost,
      // The sum of its groups' counts: exact for harnesses, whose forks share their root's group.
      unmeasuredSessions: remainder.reduce((total, group) => total + group.unmeasuredSessions, 0),
    },
  ];
};

const buildFocusedExecutiveOverview = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
): FocusedExecutiveOverview => {
  const knownCost = rows.reduce((total, row) => total + usageRowApiPriceMeasurement(row).knownCost, 0);
  return {
    harnesses: buildFocusedExecutiveGroups(
      measuredSessionGroups(
        groupAnalytics(rows, analyticsInput, harnessKey, knownCost),
        rows,
        harnessKey,
        membership,
      ).map(focusedExecutiveGroupFromBreakdown),
      true,
    ),
    models: buildFocusedExecutiveGroups(
      measuredModelGroups(rows, membership).map(focusedExecutiveGroupFromBreakdown),
      false,
    ),
  };
};

const harnessProviderAnalyticsInput = (row: SessionPresentationRow): AnalyticsRowInput => ({
  ...analyticsInput(row),
  provider: row.providerDisplay,
});
const harnessProviderKey = (row: SessionPresentationRow): string =>
  harnessProviderAnalyticsKey(row.harness, row.providerDisplay);
const harnessKey = (row: SessionPresentationRow): string => row.harness;
const providerKey = (row: SessionPresentationRow): string => row.providerDisplay;
const projectKey = (row: SessionPresentationRow): string => row.projectKey;

type ProjectGroupDraft = Omit<FocusedProjectGroup, 'priceMeasurement' | 'unmeasuredSessions'>;

const projectGroups = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
): FocusedProjectGroup[] => {
  const groups = new Map<string, ProjectGroupDraft>();
  for (const row of rows) {
    const group = groups.get(row.projectKey) ?? {
      ...createLineMeasurementAccumulator(),
      cache: 0,
      cost: 0,
      fresh: 0,
      key: row.projectKey,
      label: row.projectLabel,
      priced: 0,
      sessions: 0,
      tools: 0,
      turns: 0,
    };
    group.sessions++;
    group.fresh += row.freshTokens;
    group.cache += row.tokCr;
    group.turns += row.turns;
    group.tools += row.tools;
    accumulateLineMeasurement(group, row.linesAdded, row.linesDeleted);
    group.cost += usageRowApiPriceMeasurement(row).knownCost;
    if (row.costKnown) {
      group.priced++;
    }
    groups.set(row.projectKey, group);
  }
  const measurements = groupApiPriceMeasurements(rows, projectKey);
  const unmeasured = groupUnmeasuredSessions(rows, (row) => [projectKey(row)], membership);
  return [...groups.values()]
    .map((group) => {
      const measured = measurements.get(group.key);
      if (measured === undefined) {
        throw new Error(`project group ${group.key} has no rows to measure`);
      }
      return {
        ...group,
        priceMeasurement: apiPriceMeasurement({
          costKnown: measured.state !== 'partially measured',
          freshTokens: measured.unpricedFreshTokens,
          knownCost: group.cost,
        }),
        unmeasuredSessions: groupCount(unmeasured, group.key),
      };
    })
    .sort((left, right) => right.cost - left.cost || right.fresh - left.fresh);
};

export const buildFocusedHeatmapFromAggregates = (
  aggregates: readonly FocusedDayAggregate[],
  now = new Date(),
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): FocusedCalendarHeatmap | null => {
  const byDay = new Map<string, Omit<FocusedDayAggregate, 'time'>>();
  let minTime = Number.POSITIVE_INFINITY;
  let maxTime = Number.NEGATIVE_INFINITY;
  for (const aggregate of aggregates) {
    minTime = Math.min(minTime, aggregate.time);
    maxTime = Math.max(maxTime, aggregate.time);
    const key = dateKey(startOfDay(new Date(aggregate.time)));
    const entry = byDay.get(key) ?? {
      cost: 0,
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 0,
    };
    entry.cost += aggregate.cost;
    entry.priceMeasurement = combineApiPriceMeasurements([entry.priceMeasurement, aggregate.priceMeasurement]);
    entry.sessions += aggregate.sessions;
    if (aggregate.unmeasuredSessions !== undefined) {
      entry.unmeasuredSessions = (entry.unmeasuredSessions ?? 0) + aggregate.unmeasuredSessions;
    }
    byDay.set(key, entry);
  }
  if (byDay.size === 0) {
    return null;
  }
  const last = startOfDay(new Date(maxTime));
  let first = startOfDay(new Date(minTime));
  if ((last.getTime() - first.getTime()) / 86_400_000 > 730) {
    first = shiftDays(last, -730);
  }
  const gridStart = shiftDays(first, -((first.getDay() + 6) % 7));
  const sorted = [...byDay.values()].map(({ sessions }) => sessions).sort((left, right) => left - right);
  const quantile = (fraction: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
  const thresholds = [quantile(0.25), quantile(0.5), quantile(0.75)];
  const weeks: FocusedCalendarHeatmap['weeks'] = [];
  const monthLabels: string[] = [];
  let previousMonth = -1;
  let labelledYear: number | null = null;
  for (let cursor = gridStart; cursor <= last; cursor = shiftDays(cursor, 7)) {
    const days: (FocusedHeatDay | null)[] = [];
    for (let offset = 0; offset < 7; offset++) {
      const date = shiftDays(cursor, offset);
      if (date < first || date > last) {
        days.push(null);
        continue;
      }
      const entry = byDay.get(dateKey(date));
      const sessions = entry?.sessions ?? 0;
      days.push({
        cost: entry?.cost ?? 0,
        ...(entry?.unmeasuredSessions === undefined ? {} : { unmeasuredSessions: entry.unmeasuredSessions }),
        date: date.toISOString(),
        level: sessions <= 0 ? 0 : 1 + thresholds.filter((threshold) => sessions > threshold).length,
        priceMeasurement:
          entry?.priceMeasurement ?? apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
        sessions,
      });
    }
    weeks.push({ days });
    const month = cursor.getMonth();
    if (month === previousMonth) {
      monthLabels.push('');
    } else {
      const year = cursor.getFullYear();
      const monthName = cursor.toLocaleDateString('en', { month: 'short' });
      // The first label and the first label of every new year carry the year: "Jun '25 … Jan '26".
      monthLabels.push(year === labelledYear ? monthName : `${monthName} '${String(year).slice(-2)}`);
      labelledYear = year;
    }
    previousMonth = month;
  }
  return { monthLabels, todayKey: dateKey(startOfDay(now)), weeks };
};

// Overview campaign items carry the same aggregate row the Sessions page
// serves, so a row can never disagree with the drawer it opens.
const OVERVIEW_ITEM_SORT = [{ desc: true, id: 'date' }] as const;

const overviewSessionItems = (
  rows: readonly SessionPresentationRow[],
  campaigns: ReturnType<typeof buildSessionCampaignViews>,
  membership: CampaignMembership,
): FocusedOverviewSessionItem[] => {
  const campaignRows = new Set(campaigns.flatMap((campaign) => campaign.visibleRows.map((row) => row.rowId)));
  return [
    ...campaigns.map(
      (campaign): FocusedOverviewSessionItem => ({
        costApprox: campaign.visibleTotals.totalCost,
        costKnown: campaign.visibleTotals.costKnown,
        durationMs: campaign.visibleTotals.durationMs,
        harness: campaign.root.harness,
        kind: 'campaign',
        label: campaign.root.sessionLabel,
        row: sessionCampaignDisplayRow(campaign, OVERVIEW_ITEM_SORT, false),
        sessionCount: campaign.visibleCount,
        unmeasuredSessions: unmeasuredSessionsIn(campaign.matchedRows, membership),
      }),
    ),
    ...rows
      .filter((row) => !campaignRows.has(row.rowId))
      .map(
        (row): FocusedOverviewSessionItem => ({
          costApprox: row.costApprox,
          costKnown: row.costKnown,
          durationMs: row.durationMs,
          harness: row.harness,
          kind: 'session',
          label: row.sessionLabel,
          row,
          sessionCount: 1,
          unmeasuredSessions: row.usageUnavailable === true ? 1 : 0,
        }),
      ),
  ];
};

const DURATION_TICKS = [
  { label: '1m', value: 60_000 },
  { label: '10m', value: 600_000 },
  { label: '1h', value: 3_600_000 },
  { label: '4h', value: 14_400_000 },
];
const COST_TICKS = [
  { label: '$0.01', value: 0.01 },
  { label: '$0.10', value: 0.1 },
  { label: '$1', value: 1 },
  { label: '$10', value: 10 },
  { label: '$100', value: 100 },
];

const buildSessionShape = (items: FocusedOverviewSessionItem[]): FocusedSessionShape | null => {
  const timed = items.filter(
    (item): item is FocusedOverviewSessionItem & { durationMs: number } =>
      item.costKnown && item.durationMs !== null && item.durationMs > 0 && item.costApprox > 0,
  );
  if (timed.length < 3) {
    return null;
  }
  const xMin = Math.min(...timed.map((item) => item.durationMs));
  const xMax = Math.max(...timed.map((item) => item.durationMs));
  const yMin = Math.min(...timed.map((item) => item.costApprox));
  const yMax = Math.max(...timed.map((item) => item.costApprox));
  const xLo = Math.log10(xMin) - 0.08;
  const xHi = Math.log10(xMax) + 0.08;
  const yLo = Math.log10(yMin) - 0.12;
  const yHi = Math.log10(yMax) + 0.12;
  const normalizedX = (item: FocusedOverviewSessionItem & { durationMs: number }): number =>
    (Math.log10(item.durationMs) - xLo) / Math.max(1e-9, xHi - xLo);
  const normalizedY = (item: FocusedOverviewSessionItem & { durationMs: number }): number =>
    (Math.log10(item.costApprox) - yLo) / Math.max(1e-9, yHi - yLo);
  const score = (item: FocusedOverviewSessionItem & { durationMs: number }): number =>
    normalizedX(item) + normalizedY(item);
  const harnesses = [...new Set(timed.map((item) => item.harness))];
  const binsPerHarness = Math.max(1, Math.floor(240 / Math.max(1, harnesses.length)));
  const columns = Math.max(1, Math.floor(Math.sqrt(binsPerHarness * 1.6)));
  const rows = Math.max(1, Math.floor(binsPerHarness / columns));
  const bins = new Map<string, { count: number; representative: (typeof timed)[number] }>();
  for (const item of timed) {
    const column = Math.min(columns - 1, Math.max(0, Math.floor(normalizedX(item) * columns)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(normalizedY(item) * rows)));
    const key = `${item.harness}:${column}:${row}`;
    const bin = bins.get(key);
    if (bin) {
      bin.count += item.sessionCount;
      if (score(item) > score(bin.representative)) {
        bin.representative = item;
      }
    } else {
      bins.set(key, { count: item.sessionCount, representative: item });
    }
  }
  const rankings = [
    [...timed].sort((left, right) => right.costApprox - left.costApprox || right.durationMs - left.durationMs),
    [...timed].sort((left, right) => right.durationMs - left.durationMs || right.costApprox - left.costApprox),
    [...timed].sort((left, right) => score(right) - score(left) || right.costApprox - left.costApprox),
  ];
  const outliers: (typeof timed)[number][] = [];
  const selected = new Set<string>();
  for (let rank = 0; outliers.length < 6 && rank < timed.length; rank++) {
    for (const ranking of rankings) {
      const item = ranking[rank];
      if (item && !selected.has(item.row.rowId)) {
        selected.add(item.row.rowId);
        outliers.push(item);
        if (outliers.length === 6) {
          break;
        }
      }
    }
  }
  const harnessSummaries = harnesses
    .map((harness) => {
      const itemsForHarness = timed.filter((item) => item.harness === harness);
      return {
        costMax: Math.max(...itemsForHarness.map((item) => item.costApprox)),
        costMin: Math.min(...itemsForHarness.map((item) => item.costApprox)),
        durationMax: Math.max(...itemsForHarness.map((item) => item.durationMs)),
        durationMin: Math.min(...itemsForHarness.map((item) => item.durationMs)),
        groups: itemsForHarness.length,
        harness,
        sessions: itemsForHarness.reduce((sum, item) => sum + item.sessionCount, 0),
      };
    })
    .sort((left, right) => right.sessions - left.sessions || left.harness.localeCompare(right.harness));
  return {
    harnessSummaries,
    harnesses,
    outliers,
    points: [...bins.values()].map(({ count, representative }) => ({ ...representative, aggregateCount: count })),
    totalPoints: timed.reduce((sum, item) => sum + item.sessionCount, 0),
    xDomain: { max: xHi, min: xLo },
    xTicks: DURATION_TICKS.filter((tick) => tick.value >= xMin && tick.value <= xMax),
    yDomain: { max: yHi, min: yLo },
    yTicks: COST_TICKS.filter((tick) => tick.value >= yMin && tick.value <= yMax),
  };
};

export const buildFocusedPunchcardFromAggregates = (
  aggregates: readonly FocusedPunchcardAggregate[],
): FocusedPunchcard | null => {
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ cost: 0, sessions: 0 })));
  let maxSessions = 0;
  for (const aggregate of aggregates) {
    const cell = cells[aggregate.day]?.[aggregate.hour];
    if (cell) {
      cell.sessions += aggregate.sessions;
      cell.cost += aggregate.cost;
      maxSessions = Math.max(maxSessions, cell.sessions);
    }
  }
  return maxSessions > 0 ? { cells, maxSessions } : null;
};

const buildPunchcard = (
  rows: readonly SessionPresentationRow[],
  timeZone: string,
  membership?: CampaignMembership,
): FocusedPunchcard | null => {
  const byHour = new Map<number, SessionPresentationRow[]>();
  const aggregates: FocusedPunchcardAggregate[] = [];
  for (const row of rows) {
    if (row.activeTime === null) {
      continue;
    }
    const { weekday: day, hour } = localTimeCellForTimestamp(row.activeTime, timeZone);
    aggregates.push({ cost: row.costKnown ? row.costApprox : 0, day, hour, sessions: 1 });
    if (membership) {
      const key = day * 24 + hour;
      const group = byHour.get(key) ?? [];
      group.push(row);
      byHour.set(key, group);
    }
  }
  const result = buildFocusedPunchcardFromAggregates(aggregates);
  if (membership && result) {
    for (const [index, group] of byHour) {
      const cell = result.cells[Math.floor(index / 24)]![index % 24]!;
      cell.unmeasuredSessions = unmeasuredSessionsIn(group, membership);
    }
  }
  return result;
};

type FocusedRecordCandidate = FocusedOverviewSessionItem | SessionPresentationRow;

const focusedOverviewRecordItem = (candidate: FocusedRecordCandidate | null): FocusedOverviewSessionItem | null => {
  if (candidate === null) {
    return null;
  }
  if ('kind' in candidate) {
    return candidate;
  }
  return {
    costApprox: candidate.costApprox,
    costKnown: candidate.costKnown,
    durationMs: candidate.durationMs,
    harness: candidate.harness,
    kind: 'session',
    label: candidate.sessionLabel,
    row: candidate,
    sessionCount: 1,
    unmeasuredSessions: candidate.usageUnavailable === true ? 1 : 0,
  };
};

export const buildFocusedRecordsFromAggregates = (
  topCostCandidate: FocusedRecordCandidate | null,
  longestCandidate: FocusedRecordCandidate | null,
  visibleDays: readonly FocusedDayAggregate[],
  timelineDays: readonly FocusedDayAggregate[],
): FocusedOverviewRecords | null => {
  const topCost = focusedOverviewRecordItem(topCostCandidate);
  const longest = focusedOverviewRecordItem(longestCandidate);
  const days = visibleDays.map(({ cost, sessions, time, unmeasuredSessions }) => ({
    cost,
    ...(unmeasuredSessions === undefined ? {} : { unmeasuredSessions }),
    date: startOfDay(new Date(time)).toISOString(),
    sessions,
  }));
  const busiest = days.reduce<(typeof days)[number] | null>(
    (best, entry) =>
      best === null || entry.cost > best.cost || (entry.cost === best.cost && entry.sessions > best.sessions)
        ? entry
        : best,
    null,
  );
  const streakDays = new Set<string>();
  let lastDay: Date | null = null;
  for (const { time } of timelineDays) {
    const day = startOfDay(new Date(time));
    streakDays.add(dateKey(day));
    if (lastDay === null || day.getTime() > lastDay.getTime()) {
      lastDay = day;
    }
  }
  let streak = 0;
  if (lastDay) {
    for (let cursor = lastDay; streakDays.has(dateKey(cursor)); cursor = shiftDays(cursor, -1)) {
      streak++;
    }
  }
  return topCost || longest || busiest || streak > 0
    ? { busiest, longest, streak, streakEnd: lastDay?.toISOString() ?? null, topCost }
    : null;
};

const dayAggregatesForRows = (
  rows: readonly SessionPresentationRow[],
  membership?: CampaignMembership,
): FocusedDayAggregate[] => {
  const dailyRows = new Map<string, SessionPresentationRow[]>();
  const byDay = new Map<string, FocusedDayAggregate>();
  for (const row of rows) {
    if (row.activeTime === null) {
      continue;
    }
    const day = startOfDay(new Date(row.activeTime));
    const key = dateKey(day);
    const aggregate = byDay.get(key) ?? {
      cost: 0,
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 0,
      time: day.getTime(),
    };
    const priceMeasurement = usageRowApiPriceMeasurement(row);
    aggregate.cost += priceMeasurement.knownCost;
    aggregate.priceMeasurement = combineApiPriceMeasurements([aggregate.priceMeasurement, priceMeasurement]);
    aggregate.sessions += 1;
    byDay.set(key, aggregate);
    if (membership) {
      const group = dailyRows.get(key) ?? [];
      group.push(row);
      dailyRows.set(key, group);
    }
  }
  if (membership) {
    for (const [key, group] of dailyRows) {
      byDay.get(key)!.unmeasuredSessions = unmeasuredSessionsIn(group, membership);
    }
  }
  return [...byDay.values()];
};

const buildRecords = (
  visibleDays: readonly FocusedDayAggregate[],
  timelineDays: readonly FocusedDayAggregate[],
  sessionItems: readonly FocusedOverviewSessionItem[],
): FocusedOverviewRecords | null => {
  const topCost = sessionItems.reduce<FocusedOverviewSessionItem | null>(
    (best, item) => (item.costApprox > 0 && (best === null || item.costApprox > best.costApprox) ? item : best),
    null,
  );
  const longest = sessionItems.reduce<FocusedOverviewSessionItem | null>(
    (best, item) =>
      (item.durationMs ?? 0) > 0 && (best === null || (item.durationMs ?? 0) > (best.durationMs ?? 0)) ? item : best,
    null,
  );
  return buildFocusedRecordsFromAggregates(topCost, longest, visibleDays, timelineDays);
};

const previousPeriodSummary = (
  allRows: SessionPresentationRow[],
  timelineRows: readonly SessionPresentationRow[],
  query: FocusedReportQueryScope,
  generatedAt: string,
): FocusedReportSummary | null => {
  if (!query.range.from) {
    return null;
  }
  const from = Date.parse(query.range.from);
  const to = query.range.to ? Date.parse(query.range.to) : Date.parse(generatedAt);
  const span = Math.max(86_400_000, to - from);
  const rows = timelineRows.filter(
    (row) => row.activeTime !== null && row.activeTime >= from - span && row.activeTime <= from - 1,
  );
  return rows.length > 0
    ? buildFocusedReportSummary(rows, campaignMembership(buildSessionCampaignViews(allRows, rows)))
    : null;
};

export const projectFocusedOverviewFromPresentationRows = (
  allRows: SessionPresentationRow[],
  support: FocusedReportSupport,
  input: FocusedOverviewRequest,
): FocusedOverviewResult => {
  const request = parseFocusedOverviewRequest(input);
  const timelineQuery = { ...request.query, range: { from: null, to: null } };
  const timelineRows = allRows.filter((row) => matchesFocusedReportQuery(row, timelineQuery, support.timeZone));
  const visible = timelineRows.filter((row) => matchesFocusedReportQuery(row, request.query, support.timeZone));
  const campaigns = buildSessionCampaignViews(allRows, visible);
  const membership = campaignMembership(campaigns);
  const sessionItems = overviewSessionItems(visible, campaigns, membership);
  const sessionShape = request.includeAdvanced ? buildSessionShape(sessionItems) : null;
  const counted = request.includeCounterCoverage ? membership : undefined;
  // The calendar spans filtered history. A measured root outside the selected range may still cover a fork there.
  const historyMembership =
    counted && timelineRows.some((row) => row.usageUnavailable && !membership.has(row.rowId))
      ? campaignMembership(buildSessionCampaignViews(allRows, timelineRows))
      : counted;
  const timelineDays = dayAggregatesForRows(timelineRows, historyMembership);
  const visibleDays = timelineRows.length === visible.length ? timelineDays : dayAggregatesForRows(visible, counted);
  const punchcard = request.includeAdvanced ? buildPunchcard(visible, support.timeZone, counted) : null;
  const availableAnalyses = [
    ...(sessionShape ? ['Duration/value patterns'] : []),
    ...(punchcard ? ['weekly/hourly activity'] : []),
  ];
  const analysisSummary = availableAnalyses.join(' and ');
  return {
    dateDomain: buildFocusedDateDomain(
      timelineRows.flatMap((row) => (row.activeTime === null ? [] : [row.activeTime])),
    ),
    metadata: {
      filters: support.filters,
      generatedAt: support.generatedAt,
      omittedRows: support.omittedRows,
      timeZone: support.timeZone,
    },
    requestFingerprint: focusedOverviewFingerprint(request),
    revision: request.query.revision,
    summary: buildFocusedReportSummary(visible, membership, request.includeCounterCoverage),
    timeline: buildFocusedTimeline(timelineRows, request.timeline, allRows, request.query.range),
    view: {
      advancedSummary:
        availableAnalyses.length === 0
          ? null
          : {
              hasPunchcard: punchcard !== null,
              hasSessionShape: sessionShape !== null,
              summary: `${analysisSummary.charAt(0).toUpperCase()}${analysisSummary.slice(1)} · ${visible.length} ${visible.length === 1 ? 'session' : 'sessions'}`,
            },
      executive: buildFocusedExecutiveOverview(visible, membership),
      heatmap: buildFocusedHeatmapFromAggregates(timelineDays),
      previousSummary: previousPeriodSummary(allRows, timelineRows, request.query, support.generatedAt),
      punchcard,
      records: buildRecords(visibleDays, timelineDays, sessionItems),
      sessionShape,
      topSessions: sessionItems
        .filter((item) => item.costApprox > 0)
        .sort((left, right) => right.costApprox - left.costApprox)
        .slice(0, 5),
    },
  };
};

export const projectFocusedOverview = (
  rows: SerializedRow[],
  support: FocusedReportSupport,
  input: FocusedOverviewRequest,
): FocusedOverviewResult =>
  projectFocusedOverviewFromPresentationRows(rows.map(enrichSessionPresentationRow), support, input);

export const selectionBreakdown = (
  request: FocusedBreakdownRequest,
  partitions: readonly SelectionGroup[],
): FocusedBreakdownResult => ({
  context: {},
  groups: { harnesses: [], harnessProviders: [], models: [], projects: [], providers: [] },
  partitions,
  requestFingerprint: focusedBreakdownFingerprint(request),
  revision: request.query.revision,
});

export const projectFocusedBreakdown = (
  rows: SerializedRow[],
  support: FocusedReportSupport,
  input: FocusedBreakdownRequest,
): FocusedBreakdownResult => {
  const request = parseFocusedBreakdownRequest(input);
  const allRows = rows.map(enrichSessionPresentationRow);
  const visible = allRows.filter((row) => matchesFocusedReportQuery(row, request.query, support.timeZone));
  const partitions = request.partition
    ? projectSelectionGroups(
        visible,
        request.partition,
        request.partitionText,
        fieldValues(request.query.filters.fields.model),
      )
    : undefined;
  if (partitions && !request.includeObservatory) {
    return selectionBreakdown(request, partitions);
  }
  const membership = campaignMembership(buildSessionCampaignViews(allRows, visible));
  const totalCost = visible.reduce((sum, row) => sum + usageRowApiPriceMeasurement(row).knownCost, 0);
  return {
    ...(partitions ? { partitions } : {}),
    ...(request.includeObservatory
      ? {
          tokenFlow: buildTokenFlow(
            visible.flatMap((row) =>
              usageRowModelContributions(row).map((segment) => ({
                projectKey: row.projectKey,
                projectLabel: row.projectLabel,
                model: segment.key,
                input: segment.tokIn,
                cacheRead: segment.tokCr,
                cacheWrite: segment.tokCw,
                output: segment.tokOut,
              })),
            ),
            visible.length,
            visible.filter((row) => row.partial || row.usageUnavailable).length,
          ),
        }
      : {}),
    context: {
      ...(support.projectGroupConfigs === undefined ? {} : { projectGroupConfigs: support.projectGroupConfigs }),
      ...(support.projectGroups === undefined ? {} : { projectGroups: support.projectGroups }),
      ...(support.warnings === undefined ? {} : { warnings: support.warnings }),
    },
    groups: {
      harnesses: measuredSessionGroups(
        groupAnalytics(visible, analyticsInput, harnessKey, totalCost),
        visible,
        harnessKey,
        membership,
      ),
      harnessProviders: measuredSessionGroups(
        groupAnalytics(visible, harnessProviderAnalyticsInput, harnessProviderKey, totalCost),
        visible,
        harnessProviderKey,
        membership,
      ),
      models: measuredModelGroups(visible, membership),
      projects: projectGroups(visible, membership),
      providers: measuredSessionGroups(
        groupAnalytics(visible, analyticsInput, providerKey, totalCost),
        visible,
        providerKey,
        membership,
      ),
    },
    requestFingerprint: focusedBreakdownFingerprint(request),
    revision: request.query.revision,
  };
};

export const projectFocusedSupport = (
  support: FocusedReportSupport,
  filterOptions: FocusedSupportResult['filterOptions'],
  input: FocusedRevisionRequest,
  options: FocusedSupportProjectionOptions = {},
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): FocusedSupportResult => {
  const request = parseFocusedRevisionRequest(input);
  const { dateDomain = null, providerRows = [], sourceOmissions = {} } = options;
  const providerStatus =
    parseProviderStatusDataset(support.datasets?.providerStatus) ??
    parseProviderStatusDataset(support.facets?.providerStatus);
  const maximumSupportItems = 100;
  const textEncoder = new TextEncoder();
  const fitsTextBudget = (value: string | null, maximumBytes: number): boolean =>
    value === null || textEncoder.encode(value).byteLength <= maximumBytes;
  const project = fitsTextBudget(support.filters.project, 4096) ? support.filters.project : null;
  const since = fitsTextBudget(support.filters.since, 256) ? support.filters.since : null;
  const acceptedHarnesses: string[] = [];
  const acceptedMachines: FocusedFilterOption[] = [];
  const acceptedProviderRows: SessionPresentationRow[] = [];
  const acceptedProviderStatuses: NonNullable<typeof providerStatus>['providers'] = [];
  const acceptedWarnings: NonNullable<FocusedReportSupport['warnings']> = [];
  const sourceMachineFreshness: FocusedMachineFreshness = support.machineFreshness ?? {
    kind: 'unavailable',
    observedAt: support.generatedAt,
    omittedMachines: 0,
    reason: 'not-captured',
    skippedRows: 0,
  };
  const acceptedFreshnessMachines: FocusedMachineFreshnessEntry[] = [];
  let availableFreshnessFitsBudget = true;
  const projectedMachineFreshness = (): FocusedMachineFreshness => {
    if (sourceMachineFreshness.kind === 'unavailable') {
      return sourceMachineFreshness;
    }
    const omittedMachines =
      sourceMachineFreshness.omittedMachines +
      sourceMachineFreshness.machines.length -
      acceptedFreshnessMachines.length;
    if (!availableFreshnessFitsBudget) {
      return {
        kind: 'unavailable',
        observedAt: sourceMachineFreshness.observedAt,
        omittedMachines,
        reason: 'bootstrap-budget',
        skippedRows: sourceMachineFreshness.skippedRows,
      };
    }
    return {
      kind: 'available',
      machines: acceptedFreshnessMachines,
      observedAt: sourceMachineFreshness.observedAt,
      omittedMachines,
      skippedRows: sourceMachineFreshness.skippedRows,
    };
  };
  const truncation: FocusedSupportResult['truncation'] = {
    filterProjectOmitted: project === support.filters.project ? 0 : 1,
    filterSinceOmitted: since === support.filters.since ? 0 : 1,
    harnessOptionsOmitted:
      (sourceOmissions.harnessOptionsOmitted ?? 0) + Math.max(0, filterOptions.harness.length - maximumSupportItems),
    machineOptionsOmitted:
      (sourceOmissions.machineOptionsOmitted ?? 0) + Math.max(0, filterOptions.machine.length - maximumSupportItems),
    providerRowsOmitted:
      (sourceOmissions.providerRowsOmitted ?? 0) + Math.max(0, providerRows.length - maximumSupportItems),
    providerStatusesOmitted: providerStatus?.providers.length ?? 0,
    warningsOmitted: support.warnings?.length ?? 0,
  };

  const createResult = (): FocusedSupportResult => ({
    dateDomain,
    filterOptions: {
      harness: acceptedHarnesses,
      machine: acceptedMachines,
      truncated:
        filterOptions.truncated ||
        truncation.harnessOptionsOmitted > 0 ||
        truncation.machineOptionsOmitted > 0 ||
        truncation.providerRowsOmitted > 0,
    },
    machineFreshness: projectedMachineFreshness(),
    providerRows: acceptedProviderRows,
    requestFingerprint: focusedRevisionFingerprint('support', request),
    revision: request.revision,
    support: {
      analytics: {
        ...support.analytics,
        byHarness: [],
        byModel: [],
        byProvider: [],
      },
      filters: { ...support.filters, project, since },
      generatedAt: support.generatedAt,
      omittedRows: support.omittedRows,
      timeZone: support.timeZone,
      ...(providerStatus === null
        ? {}
        : { datasets: { providerStatus: { ...providerStatus, providers: acceptedProviderStatuses } } }),
      ...(support.warnings === undefined ? {} : { warnings: acceptedWarnings }),
    },
    truncation,
  });
  const resultFitsBudget = (): boolean =>
    textEncoder.encode(JSON.stringify(createResult())).byteLength <= MAX_SERVED_BOOTSTRAP_BYTES;

  if (sourceMachineFreshness.kind === 'available') {
    if (resultFitsBudget()) {
      for (const machine of sourceMachineFreshness.machines.slice(0, maximumSupportItems)) {
        acceptedFreshnessMachines.push(machine);
        if (!resultFitsBudget()) {
          acceptedFreshnessMachines.pop();
        }
      }
      if (sourceMachineFreshness.machines.length > 0 && acceptedFreshnessMachines.length === 0) {
        availableFreshnessFitsBudget = false;
      }
    } else {
      availableFreshnessFitsBudget = false;
    }
  }
  for (const harness of filterOptions.harness.slice(0, maximumSupportItems)) {
    acceptedHarnesses.push(harness);
    if (!resultFitsBudget()) {
      acceptedHarnesses.pop();
      truncation.harnessOptionsOmitted += 1;
    }
  }
  for (const machine of filterOptions.machine.slice(0, maximumSupportItems)) {
    acceptedMachines.push(machine);
    if (!resultFitsBudget()) {
      acceptedMachines.pop();
      truncation.machineOptionsOmitted += 1;
    }
  }
  for (const providerRow of providerRows.slice(0, maximumSupportItems)) {
    acceptedProviderRows.push(providerRow);
    if (!resultFitsBudget()) {
      acceptedProviderRows.pop();
      truncation.providerRowsOmitted += 1;
    }
  }
  for (const status of providerStatus?.providers.slice(0, maximumSupportItems) ?? []) {
    acceptedProviderStatuses.push(status);
    truncation.providerStatusesOmitted -= 1;
    if (!resultFitsBudget()) {
      acceptedProviderStatuses.pop();
      truncation.providerStatusesOmitted += 1;
    }
  }
  for (const warning of support.warnings?.slice(0, maximumSupportItems) ?? []) {
    acceptedWarnings.push(warning);
    truncation.warningsOmitted -= 1;
    if (!resultFitsBudget()) {
      acceptedWarnings.pop();
      truncation.warningsOmitted += 1;
    }
  }
  const result = createResult();
  if (textEncoder.encode(JSON.stringify(result)).byteLength > MAX_SERVED_BOOTSTRAP_BYTES) {
    throw new Error('The fixed focused bootstrap fields exceed the served bootstrap byte budget');
  }
  return result;
};

const isJsonValue = (value: unknown): boolean => {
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

const assertResultEnvelope = (
  value: unknown,
  keys: readonly string[],
  revision: string,
  requestFingerprint: string,
): Record<string, unknown> => {
  const record = requireRecord(value, 'focused report result');
  assertExactKeys(record, keys, 'focused report result');
  if (record.revision !== revision || record.requestFingerprint !== requestFingerprint || !isJsonValue(record)) {
    throw new Error('Focused report result has an invalid revision, fingerprint, or JSON value');
  }
  return record;
};

const assertAllowedKeys = (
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

const requireFiniteNumber = (
  value: unknown,
  label: string,
  { maximum = Number.POSITIVE_INFINITY, minimum = 0 }: { maximum?: number; minimum?: number } = {},
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be a finite number between ${minimum} and ${maximum}`);
  }
  return value;
};

const requireNonNegativeSafeInteger = (value: unknown, label: string): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return Number(value);
};

const requirePositiveSafeInteger = (value: unknown, label: string): number => {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
  return Number(value);
};

const requireString = (value: unknown, label: string): string => {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`);
  }
  return value;
};

const assertApiPriceMeasurement = (value: unknown, label: string, expectedKnownCost?: number): void => {
  let measurement: ApiPriceMeasurement;
  try {
    measurement = parseApiPriceMeasurement(value);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : 'API price measurement is invalid';
    throw new Error(`${label}: ${reason}`, { cause });
  }
  if (expectedKnownCost !== undefined && measurement.knownCost !== expectedKnownCost) {
    throw new Error(`${label}.knownCost must match its aggregate cost`);
  }
};

const requireIsoTimestamp = (value: unknown, label: string): string => {
  if (!isStrictIsoTimestamp(value)) {
    throw new Error(`${label} must be a strict ISO timestamp`);
  }
  return value;
};

const assertStringArray: (value: unknown, label: string, maximumLength?: number) => asserts value is string[] = (
  value,
  label,
  maximumLength,
) => {
  if (
    !Array.isArray(value) ||
    (maximumLength !== undefined && value.length > maximumLength) ||
    value.some((entry) => typeof entry !== 'string')
  ) {
    throw new Error(`${label} must be a bounded string array`);
  }
};

const assertReportFilters = (value: unknown, label: string): void => {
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

const FOCUSED_REPORT_SUMMARY_KEYS = [
  'actualCost',
  'cacheRead',
  'cacheWrite',
  'costQuota',
  'fresh',
  'meanCost',
  'priceMeasurement',
  'pricedSessions',
  'rtkInput',
  'rtkOutput',
  'rtkSaved',
  'rtkSessions',
  'sessionCount',
  'tokIn',
  'tokOut',
  'tools',
  'totalCost',
  'turns',
  'unknownActual',
  'unmeasuredSessions',
] as const;

const requireAtMostSessionCount = (value: Record<string, unknown>, label: string): void => {
  if (Number(value.unmeasuredSessions) > Number(value.sessionCount)) {
    throw new Error(`${label}.unmeasuredSessions exceeds its sessionCount`);
  }
};

const assertFocusedSummary = (value: unknown, label: string): void => {
  const summary = requireRecord(value, label);
  assertAllowedKeys(summary, FOCUSED_REPORT_SUMMARY_KEYS, ['pricedMeasuredSessions'], label);
  if (Object.hasOwn(summary, 'pricedMeasuredSessions')) {
    const covered = requireNonNegativeSafeInteger(summary.pricedMeasuredSessions, `${label}.pricedMeasuredSessions`);
    if (covered > Number(summary.sessionCount) - Number(summary.unmeasuredSessions)) {
      throw new Error(`${label}.pricedMeasuredSessions exceeds its measured sessions`);
    }
  }
  for (const key of FOCUSED_REPORT_SUMMARY_KEYS) {
    if (key !== 'priceMeasurement') {
      requireFiniteNumber(summary[key], `${label}.${key}`);
    }
  }
  assertApiPriceMeasurement(summary.priceMeasurement, `${label}.priceMeasurement`, Number(summary.totalCost));
  for (const key of ['pricedSessions', 'rtkSessions', 'sessionCount', 'unknownActual', 'unmeasuredSessions'] as const) {
    requireNonNegativeSafeInteger(summary[key], `${label}.${key}`);
  }
  requireAtMostSessionCount(summary, label);
};

const assertTimelineMemberSummaries = (value: unknown, label: string): void => {
  if (!Array.isArray(value) || value.length > OTHER_MEMBER_SUMMARY_LIMIT) {
    throw new Error(`${label} exceeds its presentation bound`);
  }
  for (const [index, entry] of value.entries()) {
    const summary = requireRecord(entry, `${label}[${index}]`);
    assertAllowedKeys(summary, ['label', 'sessions', 'total'], [], `${label}[${index}]`);
    requireString(summary.label, `${label}[${index}].label`);
    requireNonNegativeSafeInteger(summary.sessions, `${label}[${index}].sessions`);
    requireFiniteNumber(summary.total, `${label}[${index}].total`);
  }
};

const assertTimelineSeries = (value: unknown): Set<string> => {
  if (!Array.isArray(value) || value.length > MAX_TIMELINE_SERIES) {
    throw new Error('overview timeline.series exceeds its presentation bound');
  }
  const keys = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const series = requireRecord(entry, `overview timeline.series[${index}]`);
    assertAllowedKeys(
      series,
      ['key', 'label', 'priceMeasurement', 'sessions', 'tokens', 'total'],
      ['labelConflict', 'memberKeys', 'memberSummaries'],
      'overview timeline series',
    );
    const key = requireString(series.key, 'overview timeline series.key');
    requireString(series.label, 'overview timeline series.label');
    if (series.labelConflict !== undefined && series.labelConflict !== true) {
      throw new Error('overview timeline series.labelConflict must be true when present');
    }
    requireNonNegativeSafeInteger(series.sessions, 'overview timeline series.sessions');
    requireNonNegativeSafeInteger(series.tokens, 'overview timeline series.tokens');
    const seriesTotal = requireFiniteNumber(series.total, 'overview timeline series.total');
    assertApiPriceMeasurement(series.priceMeasurement, 'overview timeline series.priceMeasurement', seriesTotal);
    if (series.memberKeys !== undefined) {
      assertStringArray(series.memberKeys, 'overview timeline series.memberKeys');
    }
    if (series.memberSummaries !== undefined) {
      assertTimelineMemberSummaries(series.memberSummaries, 'overview timeline series.memberSummaries');
    }
    if (keys.has(key)) {
      throw new Error('overview timeline series keys must be unique');
    }
    keys.add(key);
  }
  return keys;
};

const assertTimelineGap = (value: unknown, label: string): void => {
  if (value === null) {
    return;
  }
  const gap = requireRecord(value, label);
  assertExactKeys(gap, ['causes', 'priceMeasurement', 'sessions', 'tokens', 'total'], label);
  requireNonNegativeSafeInteger(gap.sessions, `${label}.sessions`);
  requireNonNegativeSafeInteger(gap.tokens, `${label}.tokens`);
  const total = requireFiniteNumber(gap.total, `${label}.total`);
  assertApiPriceMeasurement(gap.priceMeasurement, `${label}.priceMeasurement`, total);
  if (!Array.isArray(gap.causes) || gap.causes.length > 3) {
    throw new Error(`${label}.causes is invalid`);
  }
  const kinds = new Set<OriginProvenanceKind>();
  for (const causeValue of gap.causes) {
    const causeLabel = `${label}.causes[]`;
    const cause = requireRecord(causeValue, causeLabel);
    assertExactKeys(cause, ['kind', 'sessions'], causeLabel);
    if (!isOriginProvenanceKind(cause.kind) || kinds.has(cause.kind)) {
      throw new Error(`${causeLabel}.kind is invalid`);
    }
    kinds.add(cause.kind);
    requireNonNegativeSafeInteger(cause.sessions, `${causeLabel}.sessions`);
  }
};

const assertTimelineEntries = (value: unknown, seriesKeys: ReadonlySet<string>, label: string): void => {
  const byKey = requireRecord(value, `${label}.byKey`);
  if (Object.keys(byKey).length > MAX_TIMELINE_SERIES) {
    throw new Error(`${label}.byKey exceeds its presentation bound`);
  }
  for (const [key, rawTotals] of Object.entries(byKey)) {
    if (!seriesKeys.has(key)) {
      throw new Error(`${label} contains an unknown series key`);
    }
    const totals = requireRecord(rawTotals, `${label}.byKey.${key}`);
    assertExactKeys(totals, ['cost', 'priceMeasurement', 'sessions', 'tokens'], `${label} entry`);
    const entryCost = requireFiniteNumber(totals.cost, `${label} entry.cost`);
    assertApiPriceMeasurement(totals.priceMeasurement, `${label} entry.priceMeasurement`, entryCost);
    requireNonNegativeSafeInteger(totals.sessions, `${label} entry.sessions`);
    requireNonNegativeSafeInteger(totals.tokens, `${label} entry.tokens`);
  }
};

const assertTimelineBuckets = (value: unknown, seriesKeys: ReadonlySet<string>): void => {
  if (!Array.isArray(value)) {
    throw new Error('overview timeline.buckets must be an array');
  }
  for (const [index, entry] of value.entries()) {
    const bucket = requireRecord(entry, `overview timeline.buckets[${index}]`);
    assertExactKeys(
      bucket,
      ['byKey', 'date', 'priceMeasurement', 'sessions', 'tokens', 'total', 'unclassified'],
      'overview timeline bucket',
    );
    requireIsoTimestamp(bucket.date, 'overview timeline bucket.date');
    requireNonNegativeSafeInteger(bucket.sessions, 'overview timeline bucket.sessions');
    requireNonNegativeSafeInteger(bucket.tokens, 'overview timeline bucket.tokens');
    const bucketTotal = requireFiniteNumber(bucket.total, 'overview timeline bucket.total');
    assertApiPriceMeasurement(bucket.priceMeasurement, 'overview timeline bucket.priceMeasurement', bucketTotal);
    assertTimelineGap(bucket.unclassified, 'overview timeline bucket.unclassified');
    assertTimelineEntries(bucket.byKey, seriesKeys, 'overview timeline bucket');
  }
};

const LOCAL_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

const requireLocalDayKey = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !LOCAL_DAY_KEY.test(value)) {
    throw new Error(`${label} must be a YYYY-MM-DD local day`);
  }
  return value;
};

const assertTimelineRangeTotals = (value: unknown, seriesKeys: ReadonlySet<string>): void => {
  if (value === null) {
    return;
  }
  const label = 'overview timeline.rangeTotals';
  const totals = requireRecord(value, label);
  assertExactKeys(
    totals,
    ['byKey', 'firstDay', 'lastDay', 'priceMeasurement', 'sessions', 'tokens', 'total', 'unclassified'],
    label,
  );
  const firstDay = requireLocalDayKey(totals.firstDay, `${label}.firstDay`);
  const lastDay = requireLocalDayKey(totals.lastDay, `${label}.lastDay`);
  if (firstDay > lastDay) {
    throw new Error(`${label} days are out of order`);
  }
  requireNonNegativeSafeInteger(totals.sessions, `${label}.sessions`);
  requireNonNegativeSafeInteger(totals.tokens, `${label}.tokens`);
  const total = requireFiniteNumber(totals.total, `${label}.total`);
  assertApiPriceMeasurement(totals.priceMeasurement, `${label}.priceMeasurement`, total);
  assertTimelineGap(totals.unclassified, `${label}.unclassified`);
  assertTimelineEntries(totals.byKey, seriesKeys, label);
};

const assertFocusedTimeline = (value: unknown, expected: FocusedOverviewRequest['timeline']): void => {
  if (value === null) {
    return;
  }
  const timeline = requireRecord(value, 'overview timeline');
  assertExactKeys(
    timeline,
    [
      'buckets',
      'dimension',
      'first',
      'grandSessions',
      'grandTokens',
      'grandTotal',
      'granularity',
      'last',
      'maxBucketSessions',
      'maxBucketTokens',
      'maxBucketTotal',
      'priceMeasurement',
      'rangeTotals',
      'series',
      'unclassified',
    ],
    'overview timeline',
  );
  if (timeline.dimension !== expected.dimension || timeline.granularity !== expected.granularity) {
    throw new Error('overview timeline does not match the requested dimension and granularity');
  }
  requireIsoTimestamp(timeline.first, 'overview timeline.first');
  requireIsoTimestamp(timeline.last, 'overview timeline.last');
  requireNonNegativeSafeInteger(timeline.grandSessions, 'overview timeline.grandSessions');
  requireNonNegativeSafeInteger(timeline.grandTokens, 'overview timeline.grandTokens');
  const grandTotal = requireFiniteNumber(timeline.grandTotal, 'overview timeline.grandTotal');
  assertApiPriceMeasurement(timeline.priceMeasurement, 'overview timeline.priceMeasurement', grandTotal);
  requireNonNegativeSafeInteger(timeline.maxBucketSessions, 'overview timeline.maxBucketSessions');
  requireNonNegativeSafeInteger(timeline.maxBucketTokens, 'overview timeline.maxBucketTokens');
  requireFiniteNumber(timeline.maxBucketTotal, 'overview timeline.maxBucketTotal');
  const seriesKeys = assertTimelineSeries(timeline.series);
  assertTimelineBuckets(timeline.buckets, seriesKeys);
  assertTimelineRangeTotals(timeline.rangeTotals, seriesKeys);
  assertTimelineGap(timeline.unclassified, 'overview timeline.unclassified');
};

const assertOverviewSessionItem = (value: unknown, label: string, requireAggregateCount = false): void => {
  const item = requireRecord(value, label);
  const requiredKeys = [
    'costApprox',
    'costKnown',
    'durationMs',
    'harness',
    'kind',
    'label',
    'row',
    'sessionCount',
    'unmeasuredSessions',
  ];
  assertExactKeys(item, requireAggregateCount ? [...requiredKeys, 'aggregateCount'] : requiredKeys, label);
  requireFiniteNumber(item.costApprox, `${label}.costApprox`);
  if (typeof item.costKnown !== 'boolean') {
    throw new Error(`${label}.costKnown must be a boolean`);
  }
  if (item.durationMs !== null) {
    requireFiniteNumber(item.durationMs, `${label}.durationMs`);
  }
  requireString(item.harness, `${label}.harness`);
  requireString(item.label, `${label}.label`);
  if (!(item.kind === 'campaign' || item.kind === 'session')) {
    throw new Error(`${label}.kind is invalid`);
  }
  parseSessionPresentationRow(item.row, `${label}.row`);
  requirePositiveSafeInteger(item.sessionCount, `${label}.sessionCount`);
  requireNonNegativeSafeInteger(item.unmeasuredSessions, `${label}.unmeasuredSessions`);
  requireAtMostSessionCount(item, label);
  if (requireAggregateCount) {
    requirePositiveSafeInteger(item.aggregateCount, `${label}.aggregateCount`);
  }
};

const assertHeatmap = (value: unknown): void => {
  if (value === null) {
    return;
  }
  const heatmap = requireRecord(value, 'overview heatmap');
  assertExactKeys(heatmap, ['monthLabels', 'todayKey', 'weeks'], 'overview heatmap');
  assertStringArray(heatmap.monthLabels, 'overview heatmap.monthLabels', 106);
  requireString(heatmap.todayKey, 'overview heatmap.todayKey');
  if (
    !Array.isArray(heatmap.weeks) ||
    heatmap.weeks.length > 106 ||
    heatmap.monthLabels.length !== heatmap.weeks.length
  ) {
    throw new Error('overview heatmap weeks exceed their presentation bound');
  }
  for (const [weekIndex, valueWeek] of heatmap.weeks.entries()) {
    const week = requireRecord(valueWeek, `overview heatmap.weeks[${weekIndex}]`);
    assertExactKeys(week, ['days'], 'overview heatmap week');
    if (!Array.isArray(week.days) || week.days.length !== 7) {
      throw new Error('overview heatmap week must contain seven days');
    }
    for (const [dayIndex, valueDay] of week.days.entries()) {
      if (valueDay === null) {
        continue;
      }
      const day = requireRecord(valueDay, `overview heatmap.weeks[${weekIndex}].days[${dayIndex}]`);
      assertAllowedKeys(
        day,
        ['cost', 'date', 'level', 'priceMeasurement', 'sessions'],
        ['unmeasuredSessions'],
        'overview heatmap day',
      );
      const dayCost = requireFiniteNumber(day.cost, 'overview heatmap day.cost');
      assertApiPriceMeasurement(day.priceMeasurement, 'overview heatmap day.priceMeasurement', dayCost);
      requireIsoTimestamp(day.date, 'overview heatmap day.date');
      requireFiniteNumber(day.level, 'overview heatmap day.level', { maximum: 4 });
      requireNonNegativeSafeInteger(day.level, 'overview heatmap day.level');
      requireNonNegativeSafeInteger(day.sessions, 'overview heatmap day.sessions');
    }
  }
};

const assertPunchcard = (value: unknown): void => {
  if (value === null) {
    return;
  }
  const punchcard = requireRecord(value, 'overview punchcard');
  assertExactKeys(punchcard, ['cells', 'maxSessions'], 'overview punchcard');
  requireNonNegativeSafeInteger(punchcard.maxSessions, 'overview punchcard.maxSessions');
  if (!Array.isArray(punchcard.cells) || punchcard.cells.length !== 7) {
    throw new Error('overview punchcard must contain seven days');
  }
  for (const day of punchcard.cells) {
    if (!Array.isArray(day) || day.length !== 24) {
      throw new Error('overview punchcard days must contain 24 hours');
    }
    for (const valueCell of day) {
      const cell = requireRecord(valueCell, 'overview punchcard cell');
      assertAllowedKeys(cell, ['cost', 'sessions'], ['unmeasuredSessions'], 'overview punchcard cell');
      requireFiniteNumber(cell.cost, 'overview punchcard cell.cost');
      requireNonNegativeSafeInteger(cell.sessions, 'overview punchcard cell.sessions');
    }
  }
};

const assertOverviewRecords = (value: unknown): void => {
  if (value === null) {
    return;
  }
  const records = requireRecord(value, 'overview records');
  assertExactKeys(records, ['busiest', 'longest', 'streak', 'streakEnd', 'topCost'], 'overview records');
  if (records.busiest !== null) {
    const busiest = requireRecord(records.busiest, 'overview records.busiest');
    assertAllowedKeys(busiest, ['cost', 'date', 'sessions'], ['unmeasuredSessions'], 'overview records.busiest');
    requireFiniteNumber(busiest.cost, 'overview records.busiest.cost');
    requireIsoTimestamp(busiest.date, 'overview records.busiest.date');
    requirePositiveSafeInteger(busiest.sessions, 'overview records.busiest.sessions');
  }
  if (records.longest !== null) {
    assertOverviewSessionItem(records.longest, 'overview records.longest');
  }
  requireNonNegativeSafeInteger(records.streak, 'overview records.streak');
  if (records.streakEnd !== null) {
    requireIsoTimestamp(records.streakEnd, 'overview records.streakEnd');
  }
  if (records.topCost !== null) {
    assertOverviewSessionItem(records.topCost, 'overview records.topCost');
  }
};

const assertAxisDomain = (value: unknown, label: string): void => {
  const domain = requireRecord(value, label);
  assertExactKeys(domain, ['max', 'min'], label);
  const maximum = requireFiniteNumber(domain.max, `${label}.max`, { minimum: Number.NEGATIVE_INFINITY });
  const minimum = requireFiniteNumber(domain.min, `${label}.min`, { minimum: Number.NEGATIVE_INFINITY });
  if (minimum > maximum) {
    throw new Error(`${label} minimum exceeds maximum`);
  }
};

const assertAxisTicks = (value: unknown, label: string, maximumLength: number): void => {
  if (!Array.isArray(value) || value.length > maximumLength) {
    throw new Error(`${label} exceeds its presentation bound`);
  }
  for (const rawTick of value) {
    const tick = requireRecord(rawTick, label);
    assertExactKeys(tick, ['label', 'value'], label);
    requireString(tick.label, `${label}.label`);
    requireFiniteNumber(tick.value, `${label}.value`);
  }
};

const assertSessionShape = (value: unknown): void => {
  if (value === null) {
    return;
  }
  const shape = requireRecord(value, 'overview session shape');
  assertExactKeys(
    shape,
    ['harnesses', 'harnessSummaries', 'outliers', 'points', 'totalPoints', 'xDomain', 'xTicks', 'yDomain', 'yTicks'],
    'overview session shape',
  );
  assertStringArray(shape.harnesses, 'overview session shape.harnesses', 240);
  if (!Array.isArray(shape.harnessSummaries) || shape.harnessSummaries.length > 240) {
    throw new Error('overview session shape harness summaries exceed their presentation bound');
  }
  for (const rawSummary of shape.harnessSummaries) {
    const summary = requireRecord(rawSummary, 'overview session shape harness summary');
    assertExactKeys(
      summary,
      ['costMax', 'costMin', 'durationMax', 'durationMin', 'groups', 'harness', 'sessions'],
      'overview session shape harness summary',
    );
    for (const key of ['costMax', 'costMin', 'durationMax', 'durationMin'] as const) {
      requireFiniteNumber(summary[key], `overview session shape harness summary.${key}`);
    }
    requireNonNegativeSafeInteger(summary.groups, 'overview session shape harness summary.groups');
    requireString(summary.harness, 'overview session shape harness summary.harness');
    requireNonNegativeSafeInteger(summary.sessions, 'overview session shape harness summary.sessions');
  }
  if (!Array.isArray(shape.outliers) || shape.outliers.length > 6) {
    throw new Error('overview session shape outliers exceed their presentation bound');
  }
  for (const outlier of shape.outliers) {
    assertOverviewSessionItem(outlier, 'overview session shape outlier');
  }
  if (!Array.isArray(shape.points) || shape.points.length > 240) {
    throw new Error('overview session shape points exceed their presentation bound');
  }
  for (const point of shape.points) {
    assertOverviewSessionItem(point, 'overview session shape point', true);
  }
  requireNonNegativeSafeInteger(shape.totalPoints, 'overview session shape.totalPoints');
  assertAxisDomain(shape.xDomain, 'overview session shape.xDomain');
  assertAxisTicks(shape.xTicks, 'overview session shape.xTicks', 4);
  assertAxisDomain(shape.yDomain, 'overview session shape.yDomain');
  assertAxisTicks(shape.yTicks, 'overview session shape.yTicks', 5);
};

const assertAdvancedSummary = (value: unknown): void => {
  if (value === null) {
    return;
  }
  const summary = requireRecord(value, 'overview advanced summary');
  assertExactKeys(summary, ['hasPunchcard', 'hasSessionShape', 'summary'], 'overview advanced summary');
  if (typeof summary.hasPunchcard !== 'boolean' || typeof summary.hasSessionShape !== 'boolean') {
    throw new Error('overview advanced summary flags must be booleans');
  }
  requireString(summary.summary, 'overview advanced summary.summary');
};

const assertExecutiveGroups = (value: unknown, label: string): void => {
  if (!Array.isArray(value) || value.length > MAX_EXECUTIVE_GROUPS) {
    throw new Error(`${label} must be an array of at most ${MAX_EXECUTIVE_GROUPS} groups`);
  }
  const keys = new Set<string>();
  for (const [index, rawGroup] of value.entries()) {
    const groupLabel = `${label}[${index}]`;
    const group = requireRecord(rawGroup, groupLabel);
    assertExactKeys(
      group,
      ['key', 'label', 'priceMeasurement', 'processedTokens', 'sessions', 'total', 'unmeasuredSessions'],
      groupLabel,
    );
    const key = requireString(group.key, `${groupLabel}.key`);
    const displayLabel = requireString(group.label, `${groupLabel}.label`);
    if (key.length === 0 || key !== key.trim() || keys.has(key)) {
      throw new Error(`${label} keys must be non-empty, trimmed, and unique`);
    }
    if (displayLabel.length === 0 || displayLabel !== displayLabel.trim()) {
      throw new Error(`${groupLabel}.label must be a non-empty trimmed string`);
    }
    keys.add(key);
    assertUnmeasuredWithinSessions(
      group.unmeasuredSessions,
      requireNonNegativeSafeInteger(group.sessions, `${groupLabel}.sessions`),
      groupLabel,
    );
    requireFiniteNumber(group.processedTokens, `${groupLabel}.processedTokens`);
    const total = requireFiniteNumber(group.total, `${groupLabel}.total`);
    assertApiPriceMeasurement(group.priceMeasurement, `${groupLabel}.priceMeasurement`, total);
  }
};

const assertExecutiveOverview = (value: unknown): void => {
  const executive = requireRecord(value, 'overview executive');
  assertExactKeys(executive, ['harnesses', 'models'], 'overview executive');
  assertExecutiveGroups(executive.harnesses, 'overview executive.harnesses');
  assertExecutiveGroups(executive.models, 'overview executive.models');
};

const assertOverviewView = (value: unknown, includeAdvanced: boolean): void => {
  const view = requireRecord(value, 'overview view');
  assertExactKeys(
    view,
    [
      'advancedSummary',
      'executive',
      'heatmap',
      'previousSummary',
      'punchcard',
      'records',
      'sessionShape',
      'topSessions',
    ],
    'overview view',
  );
  assertAdvancedSummary(view.advancedSummary);
  assertExecutiveOverview(view.executive);
  assertHeatmap(view.heatmap);
  if (view.previousSummary !== null) {
    assertFocusedSummary(view.previousSummary, 'overview previous summary');
  }
  assertPunchcard(view.punchcard);
  assertOverviewRecords(view.records);
  assertSessionShape(view.sessionShape);
  if (!Array.isArray(view.topSessions) || view.topSessions.length > 5) {
    throw new Error('overview top sessions must be a bounded array');
  }
  for (const item of view.topSessions) {
    assertOverviewSessionItem(item, 'overview top session');
  }
  if (view.advancedSummary !== null) {
    const advancedSummary = requireRecord(view.advancedSummary, 'overview advanced summary');
    if (
      advancedSummary.hasPunchcard !== (view.punchcard !== null) ||
      advancedSummary.hasSessionShape !== (view.sessionShape !== null)
    ) {
      throw new Error('overview advanced summary flags do not match the included analyses');
    }
  } else if (view.punchcard !== null || view.sessionShape !== null) {
    throw new Error('overview advanced summary is missing for included analyses');
  }
  if (!includeAdvanced && (view.advancedSummary !== null || view.punchcard !== null || view.sessionShape !== null)) {
    throw new Error('overview contains advanced analysis that was not requested');
  }
};

const ANALYTICS_GROUP_KEYS = [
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

const assertAnalyticsGroup = (value: unknown, label: string): void => {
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
  if (group.unpriced === 0 && group.unpricedFreshTokens !== 0) {
    throw new Error(`${label}.unpricedFreshTokens requires an unpriced session`);
  }
};

/** A partial measurement needs a session (or model segment) counted unpriced: it has tokens without a price. */
const assertPartialBesideUnpriced = (measurement: unknown, unpriced: boolean, label: string): void => {
  if (requireRecord(measurement, label).state === 'partially measured' && !unpriced) {
    throw new Error(`${label} is partially measured without an unpriced session`);
  }
};

/** A group's sessions without token counters: a non-negative safe integer not above its sessions (ADR 0118). */
const assertUnmeasuredWithinSessions = (value: unknown, sessions: number, label: string): void => {
  if (requireNonNegativeSafeInteger(value, `${label}.unmeasuredSessions`) > sessions) {
    throw new Error(`${label}.unmeasuredSessions exceeds its sessions`);
  }
};

const assertBreakdownGroup = (value: unknown, label: string): void => {
  const group = requireRecord(value, label);
  assertExactKeys(group, [...ANALYTICS_GROUP_KEYS, 'priceMeasurement', 'unmeasuredSessions'], label);
  const { priceMeasurement, unmeasuredSessions, ...analytics } = group;
  assertAnalyticsGroup(analytics, label);
  assertUnmeasuredWithinSessions(unmeasuredSessions, analytics.sessions as number, label);
  assertApiPriceMeasurement(priceMeasurement, `${label}.priceMeasurement`, analytics.costSum as number);
  assertPartialBesideUnpriced(priceMeasurement, (analytics.unpriced as number) > 0, `${label}.priceMeasurement`);
};

const ANALYTICS_SUMMARY_KEYS = [
  'averageDurationMs',
  'byHarness',
  'byModel',
  'byProvider',
  'costPer100Lines',
  'durationMs',
  'durationRows',
  'lineCount',
  'linesA',
  'linesD',
  'meanCost',
  'medianCost',
  'pricedCount',
  'recentSessions',
  'sessionCount',
  'tools',
  'totalCost',
  'turns',
  'unpricedCount',
] as const;

const assertAnalyticsSummary = (value: unknown, label: string): void => {
  const summary = requireRecord(value, label);
  assertExactKeys(summary, ANALYTICS_SUMMARY_KEYS, label);
  for (const key of ['averageDurationMs', 'costPer100Lines'] as const) {
    if (summary[key] !== null) {
      requireFiniteNumber(summary[key], `${label}.${key}`);
    }
  }
  for (const key of [
    'durationMs',
    'lineCount',
    'linesA',
    'linesD',
    'meanCost',
    'medianCost',
    'tools',
    'totalCost',
    'turns',
  ] as const) {
    requireFiniteNumber(summary[key], `${label}.${key}`);
  }
  for (const key of ['durationRows', 'pricedCount', 'recentSessions', 'sessionCount', 'unpricedCount'] as const) {
    requireNonNegativeSafeInteger(summary[key], `${label}.${key}`);
  }
  for (const key of ['byHarness', 'byModel', 'byProvider'] as const) {
    if (!Array.isArray(summary[key])) {
      throw new Error(`${label}.${key} must be an array`);
    }
    for (const [index, group] of summary[key].entries()) {
      assertAnalyticsGroup(group, `${label}.${key}[${index}]`);
    }
  }
};

const PROJECT_GROUP_KEYS = [
  'cache',
  'cost',
  'fresh',
  'key',
  'label',
  'lineMeasurement',
  'linesAdded',
  'linesDeleted',
  'priced',
  'priceMeasurement',
  'sessions',
  'tools',
  'turns',
  'unmeasuredSessions',
] as const;

const assertFocusedProjectGroup = (value: unknown, label: string): void => {
  const group = requireRecord(value, label);
  assertExactKeys(group, PROJECT_GROUP_KEYS, label);
  requireString(group.key, `${label}.key`);
  requireString(group.label, `${label}.label`);
  for (const key of PROJECT_GROUP_KEYS) {
    if (
      key !== 'key' &&
      key !== 'label' &&
      key !== 'lineMeasurement' &&
      key !== 'priceMeasurement' &&
      key !== 'unmeasuredSessions'
    ) {
      requireFiniteNumber(group[key], `${label}.${key}`);
    }
  }
  for (const key of ['priced', 'sessions'] as const) {
    requireNonNegativeSafeInteger(group[key], `${label}.${key}`);
  }
  assertUnmeasuredWithinSessions(group.unmeasuredSessions, group.sessions as number, label);
  assertApiPriceMeasurement(group.priceMeasurement, `${label}.priceMeasurement`, group.cost as number);
  assertPartialBesideUnpriced(
    group.priceMeasurement,
    (group.priced as number) < (group.sessions as number),
    `${label}.priceMeasurement`,
  );
  const lineMeasurement = requireRecord(group.lineMeasurement, `${label}.lineMeasurement`);
  assertExactKeys(lineMeasurement, ['measuredSessions', 'totalSessions'], `${label}.lineMeasurement`);
  const measuredSessions = requireNonNegativeSafeInteger(
    lineMeasurement.measuredSessions,
    `${label}.lineMeasurement.measuredSessions`,
  );
  const totalSessions = requireNonNegativeSafeInteger(
    lineMeasurement.totalSessions,
    `${label}.lineMeasurement.totalSessions`,
  );
  if (measuredSessions > totalSessions || totalSessions !== group.sessions) {
    throw new Error(`${label}.lineMeasurement is inconsistent with sessions`);
  }
};

const assertBreakdownGroups = (value: unknown): void => {
  const groups = requireRecord(value, 'breakdown groups');
  assertExactKeys(groups, ['harnesses', 'harnessProviders', 'models', 'projects', 'providers'], 'breakdown groups');
  for (const key of ['harnesses', 'harnessProviders', 'models', 'providers'] as const) {
    if (!Array.isArray(groups[key])) {
      throw new Error(`breakdown groups.${key} must be an array`);
    }
    for (const [index, group] of groups[key].entries()) {
      assertBreakdownGroup(group, `breakdown groups.${key}[${index}]`);
    }
  }
  if (!Array.isArray(groups.projects)) {
    throw new Error('breakdown groups.projects must be an array');
  }
  for (const [index, group] of groups.projects.entries()) {
    assertFocusedProjectGroup(group, `breakdown groups.projects[${index}]`);
  }
};

const assertProjectGroupConfigs = (value: unknown): void => {
  if (!Array.isArray(value)) {
    throw new Error('breakdown context.projectGroupConfigs must be an array');
  }
  for (const rawConfig of value) {
    const config = requireRecord(rawConfig, 'breakdown project group config');
    assertExactKeys(config, ['id', 'name', 'sources'], 'breakdown project group config');
    if (!Array.isArray(config.sources)) {
      throw new Error('breakdown project group config sources must be an array');
    }
    for (const rawSource of config.sources) {
      const source = requireRecord(rawSource, 'breakdown project group selector');
      assertAllowedKeys(
        source,
        [],
        ['gitRemote', 'machineId', 'project', 'sourcePath'],
        'breakdown project group selector',
      );
    }
  }
  parseProjectGroupConfigs(value);
};

const assertReportProjectSource = (value: unknown, label: string): void => {
  const source = requireRecord(value, label);
  assertExactKeys(
    source,
    ['gitRemote', 'id', 'machineId', 'machineLabel', 'project', 'sessions', 'sourcePath', 'tokens'],
    label,
  );
  for (const key of ['gitRemote', 'id', 'machineId', 'machineLabel', 'project', 'sourcePath'] as const) {
    requireString(source[key], `${label}.${key}`);
  }
  requireNonNegativeSafeInteger(source.sessions, `${label}.sessions`);
  requireFiniteNumber(source.tokens, `${label}.tokens`);
};

const assertReportProjectGroup = (value: unknown, label: string): void => {
  const group = requireRecord(value, label);
  assertExactKeys(
    group,
    [
      'cache',
      'cost',
      'fresh',
      'grouped',
      'id',
      'linesAdded',
      'linesDeleted',
      'name',
      'priced',
      'sessions',
      'sources',
      'tokens',
      'tools',
      'turns',
    ],
    label,
  );
  if (typeof group.grouped !== 'boolean') {
    throw new Error(`${label}.grouped must be a boolean`);
  }
  requireString(group.id, `${label}.id`);
  requireString(group.name, `${label}.name`);
  for (const key of ['cache', 'cost', 'fresh', 'linesAdded', 'linesDeleted', 'tokens', 'tools', 'turns'] as const) {
    requireFiniteNumber(group[key], `${label}.${key}`);
  }
  requireNonNegativeSafeInteger(group.priced, `${label}.priced`);
  requireNonNegativeSafeInteger(group.sessions, `${label}.sessions`);
  if (!Array.isArray(group.sources)) {
    throw new Error(`${label}.sources must be an array`);
  }
  for (const [index, source] of group.sources.entries()) {
    assertReportProjectSource(source, `${label}.sources[${index}]`);
  }
};

const assertBreakdownContext = (value: unknown): void => {
  const context = requireRecord(value, 'breakdown context');
  assertAllowedKeys(
    context,
    [],
    ['cursorCommitAttribution', 'projectGroupConfigs', 'projectGroups', 'warnings'],
    'breakdown context',
  );
  // Older immutable projections include retired attribution; readers intentionally ignore it.
  if (context.projectGroupConfigs !== undefined) {
    assertProjectGroupConfigs(context.projectGroupConfigs);
  }
  if (context.projectGroups !== undefined) {
    if (!Array.isArray(context.projectGroups)) {
      throw new Error('breakdown context.projectGroups must be an array');
    }
    for (const [index, group] of context.projectGroups.entries()) {
      assertReportProjectGroup(group, `breakdown context.projectGroups[${index}]`);
    }
  }
  if (context.warnings !== undefined && !isUsageReportWarnings(context.warnings)) {
    throw new Error('breakdown context.warnings is invalid');
  }
};

const assertFocusedMachineFreshness = (value: unknown): void => {
  const freshness = requireRecord(value, 'support machine freshness');
  requireIsoTimestamp(freshness.observedAt, 'support machine freshness.observedAt');
  requireNonNegativeSafeInteger(freshness.omittedMachines, 'support machine freshness.omittedMachines');
  requireNonNegativeSafeInteger(freshness.skippedRows, 'support machine freshness.skippedRows');
  if (freshness.kind === 'unavailable') {
    assertExactKeys(
      freshness,
      ['kind', 'observedAt', 'omittedMachines', 'reason', 'skippedRows'],
      'support machine freshness',
    );
    if (!(freshness.reason === 'bootstrap-budget' || freshness.reason === 'not-captured')) {
      throw new Error('support machine freshness.reason is invalid');
    }
    return;
  }
  if (freshness.kind !== 'available') {
    throw new Error('support machine freshness.kind is invalid');
  }
  assertExactKeys(
    freshness,
    ['kind', 'machines', 'observedAt', 'omittedMachines', 'skippedRows'],
    'support machine freshness',
  );
  if (!Array.isArray(freshness.machines) || freshness.machines.length > 100) {
    throw new Error('support machine freshness.machines must be a bounded array');
  }
  const machineIds = new Set<string>();
  for (const [index, rawMachine] of freshness.machines.entries()) {
    const machine = requireRecord(rawMachine, `support machine freshness.machines[${index}]`);
    assertExactKeys(machine, ['id', 'label', 'lastSeenAt'], `support machine freshness.machines[${index}]`);
    const id = requireString(machine.id, `support machine freshness.machines[${index}].id`);
    const label = requireString(machine.label, `support machine freshness.machines[${index}].label`);
    requireIsoTimestamp(machine.lastSeenAt, `support machine freshness.machines[${index}].lastSeenAt`);
    if (id.length === 0 || label.length === 0 || machineIds.has(id)) {
      throw new Error('support machine freshness IDs and labels must be non-empty and IDs must be unique');
    }
    machineIds.add(id);
  }
};

const assertBootstrapSupport = (value: unknown): void => {
  const support = requireRecord(value, 'bootstrap support');
  assertAllowedKeys(
    support,
    ['analytics', 'filters', 'generatedAt', 'omittedRows', 'timeZone'],
    ['datasets', 'warnings'],
    'bootstrap support',
  );
  assertAnalyticsSummary(support.analytics, 'bootstrap support.analytics');
  assertReportFilters(support.filters, 'bootstrap support.filters');
  requireIsoTimestamp(support.generatedAt, 'bootstrap support.generatedAt');
  requireNonNegativeSafeInteger(support.omittedRows, 'bootstrap support.omittedRows');
  if (!isReportTimeZone(support.timeZone)) {
    throw new Error('bootstrap support.timeZone is invalid');
  }
  if (support.datasets !== undefined) {
    const datasets = requireRecord(support.datasets, 'bootstrap support.datasets');
    assertAllowedKeys(datasets, [], ['providerStatus'], 'bootstrap support.datasets');
    if (datasets.providerStatus !== undefined && parseProviderStatusDataset(datasets.providerStatus) === null) {
      throw new Error('bootstrap support.datasets.providerStatus is invalid');
    }
  }
  if (support.warnings !== undefined && !isUsageReportWarnings(support.warnings)) {
    throw new Error('bootstrap support.warnings is invalid');
  }
};

const assertSupportTruncation = (value: unknown): void => {
  const truncation = requireRecord(value, 'support truncation');
  const keys = [
    'filterProjectOmitted',
    'filterSinceOmitted',
    'harnessOptionsOmitted',
    'machineOptionsOmitted',
    'providerRowsOmitted',
    'providerStatusesOmitted',
    'warningsOmitted',
  ] as const;
  assertExactKeys(truncation, keys, 'support truncation');
  for (const key of keys) {
    requireNonNegativeSafeInteger(truncation[key], `support truncation.${key}`);
  }
};

const assertFocusedDateDomain = (value: unknown, label: string): void => {
  if (value === null) {
    return;
  }
  const domain = requireRecord(value, label);
  assertExactKeys(domain, ['first', 'last'], label);
  const first = requireIsoTimestamp(domain.first, `${label}.first`);
  const last = requireIsoTimestamp(domain.last, `${label}.last`);
  if (Date.parse(first) > Date.parse(last)) {
    throw new Error(`${label}.first must not be later than ${label}.last`);
  }
};

// ---------------------------------------------------------------------------------------------------
// Result schemas: request-independent structure (what any focused answer must be). The parsers add the
// checks that tie an answer to its request (revision, fingerprint, timeline, advanced analyses, token
// flow) and return the answer built from the value they were given. Refused answers keep the message of
// the first fault in the order the `assert*` checks above have always run.
// ---------------------------------------------------------------------------------------------------

/** Whether `parse` (a hand guard of another module, embedded as it is) accepts the value. */
const accepts =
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
    Schema.makeFilter((value: number) => Number.isFinite(value) && value >= minimum && value <= maximum, {
      expected: `a finite number between ${minimum} and ${maximum}`,
    }),
  );
const FiniteNonNegativeSchema = finiteBetween(0);
const FiniteSchema = finiteBetween(Number.NEGATIVE_INFINITY);
const NonNegativeSafeIntegerSchema = Schema.Number.check(
  Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value >= 0, {
    expected: 'a non-negative safe integer',
  }),
);
const PositiveSafeIntegerSchema = Schema.Number.check(
  Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value > 0, {
    expected: 'a positive safe integer',
  }),
);
const NonEmptyStringSchema = Schema.String.check(Schema.isMinLength(1));
const NonEmptyTrimmedStringSchema = Schema.String.check(
  Schema.makeFilter((value: string) => value.length > 0 && value === value.trim(), {
    expected: 'a non-empty trimmed string',
  }),
);
const IsoTimestampSchema = Schema.declare(isStrictIsoTimestamp, { expected: 'a strict ISO timestamp' });
const PriceMeasurementSchema = Schema.declare(
  (value: unknown): value is ApiPriceMeasurement => accepts(parseApiPriceMeasurement)(value),
  { expected: 'an API price measurement' },
);
const JsonValueSchema = Schema.declare((value: unknown): value is unknown => isJsonValue(value), {
  expected: 'a finite JSON value',
});
const ReportTimeZoneSchema = Schema.declare(isReportTimeZone, { expected: 'a report time zone' });
const UsageReportWarningsSchema = Schema.declare(isUsageReportWarnings, { expected: 'usage report warnings' });

/** A count of unmeasured sessions that does not exceed the session count beside it (ADR 0118). */
const unmeasuredWithinSessionCount = Schema.makeFilter(
  ({ sessionCount, unmeasuredSessions }: { readonly sessionCount: number; readonly unmeasuredSessions: number }) =>
    unmeasuredSessions <= sessionCount,
  { expected: 'unmeasured sessions that do not exceed the session count' },
);

/** A group's count of unmeasured sessions that does not exceed its sessions (ADR 0118). */
const unmeasuredWithinSessions = Schema.makeFilter(
  ({ sessions, unmeasuredSessions }: { readonly sessions: number; readonly unmeasuredSessions: number }) =>
    unmeasuredSessions <= sessions,
  { expected: 'unmeasured sessions that do not exceed the sessions' },
);

/** A measurement whose known cost is the aggregate cost beside it. */
const pricedAt = <T>(cost: (value: T) => number, measurement: (value: T) => ApiPriceMeasurement) =>
  Schema.makeFilter((value: T) => measurement(value).knownCost === cost(value), {
    expected: 'a price measurement whose known cost matches its aggregate cost',
  });

const exactLength = (length: number) =>
  Schema.makeFilter((value: readonly unknown[]) => value.length === length, {
    expected: `an array of exactly ${length} entries`,
  });

const uniqueBy = <T>(key: (value: T) => string, expected: string) =>
  Schema.makeFilter((values: readonly T[]) => new Set(values.map(key)).size === values.length, { expected });

/**
 * A string list read as the answer has always read it: holes are skipped (and kept), every present entry
 * is a string. A declared list rather than `Schema.Array`, which refuses holes.
 */
const presentStringList = (maximumLength = Number.POSITIVE_INFINITY) =>
  Schema.declare(
    (value: unknown): value is readonly string[] =>
      Array.isArray(value) && value.length <= maximumLength && !value.some((entry) => typeof entry !== 'string'),
    { expected: `a list of at most ${maximumLength} strings` },
  );

/**
 * Checks that the whole answer is finite JSON before the structure reads it, as the answer has always
 * been checked (holes are skipped).
 */
const finiteJson = <S extends Schema.Top>(schema: S) =>
  Schema.declare((value: unknown): value is S['Encoded'] => isJsonValue(value), {
    expected: 'a finite JSON value',
  }).pipe(Schema.decodeTo(schema));

const ReportFiltersSchema = Schema.Struct({
  limit: Schema.NullOr(NonNegativeSafeIntegerSchema),
  minTokens: NonNegativeSafeIntegerSchema,
  project: Schema.NullOr(Schema.String),
  since: Schema.NullOr(IsoTimestampSchema),
  sort: Schema.Literals(['cost', 'date', 'tokens']),
});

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
      pricedMeasuredSessions === undefined || pricedMeasuredSessions <= sessionCount - unmeasuredSessions,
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
    unmeasuredSessions === undefined || unmeasuredSessions <= sessions,
  { expected: 'unmeasured sessions within the bucket session count' },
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
          sessions: NonNegativeSafeIntegerSchema,
          unmeasuredSessions: Schema.optionalKey(NonNegativeSafeIntegerSchema),
        }).check(counterCoverageWithinBucket),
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
        sessions: PositiveSafeIntegerSchema,
        unmeasuredSessions: Schema.optionalKey(NonNegativeSafeIntegerSchema),
      }).check(counterCoverageWithinBucket),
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
    ({ advancedSummary, punchcard, sessionShape }) =>
      advancedSummary === null
        ? punchcard === null && sessionShape === null
        : advancedSummary.hasPunchcard === (punchcard !== null) &&
          advancedSummary.hasSessionShape === (sessionShape !== null),
    { expected: 'an advanced summary that names exactly the included analyses' },
  ),
);

const FocusedDateDomainSchema = Schema.NullOr(
  Schema.Struct({ first: IsoTimestampSchema, last: IsoTimestampSchema }).check(
    Schema.makeFilter(({ first, last }) => Date.parse(first) <= Date.parse(last), {
      expected: 'a first date not later than the last',
    }),
  ),
);

const FocusedOverviewResultSchema = finiteJson(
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

const decodeFocusedOverviewResult = decodeOwned(FocusedOverviewResultSchema);

const analyticsGroupFields = {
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
const unpricedFreshTokensBesideUnpriced = Schema.makeFilter(
  ({ unpriced, unpricedFreshTokens }: { readonly unpriced: number; readonly unpricedFreshTokens: number }) =>
    unpriced !== 0 || unpricedFreshTokens === 0,
  { expected: 'unpriced fresh tokens only beside an unpriced session' },
);
const AnalyticsGroupSchema = Schema.Struct(analyticsGroupFields).check(unpricedFreshTokensBesideUnpriced);

/** A partial measurement only beside a session (or model segment) counted unpriced. */
const partialBesideUnpriced = <T>(unpriced: (value: T) => boolean, measurement: (value: T) => ApiPriceMeasurement) =>
  Schema.makeFilter((value: T) => measurement(value).state !== 'partially measured' || unpriced(value), {
    expected: 'a partial price measurement only beside an unpriced session',
  });

const BreakdownGroupSchema = Schema.Struct({
  ...analyticsGroupFields,
  priceMeasurement: PriceMeasurementSchema,
  unmeasuredSessions: NonNegativeSafeIntegerSchema,
}).check(
  unpricedFreshTokensBesideUnpriced,
  unmeasuredWithinSessions,
  pricedAt(
    (group) => group.costSum,
    (group) => group.priceMeasurement,
  ),
  partialBesideUnpriced(
    (group) => group.unpriced > 0,
    (group) => group.priceMeasurement,
  ),
);

const FocusedProjectGroupSchema = Schema.Struct({
  cache: FiniteNonNegativeSchema,
  cost: FiniteNonNegativeSchema,
  fresh: FiniteNonNegativeSchema,
  key: Schema.String,
  label: Schema.String,
  lineMeasurement: Schema.Struct({
    measuredSessions: NonNegativeSafeIntegerSchema,
    totalSessions: NonNegativeSafeIntegerSchema,
  }),
  linesAdded: FiniteNonNegativeSchema,
  linesDeleted: FiniteNonNegativeSchema,
  priced: NonNegativeSafeIntegerSchema,
  priceMeasurement: PriceMeasurementSchema,
  sessions: NonNegativeSafeIntegerSchema,
  tools: FiniteNonNegativeSchema,
  turns: FiniteNonNegativeSchema,
  unmeasuredSessions: NonNegativeSafeIntegerSchema,
}).check(
  unmeasuredWithinSessions,
  Schema.makeFilter(
    ({ lineMeasurement, sessions }) =>
      lineMeasurement.measuredSessions <= lineMeasurement.totalSessions && lineMeasurement.totalSessions === sessions,
    { expected: 'a line measurement consistent with its sessions' },
  ),
  pricedAt(
    (group) => group.cost,
    (group) => group.priceMeasurement,
  ),
  partialBesideUnpriced(
    (group) => group.priced < group.sessions,
    (group) => group.priceMeasurement,
  ),
);

const BreakdownGroupsSchema = Schema.Struct({
  harnesses: Schema.Array(BreakdownGroupSchema),
  harnessProviders: Schema.Array(BreakdownGroupSchema),
  models: Schema.Array(BreakdownGroupSchema),
  projects: Schema.Array(FocusedProjectGroupSchema),
  providers: Schema.Array(BreakdownGroupSchema),
});

/** Project group configs: each selector key from the known set, the whole read by `parseProjectGroupConfigs`. */
const ProjectGroupConfigsSchema = Schema.Array(
  Schema.Struct({
    id: JsonValueSchema,
    name: JsonValueSchema,
    sources: Schema.Array(
      Schema.Struct({
        gitRemote: Schema.optionalKey(JsonValueSchema),
        machineId: Schema.optionalKey(JsonValueSchema),
        project: Schema.optionalKey(JsonValueSchema),
        sourcePath: Schema.optionalKey(JsonValueSchema),
      }),
    ),
  }),
).check(Schema.makeFilter(accepts(parseProjectGroupConfigs), { expected: 'valid project group configs' }));

const ReportProjectGroupSchema = Schema.Struct({
  cache: FiniteNonNegativeSchema,
  cost: FiniteNonNegativeSchema,
  fresh: FiniteNonNegativeSchema,
  grouped: Schema.Boolean,
  id: Schema.String,
  linesAdded: FiniteNonNegativeSchema,
  linesDeleted: FiniteNonNegativeSchema,
  name: Schema.String,
  priced: NonNegativeSafeIntegerSchema,
  sessions: NonNegativeSafeIntegerSchema,
  sources: Schema.Array(
    Schema.Struct({
      gitRemote: Schema.String,
      id: Schema.String,
      machineId: Schema.String,
      machineLabel: Schema.String,
      project: Schema.String,
      sessions: NonNegativeSafeIntegerSchema,
      sourcePath: Schema.String,
      tokens: FiniteNonNegativeSchema,
    }),
  ),
  tokens: FiniteNonNegativeSchema,
  tools: FiniteNonNegativeSchema,
  turns: FiniteNonNegativeSchema,
});

const FocusedBreakdownResultSchema = finiteJson(
  Schema.Struct({
    context: Schema.Struct({
      // Older immutable projections include retired attribution; readers intentionally ignore it.
      cursorCommitAttribution: Schema.optionalKey(JsonValueSchema),
      projectGroupConfigs: Schema.optionalKey(ProjectGroupConfigsSchema),
      projectGroups: Schema.optionalKey(Schema.Array(ReportProjectGroupSchema)),
      warnings: Schema.optionalKey(UsageReportWarningsSchema),
    }),
    partitions: Schema.optionalKey(
      Schema.Array(SelectionGroupSchema).check(
        Schema.isMaxLength((MAX_SELECTION_GROUPS + 1) * focusedTimelineDimensions.length),
      ),
    ),
    groups: BreakdownGroupsSchema,
    requestFingerprint: Schema.String,
    revision: Schema.String,
    tokenFlow: Schema.optionalKey(
      Schema.declare((value: unknown): value is TokenFlow => accepts(parseTokenFlow)(value), {
        expected: 'a token flow',
      }),
    ),
  }),
);

const decodeFocusedBreakdownResult = decodeOwned(FocusedBreakdownResultSchema);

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
      Schema.isMaxLength(100),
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
    value.length <= 100 &&
    value.every((row) => Result.isSuccess(decodeSessionPresentationRow(row))),
  { expected: 'at most 100 presentation rows' },
);

const FocusedSupportResultSchema = finiteJson(
  Schema.Struct({
    dateDomain: FocusedDateDomainSchema,
    filterOptions: Schema.Struct({
      harness: presentStringList(100),
      machine: Schema.Array(Schema.Struct({ label: NonEmptyStringSchema, value: NonEmptyStringSchema })).check(
        Schema.isMaxLength(100),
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
    Schema.makeFilter(({ machineFreshness, support }) => machineFreshness.observedAt === support.generatedAt, {
      expected: 'machine freshness observed at the bootstrap generation timestamp',
    }),
  ),
);

const decodeFocusedSupportResult = decodeOwned(FocusedSupportResultSchema);

/**
 * Stored report support: a usage report payload without rows (read by `parseUsageReportPayload`, embedded
 * as it is), with an optional machine freshness.
 */
const isFocusedReportSupportShape = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value) || Object.hasOwn(value, 'rows') || Object.hasOwn(value, 'tableRows')) {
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

const decodeFocusedReportSupport = decodeOwned(FocusedReportSupportSchema);

const refuseFocusedReportSupport = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const support = requireRecord(value, 'focused report support');
  if (Object.hasOwn(support, 'rows') || Object.hasOwn(support, 'tableRows')) {
    throw new Error('Focused report support must not contain report rows');
  }
  const { machineFreshness, ...usageReportSupport } = support;
  parseUsageReportPayload({ ...usageReportSupport, rows: [], tableRows: [] });
  if (machineFreshness !== undefined) {
    assertFocusedMachineFreshness(machineFreshness);
  }
  if (support.facets !== undefined) {
    requireRecord(support.facets, 'support facets');
  }
  throw new Error(boundaryFailureMessage('focused report support', issues));
};

export const parseFocusedReportSupport = (value: unknown): FocusedReportSupport => {
  const decoded = decodeFocusedReportSupport(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedReportSupport(value, decoded.failure);
  }
  const support = value as Record<string, unknown>;
  return {
    ...support,
    ...(support.datasets === undefined ? {} : { datasets: parseReportDatasets(support.datasets) }),
    ...(support.facets === undefined
      ? {}
      : { facets: withoutRetiredCursorFacet(support.facets as Record<string, unknown>) }),
  } as unknown as FocusedReportSupport;
};

const refuseFocusedReportQueryResult = (
  kind: FocusedReportQueryKind,
  value: unknown,
  request: FocusedBreakdownRequest | FocusedOverviewRequest | FocusedRevisionRequest,
  issues: readonly BoundaryIssue[],
): never => {
  if (kind === 'overview') {
    const parsed = request as FocusedOverviewRequest;
    const record = assertResultEnvelope(
      value,
      ['dateDomain', 'metadata', 'requestFingerprint', 'revision', 'summary', 'timeline', 'view'],
      parsed.query.revision,
      focusedOverviewFingerprint(parsed),
    );
    assertFocusedDateDomain(record.dateDomain, 'overview dateDomain');
    const metadata = requireRecord(record.metadata, 'overview metadata');
    assertExactKeys(metadata, ['filters', 'generatedAt', 'omittedRows', 'timeZone'], 'overview metadata');
    assertReportFilters(metadata.filters, 'overview metadata.filters');
    requireIsoTimestamp(metadata.generatedAt, 'overview metadata.generatedAt');
    requireNonNegativeSafeInteger(metadata.omittedRows, 'overview metadata.omittedRows');
    if (!isReportTimeZone(metadata.timeZone)) {
      throw new Error('overview metadata.timeZone is invalid');
    }
    assertFocusedSummary(record.summary, 'overview summary');
    assertFocusedTimeline(record.timeline, parsed.timeline);
    assertOverviewView(record.view, parsed.includeAdvanced);
    throw new Error(boundaryFailureMessage('focused report result', issues));
  }
  if (kind === 'breakdown') {
    const parsed = request as FocusedBreakdownRequest;
    const record = assertResultEnvelope(
      value,
      [
        'context',
        'groups',
        'requestFingerprint',
        'revision',
        ...(parsed.includeObservatory ? ['tokenFlow'] : []),
        ...(parsed.partition ? ['partitions'] : []),
      ],
      parsed.query.revision,
      focusedBreakdownFingerprint(parsed),
    );
    if (parsed.includeObservatory) {
      parseTokenFlow(record.tokenFlow);
    }
    assertBreakdownGroups(record.groups);
    assertBreakdownContext(record.context);
    throw new Error(boundaryFailureMessage('focused report result', issues));
  }
  const parsed = request as FocusedRevisionRequest;
  const record = assertResultEnvelope(
    value,
    [
      'dateDomain',
      'filterOptions',
      'machineFreshness',
      'providerRows',
      'requestFingerprint',
      'revision',
      'support',
      'truncation',
    ],
    parsed.revision,
    focusedRevisionFingerprint(kind, parsed),
  );
  assertFocusedDateDomain(record.dateDomain, 'support dateDomain');
  assertFocusedMachineFreshness(record.machineFreshness);
  const options = requireRecord(record.filterOptions, 'support filter options');
  assertExactKeys(options, ['harness', 'machine', 'truncated'], 'support filter options');
  if (
    !Array.isArray(options.harness) ||
    options.harness.length > 100 ||
    !Array.isArray(options.machine) ||
    options.machine.length > 100 ||
    options.harness.some((entry) => typeof entry !== 'string') ||
    typeof options.truncated !== 'boolean'
  ) {
    throw new Error('Support filter options are invalid');
  }
  const machineValues = new Set<string>();
  for (const [index, entry] of options.machine.entries()) {
    const option = requireRecord(entry, `support filter options.machine[${index}]`);
    assertExactKeys(option, ['label', 'value'], `support filter options.machine[${index}]`);
    const label = requireString(option.label, `support filter options.machine[${index}].label`);
    const optionValue = requireString(option.value, `support filter options.machine[${index}].value`);
    if (label === '' || optionValue === '' || machineValues.has(optionValue)) {
      throw new Error('Support machine filter options must have unique non-empty values and labels');
    }
    machineValues.add(optionValue);
  }
  if (!Array.isArray(record.providerRows) || record.providerRows.length > 100) {
    throw new Error('Support provider rows are invalid');
  }
  record.providerRows.map((row, index) => parseSessionPresentationRow(row, `support providerRows[${index}]`));
  assertBootstrapSupport(record.support);
  const parsedMachineFreshness = requireRecord(record.machineFreshness, 'support machine freshness');
  const parsedBootstrapSupport = requireRecord(record.support, 'bootstrap support');
  if (parsedMachineFreshness.observedAt !== parsedBootstrapSupport.generatedAt) {
    throw new Error('Support machine freshness must use the bootstrap generation timestamp');
  }
  assertSupportTruncation(record.truncation);
  throw new Error(boundaryFailureMessage('focused report result', issues));
};

/** The issue of an answer the schema accepts but that answers another request (never a message on its own). */
const UNANSWERED_REQUEST: readonly BoundaryIssue[] = [{ message: 'does not answer its request', path: '' }];

const answersRequest = (
  result: { readonly requestFingerprint: string; readonly revision: string },
  revision: string,
  requestFingerprint: string,
): boolean => result.revision === revision && result.requestFingerprint === requestFingerprint;

// Only nonempty buckets carry a count. An absent count never means zero for a client that requested coverage.
const answersCounterCoverage = (result: typeof FocusedOverviewResultSchema.Type, requested: boolean): boolean => {
  const { summary, view } = result;
  const matches = (bucket: { readonly sessions: number; readonly unmeasuredSessions?: number } | null) =>
    bucket === null || Object.hasOwn(bucket, 'unmeasuredSessions') === (requested && bucket.sessions > 0);
  return (
    Object.hasOwn(summary, 'pricedMeasuredSessions') === requested &&
    !Object.hasOwn(view.previousSummary ?? {}, 'pricedMeasuredSessions') &&
    matches(view.records?.busiest ?? null) &&
    (view.heatmap?.weeks.every(({ days }) => days.every(matches)) ?? true) &&
    (view.punchcard?.cells.every((day) => day.every(matches)) ?? true)
  );
};

const parseFocusedOverviewResult = (value: unknown, input: FocusedOverviewRequest): FocusedOverviewResult => {
  const request = parseFocusedOverviewRequest(input);
  const requestFingerprint = focusedOverviewFingerprint(request);
  const decoded = decodeFocusedOverviewResult(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedReportQueryResult('overview', value, request, decoded.failure);
  }
  const { timeline, view } = decoded.success;
  if (
    !(
      answersRequest(decoded.success, request.query.revision, requestFingerprint) &&
      answersCounterCoverage(decoded.success, request.includeCounterCoverage === true)
    ) ||
    (timeline !== null &&
      (timeline.dimension !== request.timeline.dimension || timeline.granularity !== request.timeline.granularity)) ||
    (!request.includeAdvanced &&
      (view.advancedSummary !== null || view.punchcard !== null || view.sessionShape !== null))
  ) {
    return refuseFocusedReportQueryResult('overview', value, request, UNANSWERED_REQUEST);
  }
  return value as FocusedOverviewResult;
};

const parseFocusedBreakdownResult = (value: unknown, input: FocusedBreakdownRequest): FocusedBreakdownResult => {
  const request = parseFocusedBreakdownRequest(input);
  const requestFingerprint = focusedBreakdownFingerprint(request);
  const decoded = decodeFocusedBreakdownResult(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedReportQueryResult('breakdown', value, request, decoded.failure);
  }
  if (
    !answersRequest(decoded.success, request.query.revision, requestFingerprint) ||
    Object.hasOwn(decoded.success, 'partitions') !== Boolean(request.partition) ||
    Object.hasOwn(decoded.success, 'tokenFlow') !== (request.includeObservatory === true)
  ) {
    return refuseFocusedReportQueryResult('breakdown', value, request, UNANSWERED_REQUEST);
  }
  const record = value as Record<string, unknown>;
  const { cursorCommitAttribution: _retired, ...context } = record.context as Record<string, unknown>;
  return { ...record, context } as unknown as FocusedBreakdownResult;
};

const parseFocusedSupportResult = (value: unknown, input: FocusedRevisionRequest): FocusedSupportResult => {
  const request = parseFocusedRevisionRequest(input);
  const requestFingerprint = focusedRevisionFingerprint('support', request);
  const decoded = decodeFocusedSupportResult(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedReportQueryResult('support', value, request, decoded.failure);
  }
  if (!answersRequest(decoded.success, request.revision, requestFingerprint)) {
    return refuseFocusedReportQueryResult('support', value, request, UNANSWERED_REQUEST);
  }
  const record = value as Record<string, unknown> & { providerRows: SessionPresentationRow[] };
  return { ...record, providerRows: record.providerRows.map((row) => row) } as unknown as FocusedSupportResult;
};

export function parseFocusedReportQueryResult(
  kind: 'overview',
  value: unknown,
  request: FocusedOverviewRequest,
): FocusedOverviewResult;
export function parseFocusedReportQueryResult(
  kind: 'breakdown',
  value: unknown,
  request: FocusedBreakdownRequest,
): FocusedBreakdownResult;
export function parseFocusedReportQueryResult(
  kind: 'support',
  value: unknown,
  request: FocusedRevisionRequest,
): FocusedSupportResult;
export function parseFocusedReportQueryResult(
  kind: FocusedReportQueryKind,
  value: unknown,
  request: FocusedBreakdownRequest | FocusedOverviewRequest | FocusedRevisionRequest,
): FocusedReportQueryResult;
export function parseFocusedReportQueryResult(
  kind: FocusedReportQueryKind,
  value: unknown,
  request: FocusedBreakdownRequest | FocusedOverviewRequest | FocusedRevisionRequest,
): FocusedReportQueryResult {
  if (kind === 'overview') {
    return parseFocusedOverviewResult(value, request as FocusedOverviewRequest);
  }
  if (kind === 'breakdown') {
    return parseFocusedBreakdownResult(value, request as FocusedBreakdownRequest);
  }
  return parseFocusedSupportResult(value, request as FocusedRevisionRequest);
}

interface SelectionValue {
  key: string | null;
  label: string;
}
const selectionValues = (
  row: SessionPresentationRow,
  dimension: FocusedTimelineDimension,
  models: readonly string[],
): SelectionValue[] => {
  const one = (key?: string | null, label?: string) => [{ key: key || null, label: label || key || 'Not recorded' }];
  switch (dimension) {
    case 'campaign':
      return one(sessionCampaignIdentityForRow(row).campaignKey, row.sessionLabel);
    case 'harness':
      return one(row.harness);
    case 'machine':
      return one(row.source?.machineId, row.source?.machineLabel);
    case 'model':
      return sessionModelKeys(row)
        .filter((key) => !models.length || models.includes(key))
        .map((key) => ({ key, label: key }));
    case 'origin':
      return one(row.origin);
    case 'project':
      return one(row.projectKey, row.projectLabel);
    case 'provider':
      return one(row.providerDisplay);
    default:
      throw new Error('Unrecognized selection dimension');
  }
};

export const projectSelectionGroups = (
  rows: readonly SessionPresentationRow[],
  dimensions: readonly FocusedTimelineDimension[],
  text = '',
  models: readonly string[] = [],
): SelectionGroup[] => {
  const parent = dimensions[0];
  return (dimensions.length ? dimensions : focusedTimelineDimensions).flatMap((dimension) => {
    const groups = new Map<string, SelectionGroup>();
    for (const row of rows) {
      const ancestors = parent && dimension !== parent ? selectionValues(row, parent, models) : [undefined];
      for (const ancestor of ancestors) {
        for (const item of selectionValues(row, dimension, models)) {
          const id = JSON.stringify([ancestor?.key, item.key]);
          const prior = groups.get(id);
          groups.set(id, {
            dimension,
            ...item,
            ...(ancestor ? { parent: ancestor.key } : {}),
            sessions: (prior?.sessions ?? 0) + 1,
          });
        }
      }
    }
    return [...groups.values()]
      .filter(
        (item) =>
          dimension === 'origin' ||
          [dimension, item.label, item.key].join(' ').toLowerCase().includes(text.toLowerCase()),
      )
      .sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label))
      .slice(0, MAX_SELECTION_GROUPS + 1);
  });
};
