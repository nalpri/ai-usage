import { describe, expect, test } from 'bun:test';
import type {
  FocusedTimelineBucket,
  FocusedTimelineData,
  FocusedTimelineRangeTotals,
} from '@ai-usage/report-core/focused-report-query';
import {
  classifiedBucketPriceMeasurement,
  classifiedBucketValue,
  legendWindowSummary,
  lowerBoundWindowLabel,
  selectedWindowSummary,
  type TimelineSelection,
  timelineBucketCenterPercent,
  timelineBucketLayout,
  timelinePlotLeft,
  timelineRangeForSelection,
  timelineSelectionFor,
  visibleTimelineBars,
  visibleTimelineBounds,
  visibleTimelineMaximum,
  visibleTimelineMonthTicks,
} from './timeline-window';

const measurement = (knownCost: number) => ({
  knownCost,
  state: knownCost === 0 ? ('zero' as const) : ('measured' as const),
  unpricedFreshTokens: 0,
});

const partialMeasurement = (knownCost: number, unpricedFreshTokens: number) => ({
  knownCost,
  state: 'partially measured' as const,
  unpricedFreshTokens,
});

const bucket = (date: string, overrides: Partial<FocusedTimelineBucket> = {}): FocusedTimelineBucket => ({
  byKey: {},
  date,
  priceMeasurement: measurement(0),
  sessions: 0,
  tokens: 0,
  total: 0,
  unclassified: null,
  ...overrides,
});

const timeline = (
  buckets: FocusedTimelineBucket[],
  seriesKeys: string[] = [],
  overrides: Partial<FocusedTimelineData> = {},
): FocusedTimelineData => ({
  buckets,
  dimension: 'harness',
  first: buckets[0]?.date ?? '2026-01-01',
  grandSessions: 0,
  grandTokens: 0,
  grandTotal: 0,
  granularity: 'day',
  last: buckets.at(-1)?.date ?? '2026-01-01',
  maxBucketSessions: 0,
  maxBucketTokens: 0,
  maxBucketTotal: 0,
  priceMeasurement: measurement(0),
  rangeTotals: null,
  series: seriesKeys.map((key) => ({
    key,
    label: key,
    priceMeasurement: measurement(0),
    sessions: 0,
    tokens: 0,
    total: 0,
  })),
  unclassified: null,
  ...overrides,
});

/** A day-granularity selection: its days do not decide anything there. */
const daySelection = (from: number, to: number): TimelineSelection => ({
  activity: null,
  buckets: { from, to },
  firstDay: '2026-01-01',
  lastDay: '2026-01-02',
});

const dailyBuckets = (count: number, startDay: number): FocusedTimelineBucket[] =>
  Array.from({ length: count }, (_, offset) => {
    const date = new Date(Date.UTC(2026, 0, startDay + offset));
    return bucket(date.toISOString());
  });

describe('report window projection', () => {
  test('maps the report selection to the matching chart buckets', () => {
    const buckets = ['2026-05-01', '2026-06-01', '2026-07-01'].map((date) => bucket(new Date(date).toISOString()));

    expect(timelineRangeForSelection(buckets, new Date('2026-05-01'), [14, 44])).toEqual({ from: 0, to: 1 });
  });

  test('reports the days the window actually starts and ends on', () => {
    const middle = new Date('2026-06-01').toISOString();
    const buckets = ['2026-05-01', '2026-06-01', '2026-07-01'].map((date) => bucket(new Date(date).toISOString()));

    expect(visibleTimelineBounds(timeline(buckets), { from: 1, to: 1 })).toEqual({ first: middle, last: middle });
  });

  test('falls back to the domain bounds when the range points outside the buckets', () => {
    const data = timeline([bucket('2026-05-01T00:00:00.000Z')]);

    expect(visibleTimelineBounds(data, { from: 4, to: 9 })).toEqual({ first: data.first, last: data.last });
  });
});

