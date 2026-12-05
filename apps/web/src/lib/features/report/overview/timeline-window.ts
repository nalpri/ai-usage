import type {
  FocusedDateDomain,
  FocusedTimelineBucket,
  FocusedTimelineData,
  FocusedTimelineRangeTotals,
} from '@ai-usage/report-core/focused-report-query';
import { type ApiPriceMeasurement, combineApiPriceMeasurements } from '@ai-usage/report-core/provenance';
import {
  clampNumber,
  dateFromIndex,
  parseLocalDate,
  shiftCalendarDays,
  toDateInputValue,
} from '../../../foundation/date-range';
import type { ResolvedTimelineMetric } from '../../../foundation/overview-model';
import type { TimeRangeIndexRange, TimeRangeSelectionIndexes } from '../../../foundation/time-range-control-state';

/**
 * The Activity chart renders the selected report window, not the whole domain
 * the brush can address. These are the pure projections that decide which
 * buckets are visible and how they are scaled, restored from the retired Solid
 * control so the chart keeps following the report range.
 */

const MONTH_TICK_MINIMUM_BUCKETS = 8;
const MAX_VISUAL_TICKS = 14;
const SPACED_BUCKET_MIN_WIDTH_PX = 2;
const SPACED_BUCKET_GAP_PX = 2;
const SINGLE_BUCKET_MAX_WIDTH_PX = 64;
const TIMELINE_PLOT_INSET_PX = 8;
const PLOT_OFFSET_EPSILON = 0.0001;

const monthTickFormatter = new Intl.DateTimeFormat('en', { month: 'short' });

export interface TimelineBucketLayout {
  bucketGap: string;
  bucketMaxWidth: string;
  bucketMinWidth: string;
  stackJustify: 'center' | 'flex-start';
}

export interface TimelineMonthTick {
  label: string;
  pct: number;
}

export interface VisibleTimelineSegment {
  key: string;
  rank: number;
  value: number;
}

export interface VisibleTimelineBar {
  bucket: FocusedTimelineBucket;
  index: number;
  segments: VisibleTimelineSegment[];
  total: number;
}

const bucketDate = (bucket: FocusedTimelineBucket): Date => new Date(bucket.date);

const bucketIndexAtOrBefore = (buckets: readonly FocusedTimelineBucket[], date: Date): number => {
  const time = date.getTime();
  let matchedIndex = 0;
  for (const [index, bucket] of buckets.entries()) {
    if (bucketDate(bucket).getTime() > time) {
      break;
    }
    matchedIndex = index;
  }
  return matchedIndex;
};

/** Maps the brush selection onto the bucket indexes it covers. */
export const timelineRangeForSelection = (
  buckets: readonly FocusedTimelineBucket[],
  domainFirst: Date,
  selectionIndexes: TimeRangeSelectionIndexes,
): TimeRangeIndexRange => ({
  from: bucketIndexAtOrBefore(buckets, dateFromIndex(domainFirst, selectionIndexes[0])),
  to: bucketIndexAtOrBefore(buckets, dateFromIndex(domainFirst, selectionIndexes[1])),
});

/** The classified value of one bucket, excluding its unclassified gap. */
const timelineMetricValue = (
  value: { readonly sessions: number; readonly tokens: number; readonly total: number },
  metric: ResolvedTimelineMetric,
): number => {
  if (metric === 'sessions') {
    return value.sessions;
  }
  return metric === 'tokens' ? value.tokens : value.total;
};

const timelineEntryMetricValue = (
  value: { readonly cost: number; readonly sessions: number; readonly tokens: number },
  metric: ResolvedTimelineMetric,
): number => {
  if (metric === 'sessions') {
    return value.sessions;
  }
  return metric === 'tokens' ? value.tokens : value.cost;
};

export const classifiedBucketValue = (bucket: FocusedTimelineBucket, metric: ResolvedTimelineMetric): number => {
  const gap = bucket.unclassified;
  const bucketValue = timelineMetricValue(bucket, metric);
  if (!gap) {
    return bucketValue;
  }
  return bucketValue - timelineMetricValue(gap, metric);
};

/** Price coverage for the classified stack, excluding its unclassified gap. */
export const classifiedBucketPriceMeasurement = (bucket: FocusedTimelineBucket): ApiPriceMeasurement =>
  combineApiPriceMeasurements(Object.values(bucket.byKey).map((entry) => entry.priceMeasurement));

/**
 * Projects the visible buckets in series order, keeping only entries that
 * actually carry value so an unpriced series does not draw a zero-height sliver.
 */
