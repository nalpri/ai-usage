import { compareAnalyticsKeys, processedTokensForAnalytics } from './analytics';
import {
  type FocusedDateDomain,
  type FocusedOverviewRequest,
  type FocusedTimelineAggregate,
  type FocusedTimelineBucket,
  type FocusedTimelineBucketEntry,
  type FocusedTimelineData,
  type FocusedTimelineDimension,
  type FocusedTimelineGap,
  type FocusedTimelineGranularity,
  type FocusedTimelineRangeTotals,
  type FocusedTimelineSeries,
  MAX_TIMELINE_SERIES,
  OTHER_MEMBER_SUMMARY_LIMIT,
  OTHER_TIMELINE_SERIES_KEY,
} from './focused-report-model';
import { apiPriceMeasurement, combineApiPriceMeasurements } from './provenance';
import {
  buildSessionCampaignTimelineIdentities,
  type SessionPresentationRow,
  type SessionQueryRange,
  sessionOriginLabel,
} from './session-query';
import {
  usageModelSegmentApiPriceMeasurement,
  usageRowApiPriceMeasurement,
  usageRowModelApiPriceMeasurements,
  usageRowModelContributions,
} from './usage-row';

export const startOfDay = (date: Date): Date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
export const shiftDays = (date: Date, days: number): Date =>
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
export const dateKey = (date: Date): string =>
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
    default: {
      const _exhaustive: never = dimension;
      return undefined;
    }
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

const populateTimelineBuckets = (
  aggregates: readonly FocusedTimelineAggregate[],
  bucketByKey: ReadonlyMap<string, FocusedTimelineBucket>,
  granularity: FocusedTimelineGranularity,
) => {
  const totals = new Map<string, FocusedTimelineBucketEntry>();
  const labels = new Map<string, TimelineSeriesLabel>();
  let unclassified: FocusedTimelineGap | null = null;
  for (const aggregate of aggregates) {
    const bucket = bucketByKey.get(dateKey(bucketStartFor(new Date(aggregate.time), granularity)));
    if (!bucket) {
      continue;
    }
    if (aggregate.kind === 'unclassified') {
      bucket.unclassified = addTimelineGap(bucket.unclassified, aggregate);
      unclassified = addTimelineGap(unclassified, aggregate);
    } else {
      const { key } = aggregate;
      recordTimelineLabel(labels, aggregate);
      const entry = bucket.byKey[key] ?? emptyTimelineEntry();
      addTimelineEntry(entry, aggregate);
      bucket.byKey[key] = entry;
      const total = totals.get(key) ?? emptyTimelineEntry();
      addTimelineEntry(total, aggregate);
      totals.set(key, total);
    }
    bucket.total += aggregate.cost;
    bucket.priceMeasurement = combineApiPriceMeasurements([bucket.priceMeasurement, aggregate.priceMeasurement]);
    bucket.sessions += aggregate.sessions;
    bucket.tokens += aggregate.tokens;
  }
  return { labels, totals, unclassified };
};

export const buildFocusedTimelineFromAggregates = (
  aggregates: readonly FocusedTimelineAggregate[],
  options: FocusedOverviewRequest['timeline'],
  range: SessionQueryRange = { from: null, to: null },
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
  const { labels, totals, unclassified } = populateTimelineBuckets(aggregates, bucketByKey, options.granularity);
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