describe('visible bar projection', () => {
  const hidden = bucket('2026-01-01T00:00:00.000Z', {
    byKey: { alpha: { cost: 99, priceMeasurement: measurement(99), sessions: 9, tokens: 990 } },
    priceMeasurement: measurement(99),
    sessions: 9,
    tokens: 990,
    total: 99,
  });
  const visible = bucket('2026-01-02T00:00:00.000Z', {
    byKey: {
      alpha: { cost: 3, priceMeasurement: measurement(3), sessions: 2, tokens: 300 },
      beta: { cost: 2, priceMeasurement: measurement(2), sessions: 1, tokens: 200 },
    },
    priceMeasurement: measurement(13),
    sessions: 4,
    tokens: 1300,
    total: 13,
    unclassified: {
      causes: [{ kind: 'origin-unsupported' as const, sessions: 1 }],
      priceMeasurement: measurement(8),
      sessions: 1,
      tokens: 800,
      total: 8,
    },
  });

  test('projects only visible, non-empty timeline entries in series order', () => {
    const bars = visibleTimelineBars(timeline([hidden, visible], ['alpha', 'beta']), { from: 1, to: 1 }, 'cost');

    expect(bars).toHaveLength(1);
    expect(bars[0]?.bucket).toBe(visible);
    expect(bars[0]?.index).toBe(1);
    expect(bars[0]?.total).toBe(5);
    expect(bars[0]?.segments).toEqual([
      { key: 'alpha', rank: 0, value: 3 },
      { key: 'beta', rank: 1, value: 2 },
    ]);
  });

  test('drops an entry whose value is zero in the selected metric', () => {
    const unpriced = bucket('2026-01-03T00:00:00.000Z', {
      byKey: { cursor: { cost: 0, priceMeasurement: measurement(0), sessions: 4, tokens: 40 } },
      sessions: 4,
      tokens: 40,
      total: 0,
    });
    const data = timeline([unpriced], ['cursor']);

    expect(visibleTimelineBars(data, { from: 0, to: 0 }, 'cost')[0]?.segments).toEqual([]);
    expect(visibleTimelineBars(data, { from: 0, to: 0 }, 'sessions')[0]?.segments).toEqual([
      { key: 'cursor', rank: 0, value: 4 },
    ]);
  });

  test('ignores an entry whose key left the series list', () => {
    const bars = visibleTimelineBars(timeline([visible], ['beta']), { from: 0, to: 0 }, 'cost');

    expect(bars[0]?.segments).toEqual([{ key: 'beta', rank: 0, value: 2 }]);
  });

  test('excludes the unclassified gap from the classified bucket value', () => {
    expect(classifiedBucketValue(visible, 'cost')).toBe(5);
    expect(classifiedBucketValue(visible, 'sessions')).toBe(3);
    expect(classifiedBucketValue(hidden, 'cost')).toBe(99);
    expect(classifiedBucketPriceMeasurement(visible)).toEqual(measurement(5));
  });

  test('scales against the tallest bucket inside the window, not the whole domain', () => {
    const data = timeline([hidden, visible], ['alpha', 'beta']);

    expect(visibleTimelineMaximum(data, { from: 0, to: 1 }, 'cost')).toBe(99);
    expect(visibleTimelineMaximum(data, { from: 1, to: 1 }, 'cost')).toBe(5);
  });

  test('projects processed-token bars, gaps, summaries, and window maxima', () => {
    const data = timeline([hidden, visible], ['alpha', 'beta']);

    expect(visibleTimelineBars(data, { from: 1, to: 1 }, 'tokens')).toEqual([
      {
        bucket: visible,
        index: 1,
        segments: [
          { key: 'alpha', rank: 0, value: 300 },
          { key: 'beta', rank: 1, value: 200 },
        ],
        total: 500,
      },
    ]);
    expect(classifiedBucketValue(visible, 'tokens')).toBe(500);
    expect(visibleTimelineMaximum(data, { from: 1, to: 1 }, 'tokens')).toBe(500);
    expect(selectedWindowSummary(data, daySelection(1, 1), 'tokens', 'committed')).toEqual({
      gap: 800,
      lowerBound: false,
      priceMeasurement: measurement(13),
      total: 1300,
      totalsByKey: new Map([
        ['alpha', 300],
        ['beta', 200],
      ]),
    });
  });

  test('returns a zero maximum for an empty window', () => {
    expect(visibleTimelineMaximum(timeline([]), { from: 0, to: 0 }, 'cost')).toBe(0);
  });
});