export const visibleTimelineBars = (
  timeline: FocusedTimelineData,
  range: TimeRangeIndexRange,
  metric: ResolvedTimelineMetric,
): VisibleTimelineBar[] => {
  const rankByKey = new Map(timeline.series.map((series, rank) => [series.key, rank]));
  return timeline.buckets.slice(range.from, range.to + 1).map((bucket, offset) => {
    const segments: VisibleTimelineSegment[] = [];
    for (const [key, entry] of Object.entries(bucket.byKey)) {
      const rank = rankByKey.get(key);
      if (rank === undefined) {
        continue;
      }
      const value = timelineEntryMetricValue(entry, metric);
      if (value > 0) {
        segments.push({ key, rank, value });
      }
    }
    segments.sort((left, right) => left.rank - right.rank);
    return { bucket, index: range.from + offset, segments, total: classifiedBucketValue(bucket, metric) };
  });
};

/**
 * Bars are scaled against the tallest bucket inside the window, so narrowing the
 * range rescales the chart instead of flattening it against a domain-wide peak.
 */
export const visibleTimelineMaximum = (
  timeline: FocusedTimelineData,
  range: TimeRangeIndexRange,
  metric: ResolvedTimelineMetric,
): number =>
  timeline.buckets
    .slice(range.from, range.to + 1)
    .reduce((maximum, bucket) => Math.max(maximum, classifiedBucketValue(bucket, metric)), 0);

/** Keeps dense day buckets inside the plot instead of overflowing horizontally. */
export const timelineBucketLayout = (bucketCount: number): TimelineBucketLayout => {
  const count = Math.max(1, Math.round(bucketCount));
  return {
    bucketGap:
      count > 1
        ? `clamp(0px, calc((100% - ${count * SPACED_BUCKET_MIN_WIDTH_PX}px) / ${count - 1}), ${SPACED_BUCKET_GAP_PX}px)`
        : '0px',
    bucketMaxWidth: count === 1 ? `${SINGLE_BUCKET_MAX_WIDTH_PX}px` : 'none',
    bucketMinWidth: `min(${SPACED_BUCKET_MIN_WIDTH_PX}px, calc(100% / ${count}))`,
    stackJustify: count === 1 ? 'center' : 'flex-start',
  };
};

/** Month boundaries inside the window; short windows carry no interior tick. */
export const visibleTimelineMonthTicks = (
  timeline: FocusedTimelineData,
  range: TimeRangeIndexRange,
): TimelineMonthTick[] => {
  const visible = timeline.buckets.slice(range.from, range.to + 1);
  if (visible.length < MONTH_TICK_MINIMUM_BUCKETS) {
    return [];
  }
  const monthKeyOf = (date: Date): string => `${date.getFullYear()}-${date.getMonth()}`;
  const firstDate = visible[0] ? bucketDate(visible[0]) : new Date(0);
  let previousMonthKey = monthKeyOf(firstDate);
  const ticks: TimelineMonthTick[] = [];
  for (const [index, bucket] of visible.entries()) {
    if (index === 0) {
      continue;
    }
    const date = bucketDate(bucket);
    const monthKey = monthKeyOf(date);
    if (monthKey === previousMonthKey) {
      continue;
    }
    previousMonthKey = monthKey;
    const label =
      date.getMonth() === 0
        ? `${monthTickFormatter.format(date)} ’${String(date.getFullYear()).slice(-2)}`
        : monthTickFormatter.format(date);
    ticks.push({ label, pct: (index / visible.length) * 100 });
  }
  if (ticks.length <= MAX_VISUAL_TICKS) {
    return ticks;
  }
  const step = Math.ceil(ticks.length / MAX_VISUAL_TICKS);
  return ticks.filter((_, index) => index % step === 0);
};

export interface VisibleTimelineSummary {
  gap: number;
  priceMeasurement: ApiPriceMeasurement;
  total: number;
  totalsByKey: ReadonlyMap<string, number>;
}

/** Window totals; `lowerBound` marks a figure that leaves out part of the selected days. */
export interface SelectedWindowSummary extends VisibleTimelineSummary {
  lowerBound: boolean;
}

/** The window value the hero previews while the brush moves. */
export interface TimelineWindowPreview {
  apiValue: number;
  lowerBound: boolean;
}

/** Whether the brush is at rest on a committed range or still moving. */
export type TimelineWindowMode = 'committed' | 'dragging';

/** First and last local `YYYY-MM-DD` days of a span. */
export interface TimelineDaySpan {
  firstDay: string;
  lastDay: string;
}

