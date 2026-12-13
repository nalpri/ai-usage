import type { ProviderQuotaHistoryResult } from '@ai-usage/report-core/provider-quota';
import type { DashboardSearch } from '../../foundation/dashboard/dashboard-search';
import { DAY_MS, startOfDay } from '../../foundation/date-range';
import {
  type ProviderQuotaHistoryWindow,
  type QuotaSeries,
  type QuotaStream,
  quotaStreams,
} from '../report/provider-quota-history-model';
import { tickLabel } from './display';
import { accountKey, matchesMachine, providerName } from './overview';
import { buildPlot, horizontal, readingAt, SCALE } from './plot';
import { type Projection, projectedAt, projectUsage } from './projection';

export interface ComparisonItem {
  account: string | undefined;
  label: string;
  partial: boolean;
  provider: string;
  series: QuotaSeries;
}

export function comparisonItem(stream: QuotaStream, series: QuotaSeries, partial: boolean): ComparisonItem {
  const provider = series.last.providerKey;
  return {
    account: stream.head && accountKey(stream.head),
    label: providerName(provider),
    provider,
    series,
    partial,
  };
}

export function primaryWindow(stream: QuotaStream, group: string) {
  return stream.series.find(
    (s) => s.last.group === group && s.currentPercent !== null && (s.scope === 'global' || s.scope === 'provider'),
  );
}

export function peerItem(
  data: ProviderQuotaHistoryResult | undefined,
  provider: string,
  group: string,
  search: Pick<DashboardSearch, 'machine' | 'harness'>,
  now: Date,
  from: string,
) {
  if (!data) {
    return;
  }
  const scoped = { ...data, points: data.points.filter((point) => matchesMachine(point.machineId, search)) };
  const streams = quotaStreams(scoped, provider, now, { from, to: data.generatedAt });
  for (const stream of streams) {
    const series = primaryWindow(stream, group);
    if (series) {
      return comparisonItem(stream, series, Boolean(data.skipped || data.truncated));
    }
  }
}

export function comparisonWindow(items: ComparisonItem[], bounds: ProviderQuotaHistoryWindow, now: Date) {
  let from = bounds.from;
  if (Date.parse(from) === 0) {
    const earliest = items.map(({ series }) => series.points[0]!.firstObservedAt).sort()[0];
    from = startOfDay(new Date(earliest ?? now)).toISOString();
  }
  return { from, to: now.toISOString() };
}

// Keep the forecast readable at both calendar extremes. Each side of Now has a
// linear, independently labelled time axis. Never draw a segment across a reset.
export function chartLayout(items: ComparisonItem[], window: ProviderQuotaHistoryWindow) {
  const start = Date.parse(window.from);
  const now = Date.parse(window.to);
  const lines = items.map((item) => {
    const { series, partial } = item;
    const reset = Date.parse(series.nextResetAt ?? '');
    return {
      ...item,
      reset: reset > now && !series.estimated ? reset : null,
      plot: buildPlot(series.points, window, partial),
      projection: projectUsage(series, start, now, partial),
    };
  });
  const end = Math.max(now, ...lines.map((line) => line.reset ?? now));
  const split = end === now ? 1 : Math.min(0.66, Math.max(0.48, (now - start) / (end - start)));
  const past = (iso: string) => (split * horizontal(iso, window)) / SCALE;
  const future = (ms: number) => split + ((1 - split) * (ms - now)) / Math.max(1, end - now);
  const position = (ms: number) => {
    if (ms <= now) {
      return split * ((ms - start) / Math.max(1, now - start));
    }
    return future(ms);
  };
  const inspect = (ratio: number) => {
    if (ratio <= split) {
      return Math.round(start + ((now - start) * ratio) / split);
    }
    return Math.round(now + ((end - now) * (ratio - split)) / (1 - split));
  };
  const high = Math.max(100, ...lines.map((line) => line.projection?.demand ?? 0));
  const max = Math.min(250, Math.ceil(high / 25) * 25);
  const vertices = (p: Projection) => {
    const stop = p.demand > max ? p.start + (max - p.used) / p.rate : p.end;
    const times = [p.start];
    // The slope in screen coordinates changes at Now, even at a fixed pace.
    if (p.start < now && now < stop) {
      times.push(now);
    }
    times.push(stop);
    return times.map((ms) => ({ x: position(ms), value: projectedAt(p, ms)! }));
  };
  return { start, now, end, max, lines, split, past, future, inspect, position, vertices };
}

export type ComparisonLayout = ReturnType<typeof chartLayout>;

export function valueAt(line: ComparisonLayout['lines'][number], at: number) {
  if (at > Date.parse(line.series.last.lastObservedAt)) {
    return projectedAt(line.projection, at);
  }
  return readingAt(line.plot.rows, at, line.partial)?.usedPercent ?? null;
}

export function axisTicks(layout: ComparisonLayout, width: number) {
  const { start, now, end, split } = layout;
  const ticks: { x: number; text: string }[] = [];
  const segment = (from: number, to: number, left: number, right: number, skipStart: boolean) => {
    const span = to - from;
    const limit = Math.max(1, Math.floor((width * (right - left)) / (span > 150 * DAY_MS ? 100 : 78)));
    const count = Math.min(limit, span <= DAY_MS ? Math.max(1, Math.floor(span / 60_000)) : Math.floor(span / DAY_MS));
    for (let i = skipStart ? 1 : 0; i <= count; i++) {
      const text = tickLabel(from + (span * i) / count, span);
      const x = left + ((right - left) * i) / count;
      if (ticks.at(-1)?.text !== text) {
        ticks.push({ x, text });
      }
    }
  };
  segment(start, now, 0, split, false);
  if (end > now) {
    segment(now, end, split, 1, true);
  }
  return ticks;
}