describe('window summary', () => {
  const early = bucket('2026-01-01T00:00:00.000Z', {
    byKey: { alpha: { cost: 90, priceMeasurement: measurement(90), sessions: 9, tokens: 900 } },
    priceMeasurement: measurement(90),
    sessions: 9,
    tokens: 900,
    total: 90,
  });
  const late = bucket('2026-01-02T00:00:00.000Z', {
    byKey: {
      alpha: { cost: 3, priceMeasurement: measurement(3), sessions: 2, tokens: 300 },
      beta: { cost: 2, priceMeasurement: measurement(2), sessions: 1, tokens: 200 },
    },
    priceMeasurement: measurement(13),
    sessions: 4,
    tokens: 1300,
    total: 13,
    unclassified: {
      causes: [{ kind: 'origin-unsupported' as const, sessions: 1 }],
      priceMeasurement: measurement(8),
      sessions: 1,
      tokens: 800,
      total: 8,
    },
  });

  test('totals only the buckets inside the window', () => {
    const data = timeline([early, late], ['alpha', 'beta']);

    expect(selectedWindowSummary(data, daySelection(1, 1), 'cost', 'dragging')).toEqual({
      gap: 8,
      lowerBound: false,
      priceMeasurement: measurement(13),
      total: 13,
      totalsByKey: new Map([
        ['alpha', 3],
        ['beta', 2],
      ]),
    });
  });

  test('reports zero for a series that carries nothing inside the window', () => {
    const data = timeline([early, late], ['alpha', 'beta']);

    expect(
      selectedWindowSummary(data, daySelection(0, 0), 'cost', 'committed').totalsByKey.get('beta'),
    ).toBeUndefined();
    expect(selectedWindowSummary(data, daySelection(0, 0), 'cost', 'committed').gap).toBe(0);
  });

  test('switches to session counts without changing the window', () => {
    const data = timeline([early, late], ['alpha', 'beta']);

    expect(selectedWindowSummary(data, daySelection(0, 1), 'sessions', 'committed')).toEqual({
      gap: 1,
      lowerBound: false,
      priceMeasurement: measurement(103),
      total: 13,
      totalsByKey: new Map([
        ['alpha', 11],
        ['beta', 1],
      ]),
    });
  });

  test('combines price coverage only from buckets inside the selected window', () => {
    const outside = bucket('2025-12-31T00:00:00.000Z', {
      priceMeasurement: partialMeasurement(0, 9000),
    });
    const priced = bucket('2026-01-01T00:00:00.000Z', {
      priceMeasurement: measurement(2),
      total: 2,
    });
    const partial = bucket('2026-01-02T00:00:00.000Z', {
      priceMeasurement: partialMeasurement(2, 500),
      total: 2,
    });

    expect(
      selectedWindowSummary(timeline([outside, priced, partial]), daySelection(1, 2), 'cost', 'committed')
        .priceMeasurement,
    ).toEqual(partialMeasurement(4, 500));
  });
});

