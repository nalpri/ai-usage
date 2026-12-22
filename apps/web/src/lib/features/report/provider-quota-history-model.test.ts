import { describe, expect, test } from 'bun:test';
import {
  PROVIDER_QUOTA_FULL_RESOLUTION_MS,
  type ProviderQuotaHistoryPoint,
  type ProviderQuotaHistoryResult,
} from '@ai-usage/report-core/provider-quota';
import { DAY_MS } from '../../foundation/date-range';
import { chartLayout, comparisonItem, comparisonWindow, peerItem, valueAt } from '../quotas/comparison';
import { peakUsage } from '../quotas/peaks';
import { buildPlot, readingAt } from '../quotas/plot';
import { projectedAt, projectUsage } from '../quotas/projection';
import { quotaEvents, quotaStreams } from './provider-quota-history-model';

const point = (
  input: Partial<ProviderQuotaHistoryPoint> & Pick<ProviderQuotaHistoryPoint, 'firstObservedAt' | 'usedPercent'>,
): ProviderQuotaHistoryPoint => ({
  accountScope: null,
  blocked: false,
  group: '5h',
  lastObservedAt: input.firstObservedAt,
  limitSeconds: 18_000,
  machineId: 'machine-1',
  machineLabel: 'Laptop',
  providerKey: 'codex',
  providerLabel: 'Codex',
  resetAt: '2026-07-15T15:00:00.000Z',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  windowId: 'codex:primary',
  windowLabel: '5h',
  ...input,
});

const historyResult = (points: ProviderQuotaHistoryPoint[], generatedAt: string): ProviderQuotaHistoryResult => ({
  coverage: [],
  generatedAt,
  latest: [],
  points,
  skipped: 0,
  truncated: false,
});

const time = (hours: string) => `2026-07-15T${hours}:00.000Z`;
const sample = (hour: string, usedPercent: number | null, reset = '15:00') =>
  point({ firstObservedAt: time(hour), usedPercent, resetAt: time(reset) });
const now = new Date(time('18:00'));
const streams = (points: ProviderQuotaHistoryPoint[]) =>
  quotaStreams(historyResult(points, now.toISOString()), 'codex', now);