/**
 * The brush selection: the buckets it touches, the local days it spans, and the
 * days that carry any activity at all (null when the report states none).
 */
export interface TimelineSelection extends TimelineDaySpan {
  activity: TimelineDaySpan | null;
  buckets: TimeRangeIndexRange;
}

const localDayOf = (value: string): string | null => {
  const localDate = parseLocalDate(value);
  if (localDate) {
    return toDateInputValue(localDate);
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? toDateInputValue(date) : null;
};

const activityDays = (domain: FocusedDateDomain | null): TimelineDaySpan | null => {
  const firstDay = domain ? localDayOf(domain.first) : null;
  const lastDay = domain ? localDayOf(domain.last) : null;
  return firstDay && lastDay ? { firstDay, lastDay } : null;
};

/** Maps the brush selection onto its buckets and the local days it covers. */
export const timelineSelectionFor = (
  buckets: readonly FocusedTimelineBucket[],
  domainFirst: Date,
  selectionIndexes: TimeRangeSelectionIndexes,
  dateDomain: FocusedDateDomain | null,
): TimelineSelection => ({
  activity: activityDays(dateDomain),
  buckets: timelineRangeForSelection(buckets, domainFirst, selectionIndexes),
  firstDay: toDateInputValue(dateFromIndex(domainFirst, selectionIndexes[0])),
  lastDay: toDateInputValue(dateFromIndex(domainFirst, selectionIndexes[1])),
});

/** The part of a span that carries activity; null when none of it does. */
const activeDaysOf = (span: TimelineDaySpan, activity: TimelineDaySpan | null): TimelineDaySpan | null => {
  if (activity === null) {
    return span;
  }
  const firstDay = span.firstDay > activity.firstDay ? span.firstDay : activity.firstDay;
  const lastDay = span.lastDay < activity.lastDay ? span.lastDay : activity.lastDay;
  return firstDay > lastDay ? null : { firstDay, lastDay };
};

/** Two spans count the same activity when they agree on every day that has any. */
const sameActiveDays = (left: TimelineDaySpan, right: TimelineDaySpan, activity: TimelineDaySpan | null): boolean => {
  const leftActive = activeDaysOf(left, activity);
  const rightActive = activeDaysOf(right, activity);
  if (leftActive === null || rightActive === null) {
    return leftActive === rightActive;
  }
  return leftActive.firstDay === rightActive.firstDay && leftActive.lastDay === rightActive.lastDay;
};

const bucketDays = (
  bucket: FocusedTimelineBucket,
  granularity: FocusedTimelineData['granularity'],
): TimelineDaySpan => {
  const first = bucketDate(bucket);
  let last = first;
  if (granularity === 'week') {
    last = shiftCalendarDays(first, 6);
  } else if (granularity === 'month') {
    last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  }
  return { firstDay: toDateInputValue(first), lastDay: toDateInputValue(last) };
};

const summaryFromRangeTotals = (
  totals: FocusedTimelineRangeTotals,
  metric: ResolvedTimelineMetric,
): SelectedWindowSummary => ({
  gap: totals.unclassified ? timelineMetricValue(totals.unclassified, metric) : 0,
  lowerBound: false,
  priceMeasurement: totals.priceMeasurement,
  total: timelineMetricValue(totals, metric),
  totalsByKey: new Map(
    Object.entries(totals.byKey).map(([key, entry]) => [key, timelineEntryMetricValue(entry, metric)]),
  ),
});

/**
 * Totals for the selected days only; legend shares, the range total and the hero
 * preview all read them. A committed selection uses the server's totals of the
 * exact days when they describe it; day buckets are exact by themselves. Otherwise
 * (a drag at Week or Month, or a selection the server has not totalled yet) only
 * buckets wholly inside the selection count, and leaving one out makes the figure
 * a lower bound: prorating a partial bucket would invent a value.
 */
export const selectedWindowSummary = (
  timeline: FocusedTimelineData,
  selection: TimelineSelection,
  metric: ResolvedTimelineMetric,
  mode: TimelineWindowMode,
): SelectedWindowSummary => {
  const { rangeTotals } = timeline;
  if (mode === 'committed' && rangeTotals && sameActiveDays(rangeTotals, selection, selection.activity)) {
    return summaryFromRangeTotals(rangeTotals, metric);
  }
  if (timeline.granularity === 'day') {
    return {
      ...visibleTimelineSummary(timeline.buckets.slice(selection.buckets.from, selection.buckets.to + 1), metric),
      lowerBound: false,
    };
  }
  const touched = timeline.buckets.slice(selection.buckets.from, selection.buckets.to + 1);
  const inside = touched.filter((bucket) => {
    const active = activeDaysOf(bucketDays(bucket, timeline.granularity), selection.activity);
    return active === null || (active.firstDay >= selection.firstDay && active.lastDay <= selection.lastDay);
  });
  return { ...visibleTimelineSummary(inside, metric), lowerBound: inside.length < touched.length };
};

/** The last exact window summary, kept so the legend does not churn while a figure is a lower bound. */
export interface RetainedWindowSummary {
  metric: ResolvedTimelineMetric;
  summary: SelectedWindowSummary;
  timeline: FocusedTimelineData;
}

/**
 * What the legend lists series from and divides shares by. A lower-bound total
 * would drop series and inflate shares, so while the figure is one the legend keeps
 * the last exact summary of the same timeline and metric; it updates on commit.
 */
export const legendWindowSummary = (
  current: RetainedWindowSummary,
  retained: RetainedWindowSummary | null,
): SelectedWindowSummary =>
  current.summary.lowerBound &&
  retained !== null &&
  retained.timeline === current.timeline &&
  retained.metric === current.metric
    ? retained.summary
    : current.summary;

/**
 * A window figure that leaves out part of the selection reads as a lower bound
 * (ADR 0016): `≥ X`, or `—` when nothing is known. A label that already reads as
 * one is kept.
 */
export const lowerBoundWindowLabel = (label: string, amount: number, lowerBound: boolean): string => {
  if (!lowerBound || label.startsWith('≥') || label === '—') {
    return label;
  }
  return amount > 0 ? `≥ ${label}` : '—';
};

/**
 * Whole-bucket totals. Legend shares and the range total both read these, so a
 * series carrying nothing inside the window reports zero instead of borrowing
 * its domain-wide figure.
 */
const visibleTimelineSummary = (
  visibleBuckets: readonly FocusedTimelineBucket[],
  metric: ResolvedTimelineMetric,
): VisibleTimelineSummary => {
  const totalsByKey = new Map<string, number>();
  let total = 0;
  let gap = 0;
  for (const bucket of visibleBuckets) {
    total += timelineMetricValue(bucket, metric);
    if (bucket.unclassified) {
      gap += timelineMetricValue(bucket.unclassified, metric);
    }
    for (const [key, entry] of Object.entries(bucket.byKey)) {
      const value = timelineEntryMetricValue(entry, metric);
      totalsByKey.set(key, (totalsByKey.get(key) ?? 0) + value);
    }
  }
  return {
    gap,
    priceMeasurement: combineApiPriceMeasurements(visibleBuckets.map((bucket) => bucket.priceMeasurement)),
    total,
    totalsByKey,
  };
};

/** The dates the window actually starts and ends on. */
export const visibleTimelineBounds = (
  timeline: FocusedTimelineData,
  range: TimeRangeIndexRange,
): { first: string; last: string } => ({
  first: timeline.buckets[range.from]?.date ?? timeline.first,
  last: timeline.buckets[range.to]?.date ?? timeline.last,
});

export const timelineMonthTickId = (tick: TimelineMonthTick): string => `${tick.pct}:${tick.label}`;

/** Horizontal centre of one visible bucket, as a percentage of the window. */
export const timelineBucketCenterPercent = (offsetInWindow: number, visibleCount: number): number =>
  visibleCount > 0 ? ((offsetInWindow + 0.5) / visibleCount) * 100 : 50;

const cssNumber = (value: number): string => Number(value.toFixed(4)).toString();

/**
 * Bars and hover hit-testing live inside the plot's 8px inset while the
 * crosshair is positioned against the outer container, so a day-wide bucket
 * would otherwise appear to highlight its neighbour. Correct by the equivalent
 * pixel offset, which is largest at the edges and zero at the centre.
 */
export const timelinePlotLeft = (pct: number): string => {
  const clampedPct = clampNumber(pct, 0, 100);
  const plotRatio = clampedPct / 100;
  const offsetPx = TIMELINE_PLOT_INSET_PX - 2 * TIMELINE_PLOT_INSET_PX * plotRatio;
  if (Math.abs(offsetPx) < PLOT_OFFSET_EPSILON) {
    return `${cssNumber(clampedPct)}%`;
  }
  const sign = offsetPx < 0 ? '-' : '+';
  return `calc(${cssNumber(clampedPct)}% ${sign} ${cssNumber(Math.abs(offsetPx))}px)`;
};
