import * as Schema from 'effect/Schema';
import type { AnalyticsGroup, LineMeasurementAccumulator } from './analytics';
import type { TokenFlow } from './observatory';
import type { ApiPriceMeasurement } from './provenance';
import type { UsageReportPayload } from './report-data';
import type { SessionPresentationRow, SessionQueryFilters, SessionQueryRange } from './session-query';
import type { OriginProvenanceKind } from './types';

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
  /** `priceMeasurement` and `unmeasuredSessions` are present only on an answer that counts token coverage. */
  busiest: {
    cost: number;
    date: string;
    priceMeasurement?: ApiPriceMeasurement;
    sessions: number;
    unmeasuredSessions?: number;
  } | null;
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
  /**
   * With token coverage, a used cell carries both optional fields and `cost` is the known part of its
   * price. Without it, `cost` leaves out every session that is not wholly priced.
   */
  cells: {
    cost: number;
    priceMeasurement?: ApiPriceMeasurement;
    sessions: number;
    unmeasuredSessions?: number;
  }[][];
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
export const SelectionGroupSchema = Schema.Struct({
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

export const MAX_EXECUTIVE_GROUPS = 5;
export const OTHER_EXECUTIVE_GROUP_KEY = '__ai_usage_other__';
export const MAX_TIMELINE_SERIES = 12;
export const OTHER_TIMELINE_SERIES_KEY = '__ai_usage_other__';
/**
 * How many of the aggregated tail's members the `Other` series names. The keys
 * already travel in `memberKeys`; these add a display label and totals so a
 * reader can see what the series contains. They are bounded because a
 * pathological store can push hundreds of categories into that tail.
 */
export const OTHER_MEMBER_SUMMARY_LIMIT = 10;
export const focusedTimelineGranularities = [
  'day',
  'month',
  'week',
] as const satisfies readonly FocusedTimelineGranularity[];
export const timelineGranularities = new Set<FocusedTimelineGranularity>(focusedTimelineGranularities);
export const MAX_SUPPORT_ITEMS = 100;
