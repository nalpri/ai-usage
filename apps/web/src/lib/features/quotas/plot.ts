import type { ProviderQuotaHistoryPoint as Point } from '@ai-usage/report-core/provider-quota';
import type { ProviderQuotaHistoryWindow } from '../report/provider-quota-history-model';
import { COVERAGE_GAP, sameAllowance } from './analysis';

export const SCALE = 1000;
export function horizontal(iso: string, window: ProviderQuotaHistoryWindow) {
  const from = Date.parse(window.from);
  const proportion = (Date.parse(iso) - from) / (Date.parse(window.to) - from);
  return Math.min(SCALE, Math.max(0, proportion * SCALE));
}

interface Run {
  from: number;
  level: number;
  path: string;
  to: number;
}
export function buildPlot(points: Point[], window: ProviderQuotaHistoryWindow, partial = false) {
  const runs: Run[] = [];
  const gaps: { x: number; width: number }[] = [];
  const rows = points.filter((p) => p.firstObservedAt <= window.to && p.lastObservedAt >= window.from);
  let last: Point | undefined;
  let end = window.from;
  const gapUntil = (iso: string) => {
    if (Date.parse(iso) - Date.parse(end) <= COVERAGE_GAP) {
      return;
    }
    const x = horizontal(end, window);
    gaps.push({ x, width: horizontal(iso, window) - x });
  };
  for (const point of rows) {
    if (point.usedPercent === null) {
      last = undefined;
      continue;
    }
    gapUntil(point.firstObservedAt);
    const x = horizontal(point.firstObservedAt, window);
    const right = horizontal(point.lastObservedAt, window);
    const level = 100 - point.usedPercent;
    const run = runs.at(-1);
    const continuous =
      last &&
      sameAllowance(last, point) &&
      !partial &&
      Date.parse(point.firstObservedAt) - Date.parse(end) <= COVERAGE_GAP;
    if (run && continuous) {
      run.path += ` H ${x.toFixed(2)} V ${level} H ${right.toFixed(2)}`;
      run.to = right;
      run.level = level;
    } else {
      runs.push({ from: x, to: right, level, path: `M ${x.toFixed(2)} ${level} H ${right.toFixed(2)}` });
    }
    end = point.lastObservedAt;
    last = point;
  }
  gapUntil(window.to);
  return { runs, gaps, rows };
}

export function readingAt(points: Point[], ms: number, partial = false) {
  const index = points.findLastIndex((item) => Date.parse(item.firstObservedAt) <= ms);
  const point = points[index];
  if (!point || point.usedPercent === null) {
    return null;
  }
  if (ms <= Date.parse(point.lastObservedAt)) {
    return point;
  }
  const next = points[index + 1];
  if (
    partial ||
    !next ||
    !sameAllowance(point, next) ||
    next.usedPercent === null ||
    Date.parse(next.firstObservedAt) - Date.parse(point.lastObservedAt) > COVERAGE_GAP
  ) {
    return null;
  }
  return point;
}