describe('selected window at week and month granularity', () => {
  const localIso = (month: number, day: number): string => new Date(2026, month - 1, day).toISOString();
  const entry = (sessions: number) => ({
    cost: sessions * 10,
    priceMeasurement: measurement(sessions * 10),
    sessions,
    tokens: sessions * 100,
  });
  const weekBucket = (day: number, sessions: number): FocusedTimelineBucket =>
    bucket(localIso(1, day), {
      byKey: { alpha: entry(sessions) },
      priceMeasurement: measurement(sessions * 10),
      sessions,
      tokens: sessions * 100,
      total: sessions * 10,
    });
  // Weeks starting Monday 5, 12 and 19 January 2026; activity runs from Tuesday 6 to Friday 23.
  const weeks = [weekBucket(5, 7), weekBucket(12, 7), weekBucket(19, 5)];
  const activity = { firstDay: '2026-01-06', lastDay: '2026-01-23' };
  const rangeTotals = (firstDay: string, lastDay: string, sessions: number): FocusedTimelineRangeTotals => ({
    byKey: { alpha: entry(sessions) },
    firstDay,
    lastDay,
    priceMeasurement: measurement(sessions * 10),
    sessions,
    tokens: sessions * 100,
    total: sessions * 10,
    unclassified: null,
  });
  const weekTimeline = (totals: FocusedTimelineRangeTotals | null) =>
    timeline(weeks, ['alpha'], { granularity: 'week', rangeTotals: totals });
  const selection = (from: number, to: number, firstDay: string, lastDay: string): TimelineSelection => ({
    activity,
    buckets: { from, to },
    firstDay,
    lastDay,
  });

  test('uses the server totals of a committed selection that covers the same days', () => {
    const data = weekTimeline(rangeTotals('2026-01-08', '2026-01-14', 7));

    expect(selectedWindowSummary(data, selection(0, 1, '2026-01-08', '2026-01-14'), 'sessions', 'committed')).toEqual({
      gap: 0,
      lowerBound: false,
      priceMeasurement: measurement(70),
      total: 7,
      totalsByKey: new Map([['alpha', 7]]),
    });
    expect(selectedWindowSummary(data, selection(0, 1, '2026-01-08', '2026-01-14'), 'cost', 'committed').total).toBe(
      70,
    );
  });

  test('matches server totals that end at the last activity day of an open range', () => {
    const data = weekTimeline(rangeTotals('2026-01-08', '2026-01-23', 12));

    expect(
      selectedWindowSummary(data, selection(0, 2, '2026-01-08', '2026-01-31'), 'sessions', 'committed'),
    ).toMatchObject({ lowerBound: false, total: 12 });
  });

  test('keeps only buckets wholly inside a drag and marks the figure a lower bound', () => {
    const data = weekTimeline(rangeTotals('2026-01-08', '2026-01-25', 16));

    expect(selectedWindowSummary(data, selection(0, 2, '2026-01-08', '2026-01-25'), 'sessions', 'dragging')).toEqual({
      gap: 0,
      lowerBound: true,
      priceMeasurement: measurement(120),
      total: 12,
      totalsByKey: new Map([['alpha', 12]]),
    });
  });

  test('falls back to whole buckets when the server totalled other days', () => {
    const data = weekTimeline(rangeTotals('2026-01-01', '2026-01-14', 14));

    expect(
      selectedWindowSummary(data, selection(0, 1, '2026-01-08', '2026-01-14'), 'sessions', 'committed'),
    ).toMatchObject({ lowerBound: true, total: 0 });
  });

  test('counts an edge bucket whose days outside the selection carry no activity', () => {
    const data = weekTimeline(null);

    expect(
      selectedWindowSummary(data, selection(0, 2, '2026-01-06', '2026-01-23'), 'sessions', 'committed'),
    ).toMatchObject({ lowerBound: false, total: 19 });
  });

  test('returns zero lower-bound totals for a selection inside one week', () => {
    expect(
      selectedWindowSummary(weekTimeline(null), selection(1, 1, '2026-01-13', '2026-01-15'), 'tokens', 'dragging'),
    ).toEqual({
      gap: 0,
      lowerBound: true,
      priceMeasurement: measurement(0),
      total: 0,
      totalsByKey: new Map(),
    });
  });

  test('reads a month bucket as the whole calendar month', () => {
    const months = timeline(
      [
        bucket(localIso(1, 1), { sessions: 3, total: 30 }),
        bucket(localIso(2, 1), { sessions: 4, total: 40 }),
        bucket(localIso(3, 1), { sessions: 5, total: 50 }),
      ],
      [],
      { granularity: 'month' },
    );
    const february = (lastDay: string): TimelineSelection => ({
      activity: { firstDay: '2026-01-01', lastDay: '2026-03-31' },
      buckets: { from: 1, to: 1 },
      firstDay: '2026-02-01',
      lastDay,
    });

    expect(selectedWindowSummary(months, february('2026-02-28'), 'sessions', 'dragging')).toMatchObject({
      lowerBound: false,
      total: 4,
    });
    expect(selectedWindowSummary(months, february('2026-02-27'), 'sessions', 'dragging')).toMatchObject({
      lowerBound: true,
      total: 0,
    });
  });

  test('keeps the last exact legend summary of the same timeline and metric while the figure is a lower bound', () => {
    const data = weekTimeline(rangeTotals('2026-01-08', '2026-01-14', 7));
    const exact = selectedWindowSummary(data, selection(0, 1, '2026-01-08', '2026-01-14'), 'sessions', 'committed');
    const dragged = selectedWindowSummary(data, selection(0, 1, '2026-01-09', '2026-01-14'), 'sessions', 'dragging');
    const retained = { metric: 'sessions' as const, summary: exact, timeline: data };

    expect(dragged.lowerBound).toBe(true);
    expect(legendWindowSummary({ metric: 'sessions', summary: dragged, timeline: data }, retained)).toBe(exact);
    expect(legendWindowSummary({ metric: 'tokens', summary: dragged, timeline: data }, retained)).toBe(dragged);
    expect(legendWindowSummary({ metric: 'sessions', summary: dragged, timeline: weekTimeline(null) }, retained)).toBe(
      dragged,
    );
    expect(legendWindowSummary({ metric: 'sessions', summary: exact, timeline: data }, null)).toBe(exact);
  });

  test('labels a lower-bound window figure with ≥, or — when nothing is known', () => {
    expect(lowerBoundWindowLabel('12 sessions', 12, true)).toBe('≥ 12 sessions');
    expect(lowerBoundWindowLabel('0 sessions', 0, true)).toBe('—');
    expect(lowerBoundWindowLabel('≥ $4.00', 4, true)).toBe('≥ $4.00');
    expect(lowerBoundWindowLabel('12 sessions', 12, false)).toBe('12 sessions');
  });

  test('maps the brush onto its buckets, local days, and activity days', () => {
    expect(
      timelineSelectionFor(weeks, new Date(2026, 0, 6), [2, 8], {
        first: new Date(2026, 0, 6, 9).toISOString(),
        last: new Date(2026, 0, 23, 18).toISOString(),
      }),
    ).toEqual({
      activity: { firstDay: '2026-01-06', lastDay: '2026-01-23' },
      buckets: { from: 0, to: 1 },
      firstDay: '2026-01-08',
      lastDay: '2026-01-14',
    });
    expect(timelineSelectionFor(weeks, new Date(2026, 0, 6), [0, 0], null).activity).toBeNull();
  });
});