describe('quota projections', () => {
  const start = Date.parse(time('10:00'));
  const at = Date.parse(time('11:00'));
  const end = Date.parse(time('15:00'));
  const forecast = (points: ProviderQuotaHistoryPoint[]) => {
    const series = streams(points)[0]!.series[0]!;
    return { ...series, currentPercent: series.last.usedPercent, nextResetAt: series.last.resetAt };
  };
  const before = { ...sample('10:00', 20), lastObservedAt: time('10:55') };
  const growing = forecast([before, sample('11:00', 40)]);

  test('reports uncapped demand and the first limit crossing and never projects beyond the deadline', () => {
    const result = projectUsage(growing, start, at, false);
    expect(result?.demand).toBeCloseTo(120);
    expect(result?.hit).toBe(Date.parse(time('14:00')));
    expect(projectedAt(result, at)).toBe(40);
    expect(projectedAt(result, end)).toBeCloseTo(120);
    expect(projectedAt(result, end + 1)).toBeNull();
    expect(projectedAt(result, at - 1)).toBeNull();
  });
  test('an exact limit at the deadline does not produce a spurious overrun', () => {
    const exact = forecast([
      { ...sample('10:00', 0, '13:24'), lastObservedAt: time('10:46') },
      sample('10:51', 25, '13:24'),
    ]);
    const when = Date.parse(time('10:51'));
    const p = projectUsage(exact, start, when, false);
    expect(p?.demand).toBe(100);
    expect(p?.hit).toBe(Date.parse(time('13:24')));
    expect(projectedAt(p, Date.parse(time('13:24')))).toBe(100);
  });
  test('draws the same projected value as the inspector on both sides of Now', () => {
    const points = [sample('11:00', 0, '13:00'), sample('11:30', 30, '13:00'), sample('12:00', 60, '13:00')];
    const item = comparisonItem(streams(points)[0]!, forecast(points), false);
    const plot = chartLayout([item], { from: time('00:00'), to: time('12:14') });
    const line = plot.lines[0]!;
    const p = line.projection!;
    const vertices = plot.vertices(p);
    expect(vertices[1]).toEqual({ x: plot.split, value: 74 });
    expect(valueAt(line, plot.now)).toBe(74);
    expect(valueAt(line, plot.start)).toBeNull();
    expect(valueAt(line, Date.parse(time('12:00')))).toBe(60);
    expect(valueAt(line, plot.inspect(plot.position(p.hit!)))).toBe(100);
    expect(plot.inspect(vertices[2]!.x)).toBe(p.end);
  });
  test('a blocked reading below 100% cannot forecast another limit crossing', () => {
    const stopped = forecast([before, { ...sample('11:00', 40), blocked: true }]);
    expect(projectUsage(stopped, start, at, false)).toBeNull();
    expect(projectUsage({ ...growing, blocked: true }, start, at, false)).toBeNull();
  });
  test('preserves low, flat and saturated usage without claiming hidden demand', () => {
    const mild = forecast([before, sample('11:00', 25)]);
    expect(projectUsage(mild, start, at, false)).toMatchObject({ demand: 45, hit: null });
    const flat = forecast([{ ...before, lastObservedAt: time('11:00') }]);
    expect(projectUsage(flat, start, at, false)).toMatchObject({ demand: 20, hit: null });
    expect(projectUsage(forecast([sample('11:00', 100)]), start, at, false)).toMatchObject({ demand: 100, hit: at });
    expect(projectUsage(forecast([sample('11:00', 42)]), start, at, false)).toBeNull();
  });
  test('rejects stale, estimated, partial, conflicting, post-reset and unavailable readings', () => {
    expect(projectUsage(growing, start, at, true)).toBeNull();
    expect(projectUsage(growing, start, at + 16 * 60_000, false)).toBeNull();
    expect(projectUsage(growing, start, at - 1, false)).toBeNull();
    for (const values of [
      { currentPercent: null },
      { currentPercent: 39 },
      { estimated: true },
      { nextResetAt: null },
      { nextResetAt: time('14:55') },
      { nextResetAt: time('11:00') },
    ]) {
      expect(projectUsage({ ...growing, ...values }, start, at, false)).toBeNull();
    }
    const replay = { ...growing.last, source: { ...growing.last.source, confidence: 'historical' as const } };
    expect(projectUsage({ ...growing, last: replay }, start, at, false)).toBeNull();
  });
  test('does not learn from a drop, plan switch, unknown measurement, moving deadline or missing hour', () => {
    for (const change of [
      { plan: 'Old' },
      { limitSeconds: 5000 },
      { usedPercent: 100 },
      { usedPercent: null },
      { resetAt: time('14:00') },
      { lastObservedAt: time('10:15') },
    ]) {
      const series = forecast([{ ...before, ...change }, sample('11:00', 40)]);
      expect(projectUsage(series, start, at, false)).toBeNull();
    }
    expect(projectUsage(growing, at - 10 * 60_000, at, false)).toBeNull();
    const resumed = forecast([before, { ...sample('11:00', 40), resumed: true }]);
    expect(projectUsage(resumed, start, at, false)).toBeNull();
  });
  test('uses elapsed calendar time for a covered weekly window and excludes sparse and interrupted spans', () => {
    const first = { ...sample('01:00', 5), lastObservedAt: time('08:00'), group: 'weekly', limitSeconds: 604_800 };
    const last = { ...first, firstObservedAt: time('11:00'), lastObservedAt: time('11:00'), usedPercent: 25 };
    const weekly = forecast([first, last]);
    expect(projectUsage(weekly, 0, at, false)?.demand).toBeCloseTo(33);
    expect(projectUsage(forecast([{ ...first, lastObservedAt: time('04:00') }, last]), 0, at, false)).toBeNull();
    expect(
      projectUsage(forecast([{ ...first, resetAt: '2026-07-15T15:00:01.000Z' }, last]), 0, at, false)?.demand,
    ).toBeCloseTo(33);
  });
  test('shares one time domain even for all time and maps each deadline back to its real instant', () => {
    const stream = streams(growing.points)[0]!;
    const line = comparisonItem(stream, growing, false);
    const earlier = { ...line, series: { ...growing, nextResetAt: time('13:00') } };
    const bounds = { from: new Date(0).toISOString(), to: time('11:00') };
    const window = comparisonWindow([line, earlier], bounds, new Date(at));
    const layout = chartLayout([line, earlier], window);
    expect(layout.inspect(layout.split)).toBe(at);
    expect(layout.inspect(layout.future(Date.parse(time('13:00'))))).toBe(Date.parse(time('13:00')));
    expect(layout.inspect(1)).toBe(end);
    expect(layout.inspect(layout.past(time('10:55')))).toBe(Date.parse(time('10:55')));
    expect(layout.max).toBeGreaterThanOrEqual(120);
    expect(layout.inspect(0)).toBeLessThanOrEqual(start);
  });
  test('refuses to use a different machine or allowance as a comparison peer', () => {
    const data = historyResult(growing.points, time('11:00'));
    data.latest = [
      {
        key: 'codex',
        label: 'Codex',
        machineId: 'machine-1',
        state: 'ok',
        source: 'live-api',
        generatedAt: data.generatedAt,
        windows: [
          {
            id: growing.windowId,
            label: '5h',
            group: '5h',
            limitSeconds: 18_000,
            blocked: false,
            scope: 'global',
            remainingPercent: 60,
            usedPercent: 40,
            resetsAt: time('15:00'),
          },
        ],
      },
    ];
    const peer = (machine: string, group: string) =>
      peerItem(data, 'codex', group, { machine: [machine], harness: [] }, new Date(at), time('10:00'));
    expect(peer('machine-1', '5h')?.series.currentPercent).toBe(40);
    expect(peer('machine-1', 'weekly')).toBeUndefined();
    expect(peer('another', '5h')).toBeUndefined();
    const window = data.latest[0]!.windows[0]!;
    window.scope = 'model';
    expect(peer('machine-1', '5h')).toBeUndefined();
    window.scope = 'provider';
    window.blocked = true;
    expect(peer('machine-1', '5h')?.series.blocked).toBe(true);
  });
});

