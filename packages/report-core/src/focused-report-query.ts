// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127

import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isRecord, parseReportDatasets, withoutRetiredCursorFacet } from './datasets';
import { exceedsMeasuredSessions } from './focused-report-coverage';
import {
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedReportQueryKind,
  type FocusedReportQueryResult,
  type FocusedReportSupport,
  type FocusedRevisionRequest,
  type FocusedSupportResult,
  focusedTimelineDimensions,
  focusedTimelineGranularities,
  MAX_EXECUTIVE_GROUPS,
  MAX_SELECTION_GROUPS,
  MAX_SUPPORT_ITEMS,
  MAX_TIMELINE_SERIES,
  OTHER_MEMBER_SUMMARY_LIMIT,
  SelectionGroupSchema,
} from './focused-report-model';
import {
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedRevisionRequest,
} from './focused-report-requests';
import { assertAllowedKeys, assertExactKeys, requireRecord } from './focused-report-validation';
import { parseTokenFlow, type TokenFlow } from './observatory';
import { parseProjectGroupConfigs } from './project-group';
import { type ApiPriceMeasurement, parseApiPriceMeasurement } from './provenance';
import { parseProviderStatusDataset } from './provider-status';
import { parseUsageReportPayload } from './report-data';
import { type BoundaryIssue, boundaryFailureMessage, decodeOwned } from './schema-boundary';
import { isStrictIsoTimestamp, isUsageReportWarnings } from './serialized-usage-validation';
import {
  parseSessionPresentationRow,
  type SessionPresentationRow,
  SessionPresentationRowSchema,
} from './session-query';
import { isReportTimeZone } from './time-zone';
import { isOriginProvenanceKind, type OriginProvenanceKind } from './types';

export { buildFocusedReportSummary } from './focused-report-aggregates';
export { projectFocusedBreakdown } from './focused-report-breakdown';
export {
  type UnmeasuredSessionFacts,
  unmeasuredSessionCount,
  unmeasuredSessionCounter,
} from './focused-report-coverage';
export {
  type FocusedBootstrapSupport,
  type FocusedBreakdownGroup,
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  type FocusedCalendarHeatmap,
  type FocusedDateDomain,
  type FocusedDayAggregate,
  type FocusedExecutiveGroup,
  type FocusedExecutiveOverview,
  type FocusedFilterOption,
  type FocusedHeatDay,
  type FocusedMachineFreshness,
  type FocusedMachineFreshnessEntry,
  type FocusedOverviewRecords,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedOverviewSessionItem,
  type FocusedOverviewView,
  type FocusedProjectGroup,
  type FocusedPunchcard,
  type FocusedPunchcardAggregate,
  type FocusedReportQueryKind,
  type FocusedReportQueryResult,
  type FocusedReportQueryScope,
  type FocusedReportSummary,
  type FocusedReportSupport,
  type FocusedRevisionRequest,
  type FocusedSessionShape,
  type FocusedSupportProjectionOptions,
  type FocusedSupportResult,
  type FocusedSupportSourceOmissions,
  type FocusedTimelineAggregate,
  type FocusedTimelineBucket,
  type FocusedTimelineBucketEntry,
  type FocusedTimelineData,
  type FocusedTimelineDimension,
  type FocusedTimelineGap,
  type FocusedTimelineGapCause,
  type FocusedTimelineGranularity,
  type FocusedTimelineMemberSummary,
  type FocusedTimelineRangeTotals,
  type FocusedTimelineSeries,
  focusedTimelineDimensionDefinitions,
  focusedTimelineDimensionLabel,
  focusedTimelineDimensions,
  isFocusedTimelineDimension,
  MAX_SELECTION_GROUPS,
  type SelectionGroup,
} from './focused-report-model';
export {
  buildFocusedExecutiveGroups,
  buildFocusedHeatmapFromAggregates,
  buildFocusedPunchcardFromAggregates,
  buildFocusedRecordsFromAggregates,
  projectFocusedOverview,
  projectFocusedOverviewFromPresentationRows,
} from './focused-report-overview';
export {
  FocusedBreakdownRequestSchema,
  FocusedOverviewRequestSchema,
  FocusedRevisionRequestSchema,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  matchesFocusedReportQuery,
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedReportQueryScope,
  parseFocusedRevisionRequest,
} from './focused-report-requests';
export { projectSelectionGroups, selectionBreakdown } from './focused-report-selection';
export { projectFocusedSupport } from './focused-report-support';
export {
  buildFocusedDateDomain,
  buildFocusedTimeline,
  buildFocusedTimelineFromAggregates,
  type FocusedTimelineIdentity,
  focusedTimelineIdentityForRow,
} from './focused-report-timeline';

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
    if (exceedsMeasuredSessions(covered, Number(summary.sessionCount), Number(summary.unmeasuredSessions))) {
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
  if (!Array.isArray(freshness.machines) || freshness.machines.length > MAX_SUPPORT_ITEMS) {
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
    options.harness.length > MAX_SUPPORT_ITEMS ||
    !Array.isArray(options.machine) ||
    options.machine.length > MAX_SUPPORT_ITEMS ||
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
  if (!Array.isArray(record.providerRows) || record.providerRows.length > MAX_SUPPORT_ITEMS) {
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