describe('plot positioning', () => {
  test('aligns the hovered day-bucket crosshair to the inset plot area', () => {
    expect(timelinePlotLeft(1.25)).toBe('calc(1.25% + 7.8px)');
    expect(timelinePlotLeft(50)).toBe('50%');
    expect(timelinePlotLeft(98.75)).toBe('calc(98.75% - 7.8px)');
  });

  test('clamps a position outside the plot', () => {
    expect(timelinePlotLeft(-20)).toBe('calc(0% + 8px)');
    expect(timelinePlotLeft(140)).toBe('calc(100% - 8px)');
  });

  test('centres the crosshair on the bucket it inspects', () => {
    expect(timelineBucketCenterPercent(0, 4)).toBe(12.5);
    expect(timelineBucketCenterPercent(3, 4)).toBe(87.5);
    expect(timelineBucketCenterPercent(0, 0)).toBe(50);
  });
});

describe('window layout and ticks', () => {
  test('keeps dense day buckets inside the plot instead of overflowing horizontally', () => {
    expect(timelineBucketLayout(379)).toEqual({
      bucketGap: 'clamp(0px, calc((100% - 758px) / 378), 2px)',
      bucketMaxWidth: 'none',
      bucketMinWidth: 'min(2px, calc(100% / 379))',
      stackJustify: 'flex-start',
    });
  });

  test('collapses the gap for a single bucket', () => {
    expect(timelineBucketLayout(1)).toEqual({
      bucketGap: '0px',
      bucketMaxWidth: '64px',
      bucketMinWidth: 'min(2px, calc(100% / 1))',
      stackJustify: 'center',
    });
    expect(timelineBucketLayout(0)).toEqual({
      bucketGap: '0px',
      bucketMaxWidth: '64px',
      bucketMinWidth: 'min(2px, calc(100% / 1))',
      stackJustify: 'center',
    });
  });

  test('carries no interior tick for a window shorter than a week', () => {
    const data = timeline(dailyBuckets(7, 28));

    expect(visibleTimelineMonthTicks(data, { from: 0, to: 6 })).toEqual([]);
  });

  test('marks each month boundary inside a longer window', () => {
    const data = timeline(dailyBuckets(40, 20));

    const ticks = visibleTimelineMonthTicks(data, { from: 0, to: 39 });

    expect(ticks.map((tick) => tick.label)).toEqual(['Feb']);
    expect(ticks[0]?.pct).toBeCloseTo((12 / 40) * 100, 5);
  });

  test('stamps a January boundary with its two-digit year', () => {
    const data = timeline(dailyBuckets(20, 356));

    expect(visibleTimelineMonthTicks(data, { from: 0, to: 19 }).map((tick) => tick.label)).toEqual(['Jan ’27']);
  });
});