describe('provider readings', () => {
  test('shows a saved reset balance even without usage windows, scoped to the matching account', () => {
    const result = historyResult([sample('10:00', 71)], now.toISOString());
    result.latest = [
      {
        key: 'codex:another',
        label: 'Codex',
        machineId: 'machine-1',
        source: 'live-api',
        state: 'partial',
        windows: [],
        resetCreditsAvailable: 2,
        generatedAt: time('17:55'),
      },
    ];
    const all = quotaStreams(result, 'codex', now);
    expect(all).toHaveLength(2);
    expect(all[0]?.series).toHaveLength(0);
    expect(all[0]?.head?.resetCreditsAvailable).toBe(2);
    expect(all[1]?.head).toBeUndefined();
  });
  test('opens the readings of a past period instead of a balance read after it', () => {
    const result = historyResult([sample('10:00', 71)], now.toISOString());
    result.latest = [
      {
        key: 'codex:another',
        label: 'Codex',
        machineId: 'machine-1',
        source: 'live-api',
        state: 'partial',
        windows: [],
        resetCreditsAvailable: 0,
        generatedAt: time('17:55'),
      },
    ];
    const past = quotaStreams(result, 'codex', now, { from: time('09:00'), to: time('12:00') });
    expect(past.map((stream) => stream.series.length)).toEqual([1]);
  });
  test('isolates account, provider, source and machine without inventing absent windows', () => {
    const p = sample('10:00', 25);
    const all = streams([
      p,
      { ...p, providerKey: 'claude' },
      { ...p, machineId: 'desktop' },
      { ...p, accountScope: 'other' },
      { ...p, source: { key: 'codex-rollout', confidence: 'historical', mode: 'backfill' } },
    ]);
    expect(all).toHaveLength(4);
    expect(all.every((s) => s.series.length === 1)).toBe(true);
    expect(all.at(-1)?.confidence).toBe('historical');
    expect(streams([])).toEqual([]);
  });
  test('deduplicates within the stream and keeps a coalesced run only when it reaches the visible period', () => {
    const window = { from: '2026-07-14T18:00:00.000Z', to: now.toISOString() };
    const anchor = point({
      firstObservedAt: '2026-07-14T10:00:00.000Z',
      lastObservedAt: '2026-07-14T18:10:00.000Z',
      usedPercent: 48,
    });
    const rows = streams([anchor, anchor])[0]?.series[0]?.points ?? [];
    expect(rows).toHaveLength(1);
    expect(buildPlot(rows, window).runs[0]?.from).toBe(0);
    expect(buildPlot([{ ...anchor, lastObservedAt: anchor.firstObservedAt }], window).runs).toHaveLength(0);
    expect(readingAt(rows, now.getTime())).toBeNull();
  });
  test('uses only a fresh matching latest reading for a countdown', () => {
    const p = sample('10:00', 25);
    const result = historyResult([p], now.toISOString());
    result.latest = [
      {
        key: 'codex',
        label: 'Codex',
        source: 'live-api',
        state: 'ok',
        machineId: p.machineId,
        generatedAt: time('17:58'),
        windows: [
          {
            id: p.windowId,
            label: '5h',
            blocked: false,
            group: p.group,
            limitSeconds: p.limitSeconds,
            scope: 'provider',
            usedPercent: null,
            remainingPercent: 36,
            resetsAt: time('19:00'),
          },
        ],
      },
    ];
    const view = (clock: Date) => quotaStreams(result, 'codex', clock)[0]?.series[0];
    expect(view(now)).toMatchObject({ currentPercent: 64, nextResetAt: time('19:00') });
    const past = quotaStreams(result, 'codex', now, { from: time('09:00'), to: time('17:55') });
    expect(past[0]?.series[0]).toMatchObject({ currentPercent: null, nextResetAt: null });
    expect(view(new Date(time('18:30')))).toMatchObject({ currentPercent: null, nextResetAt: null });
    expect(streams([p])[0]?.series[0]?.nextResetAt).toBeNull();
  });
  test('does not turn nulls into plotted zeroes or join readings across gaps', () => {
    const window = { from: '2026-07-14T18:00:00.000Z', to: now.toISOString() };
    const rows = [sample('10:00', 0), sample('10:10', null), sample('10:20', 20), sample('14:30', 60)];
    const plot = buildPlot(rows, window);
    expect(plot.runs.map((r) => r.level)).toEqual([100, 80, 40]);
    expect(plot.gaps).toHaveLength(3);
    expect(readingAt(plot.rows, Date.parse(time('10:35')))).toBeNull();
    expect(readingAt([sample('10:00', 5), sample('10:15', 7)], Date.parse(time('10:05')), true)).toBeNull();
    expect(buildPlot([rows[0]!, rows[2]!], window, true).runs).toHaveLength(2);
  });
});

