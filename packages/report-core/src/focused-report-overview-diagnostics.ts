import { exceedsMeasuredSessions } from './focused-report-coverage';
import {
  type FocusedOverviewRequest,
  MAX_EXECUTIVE_GROUPS,
  MAX_TIMELINE_SERIES,
  OTHER_MEMBER_SUMMARY_LIMIT,
} from './focused-report-model';
import {
  assertApiPriceMeasurement,
  assertFocusedDateDomain,
  assertReportFilters,
  assertResultEnvelope,
  assertStringArray,
  assertUnmeasuredWithinSessions,
  requireFiniteNumber,
  requireIsoTimestamp,
  requireNonNegativeSafeInteger,
  requirePositiveSafeInteger,
  requireString,
} from './focused-report-result-diagnostics';
import {
  assertAllowedKeys,
  assertExactKeys,
  exceedsSessionCount,
  hasAdvancedAnalysis,
  LOCAL_DAY_KEY,
  matchesAdvancedSummary,
  matchesTimeline,
  requireRecord,
} from './focused-report-validation';
import { type BoundaryIssue, boundaryFailureMessage } from './schema-boundary';
import { parseSessionPresentationRow } from './session-query';
import { isReportTimeZone } from './time-zone';
import { isOriginProvenanceKind, type OriginProvenanceKind } from './types';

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
  if (exceedsSessionCount(Number(value.unmeasuredSessions), Number(value.sessionCount))) {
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
  if (!matchesTimeline(timeline, expected)) {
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

const assertBucketPrice = (bucket: Record<string, unknown>, label: string): void => {
  const cost = requireFiniteNumber(bucket.cost, `${label}.cost`);
  if (Object.hasOwn(bucket, 'priceMeasurement')) {
    assertApiPriceMeasurement(bucket.priceMeasurement, `${label}.priceMeasurement`, cost);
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
      assertAllowedKeys(
        cell,
        ['cost', 'sessions'],
        ['priceMeasurement', 'unmeasuredSessions'],
        'overview punchcard cell',
      );
      assertBucketPrice(cell, 'overview punchcard cell');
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
    assertAllowedKeys(
      busiest,
      ['cost', 'date', 'sessions'],
      ['priceMeasurement', 'unmeasuredSessions'],
      'overview records.busiest',
    );
    assertBucketPrice(busiest, 'overview records.busiest');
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
  const advancedSummary =
    view.advancedSummary === null ? null : requireRecord(view.advancedSummary, 'overview advanced summary');
  if (!matchesAdvancedSummary(advancedSummary, view.punchcard, view.sessionShape)) {
    if (advancedSummary === null) {
      throw new Error('overview advanced summary is missing for included analyses');
    }
    throw new Error('overview advanced summary flags do not match the included analyses');
  }
  if (!includeAdvanced && hasAdvancedAnalysis(view)) {
    throw new Error('overview contains advanced analysis that was not requested');
  }
};

export const refuseFocusedOverviewResult = (
  value: unknown,
  request: FocusedOverviewRequest,
  requestFingerprint: string,
  issues: readonly BoundaryIssue[],
): never => {
  const record = assertResultEnvelope(
    value,
    ['dateDomain', 'metadata', 'requestFingerprint', 'revision', 'summary', 'timeline', 'view'],
    request.query.revision,
    requestFingerprint,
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
  assertFocusedTimeline(record.timeline, request.timeline);
  assertOverviewView(record.view, request.includeAdvanced);
  throw new Error(boundaryFailureMessage('focused report result', issues));
};