describe('reset evidence', () => {
  test('never counts a drop through a credit-only observation, even with several returning windows', () => {
    const recent = { ...sample('10:05', 0), plan: 'plus', resumed: true as const };
    const prior = { ...sample('09:55', 90), plan: 'plus' };
    const [stream] = streams([
      prior,
      { ...prior, windowId: 'second' },
      recent,
      { ...recent, windowId: 'second' },
      { ...sample('10:10', 1), plan: 'plus' },
    ]);
    expect(stream?.series.map((s) => s.plans.length)).toEqual([2, 2]);
    expect(stream?.series.map((s) => s.stats.early)).toEqual([0, 0]);
  });
  test('a plan without the inspected window still splits two runs of the same plan', () => {
    const input = [
      { ...sample('09:55', 90), plan: 'plus' },
      { ...sample('10:00', 20), windowId: 'other', plan: 'pro' },
      { ...sample('10:05', 12), plan: 'plus' },
    ];
    const data = streams(input)[0]!.series.find((item) => item.windowId === 'codex:primary')!;
    expect(data.plans.map((plan) => plan.plan)).toEqual(['plus', 'plus']);
    expect(data.stats.changes).toHaveLength(0);
    expect(readingAt(data.points, Date.parse(time('09:59')))).toBeNull();
    const { periods } = peakUsage(input, { from: time('09:00'), to: time('11:00') });
    expect([...periods[0]!.plans]).toEqual(['plus', 'pro']);
  });
  test('keeps each subscription period separate even when returning to an earlier plan', () => {
    const readings = [
      { ...sample('09:55', 90), plan: 'plus' },
      { ...sample('10:05', 0), plan: 'pro' },
      { ...sample('14:55', 60), plan: 'pro' },
      { ...sample('15:05', 4, '20:00'), plan: 'pro' },
      { ...sample('15:10', 0, '20:00'), plan: 'plus' },
    ];
    const series = streams(readings)[0]!.series[0]!;
    expect(series.stats.changes).toHaveLength(1);
    expect(series.plans.map((p) => [p.plan, p.stats?.unused])).toEqual([
      ['plus', null],
      ['pro', 40],
      ['plus', null],
    ]);
    const chart = buildPlot(readings, { from: time('09:00'), to: time('18:00') });
    expect(chart.runs).toHaveLength(4);
    expect(readingAt(chart.rows, Date.parse(time('10:00')))).toBeNull();
    expect(
      streams([
        { ...sample('10:00', 100), plan: 'a' },
        { ...sample('10:10', 5), plan: 'a' },
        { ...sample('10:12', 85), plan: 'b' },
      ])[0]?.series[0]?.stats.changes[0]?.usedBeforeDeadline,
    ).toBe(5);
  });
  test('calendar peaks distinguish an observed zero, missing days, holds and a peak followed by a reset', () => {
    const at = (d: number, hour: number) => new Date(2026, 2, d, hour).toISOString();
    const points = [
      point({ firstObservedAt: at(27, 8), usedPercent: 0 }),
      point({ firstObservedAt: at(29, 2), lastObservedAt: at(30, 6), usedPercent: 90 }),
      point({ firstObservedAt: at(30, 7), usedPercent: 5 }),
    ];
    const { periods } = peakUsage(points, { from: at(27, 0), to: at(30, 20) });
    expect(periods.map((p) => [p.low, p.top?.usedPercent])).toEqual([
      [0, 0],
      [null, undefined],
      [90, 90],
      [5, 90],
    ]);
  });
  test('measures statistics only over the readings retention keeps at full resolution', () => {
    const later = new Date(now.getTime() + 60 * DAY_MS);
    const day = (offset: number, clock: string) =>
      `${new Date(later.getTime() - offset * DAY_MS).toISOString().slice(0, 10)}T${clock}:00.000Z`;
    const cycle = (offset: number, plan: string) =>
      [
        { ...point({ firstObservedAt: day(offset, '12:00'), usedPercent: 100 }), plan },
        { ...point({ firstObservedAt: day(offset, '14:55'), usedPercent: 60 }), plan },
        { ...point({ firstObservedAt: day(offset, '15:05'), usedPercent: 4 }), plan },
      ].map((row, index) => ({ ...row, resetAt: day(offset, index === 2 ? '20:00' : '15:00') }));
    const view = (points: ProviderQuotaHistoryPoint[], from: string) =>
      quotaStreams(historyResult(points, later.toISOString()), 'codex', later, { from, to: later.toISOString() })[0]!
        .series[0]!;

    const recent = view(cycle(10, 'pro'), day(20, '00:00'));
    expect(recent.statsFrom).toBeNull();
    expect(recent.plans.map((plan) => plan.stats?.scheduled)).toEqual([1]);

    const all = view([...cycle(50, 'plus'), ...cycle(40, 'pro'), ...cycle(10, 'pro')], new Date(0).toISOString());
    expect(all.statsFrom).toBe(new Date(later.getTime() - PROVIDER_QUOTA_FULL_RESOLUTION_MS).toISOString());
    expect(
      all.plans.map((plan) => [plan.plan, plan.stats?.scheduled ?? null, plan.stats?.saturations ?? null]),
    ).toEqual([
      ['plus', null, null],
      ['pro', 1, 1],
    ]);
    // The drops themselves stay inspectable, whatever their age.
    expect(all.stats.changes.map((change) => change.kind)).toContain('scheduled');
    expect(all.stats.changes.length).toBeGreaterThan(all.plans[1]!.stats!.changes.length);
  });
  test('an open period admits old readings and a custom upper bound excludes later changes', () => {
    const old = point({ firstObservedAt: '2025-01-16T12:00:00.000Z', usedPercent: 57 });
    const result = historyResult([old, sample('10:20', 12), sample('10:40', 1)], now.toISOString());
    expect(quotaStreams(result, 'codex', now)[0]?.series[0]?.points).toHaveLength(3);
    const stream = quotaStreams(result, 'codex', now, { from: time('10:00'), to: time('10:30') })[0]!;
    expect(stream.series[0]?.last.usedPercent).toBe(12);
    expect(stream.series[0]?.stats.changes).toHaveLength(0);
  });
  test('shows the announcement inside an uncertain interval without assigning a cause', () => {
    const stream = streams([sample('14:00', 100), sample('16:00', 2, '21:00')])[0]!;
    const events = quotaEvents(stream.series, {
      checkedAt: now.toISOString(),
      stale: false,
      events: [{ announcedAt: time('14:55'), kind: 'automatic', id: 'notice', url: null }],
    });
    expect(events[0]?.changes[0]?.change.kind).toBe('uncertain');
    expect(events[0]?.announcements.map((a) => a.id)).toEqual(['notice']);
  });
  test('never shows a live countdown for a replayed rollout', () => {
    const p = point({
      ...sample('17:58', 40, '21:00'),
      source: { confidence: 'historical', key: 'codex-rollout', mode: 'backfill' },
    });
    const result = historyResult([p], now.toISOString());
    result.latest = [
      {
        key: 'codex',
        label: 'Codex',
        machineId: p.machineId,
        source: 'local-history',
        state: 'ok',
        generatedAt: p.firstObservedAt,
        windows: [
          {
            id: p.windowId,
            label: '5h',
            group: p.group,
            limitSeconds: p.limitSeconds,
            scope: 'provider',
            usedPercent: 40,
            remainingPercent: 60,
            resetsAt: p.resetAt,
            blocked: false,
          },
        ],
      },
    ];
    expect(quotaStreams(result, 'codex', now)[0]?.series[0]).toMatchObject({ currentPercent: null, nextResetAt: null });
  });
  test('does not attribute extra usage across an initial gap or count one full window twice', () => {
    const stats = streams([sample('08:00', 100), sample('09:00', 100), sample('10:00', 40)])[0]?.series[0]?.stats;
    expect(stats?.changes[0]).toMatchObject({ kind: 'early', gap: true, usedBeforeDeadline: null });
    expect(stats?.saturations).toBe(1);
    expect(stats?.fullMs).toBe(0);
  });
  test('excludes idle moving estimates, uncertain intervals, unknown values and early recoveries from unused estimates', () => {
    const stats = streams([
      sample('09:00', 0, '14:00'),
      sample('09:13', 0, '14:13'),
      sample('12:00', 85),
      sample('12:12', 0),
      sample('14:57', 61),
      sample('15:06', 2, '20:00'),
      sample('15:09', null),
      sample('15:15', 0, '20:00'),
    ])[0]?.series[0]?.stats;
    expect(stats).toMatchObject({ scheduled: 1, unused: 39, early: 1, excluded: 0 });
    expect(stats?.changes).toHaveLength(2);
    const missed = streams([sample('10:00', 95), sample('17:00', 5, '22:00')])[0]?.series[0]?.stats;
    expect(missed).toMatchObject({ scheduled: 0, unused: null, excluded: 1 });
  });
  test('measures confirmed saturation and stops extra usage at a new drop', () => {
    const stats = streams([
      { ...sample('10:00', 100), lastObservedAt: time('10:11') },
      sample('10:15', 100),
      sample('10:22', 0),
      sample('10:30', 25),
      sample('10:35', 1),
      sample('11:00', 80),
    ])[0]?.series[0]?.stats;
    expect(stats).toMatchObject({ saturations: 1, fullMs: 15 * 60_000 });
    expect(stats?.changes[0]).toMatchObject({ kind: 'early', usedBeforeDeadline: 25, recovered: 100 });
    expect(stats?.changes[1]?.usedBeforeDeadline).toBeNull();
  });
  test('an announcement between readings explains context once, a grant alone never marks a refill', () => {
    const values = [sample('10:00', 95), sample('10:12', 2)];
    const stream = streams([
      ...values,
      ...values.map((p) => ({ ...p, windowId: 'weekly', windowLabel: 'Weekly' })),
    ])[0]!;
    const events = quotaEvents(stream.series, {
      checkedAt: now.toISOString(),
      stale: false,
      events: [
        { announcedAt: time('10:05'), kind: 'automatic', id: 'first', url: null },
        { announcedAt: time('10:05'), kind: 'banked', id: 'grant', url: null },
        { announcedAt: time('10:18'), kind: 'automatic', id: 'late', url: null },
      ],
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.changes).toHaveLength(2);
    expect(events[0]?.announcements.map((x) => x.id)).toEqual(['first']);
  });
  test('a truncated stream cannot claim a reset', () => {
    const result = historyResult([sample('14:58', 77), sample('15:00', 0, '20:00')], now.toISOString());
    expect(quotaStreams({ ...result, truncated: true }, 'codex', now)[0]?.series[0]?.stats.changes).toEqual([]);
  });
});
