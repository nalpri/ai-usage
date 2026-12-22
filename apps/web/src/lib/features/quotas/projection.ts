import type { ProviderQuotaHistoryPoint as Point } from '@ai-usage/report-core/provider-quota';
import { LIVE_PROVIDER_STATUS_MAX_AGE_MS } from '@ai-usage/report-core/provider-status';
import { DAY_MS } from '../../foundation/date-range';
import type { QuotaSeries } from '../report/provider-quota-history-model';
import { COVERAGE_GAP, sameAllowance } from './analysis';

const HOUR = DAY_MS / 24;
const deadlineMatches = (point: Point, end: number) =>
  point.resetAt !== null && Math.abs(Date.parse(point.resetAt) - end) <= 60_000;

export interface Projection {
  demand: number;
  elapsed: number;
  end: number;
  hit: number | null;
  rate: number;
  start: number;
  used: number;
}

// Estimate net growth over wall time in the current allowance. Missing polls
// count against coverage. Removing the night from the denominator would
// extrapolate the active hours over a full 24-hour day.
function currentPace(series: QuotaSeries, end: number, from: number) {
  const last = series.last;
  const stop = Date.parse(last.lastObservedAt);
  const lower = Math.max(from, stop - 7 * DAY_MS);
  const short = last.group === '5h';
  let gap = 0;
  let next = last;
  let baseline = last;
  for (let i = series.points.length - 2; i >= 0; i--) {
    const point = series.points[i]!;
    const until = Date.parse(point.lastObservedAt);
    const pause = Date.parse(next.firstObservedAt) - until;
    if (
      until < lower ||
      !sameAllowance(point, last) ||
      point.blocked ||
      point.usedPercent === null ||
      point.usedPercent > (next.usedPercent ?? 0) ||
      !deadlineMatches(point, end) ||
      pause < 0 ||
      pause > (short ? COVERAGE_GAP : 12 * HOUR)
    ) {
      break;
    }
    if (pause > COVERAGE_GAP) {
      gap += pause;
    }
    baseline = point;
    next = point;
  }
  const elapsed = stop - Math.max(lower, Date.parse(baseline.firstObservedAt));
  if (elapsed - gap < (short ? HOUR / 2 : 6 * HOUR) || gap > elapsed / 2) {
    return null;
  }
  return { elapsed, rate: (last.usedPercent! - baseline.usedPercent!) / elapsed };
}

export function projectUsage(series: QuotaSeries, from: number, now: number, partial: boolean): Projection | null {
  const used = series.currentPercent;
  const { last, nextResetAt } = series;
  const end = Date.parse(nextResetAt ?? '');
  const start = Date.parse(last.lastObservedAt);
  if (
    partial ||
    series.estimated ||
    last.source.confidence !== 'authoritative' ||
    used === null ||
    used !== last.usedPercent ||
    !(end > now) ||
    start > now ||
    now - start > LIVE_PROVIDER_STATUS_MAX_AGE_MS ||
    !deadlineMatches(last, end)
  ) {
    return null;
  }
  if (used === 100) {
    return { demand: 100, elapsed: 0, end, hit: start, rate: 0, start, used };
  }
  if (series.blocked || last.blocked) {
    return null;
  }
  const pace = currentPace(series, end, from);
  if (!pace) {
    return null;
  }
  const demand = used + pace.rate * (end - start);
  // A ratio such as 25 / 51 extrapolated over 153 minutes can miss the
  // exact threshold by one floating-point step.
  if (Math.abs(demand - 100) < 1e-9) {
    return { ...pace, demand: 100, end, hit: end, start, used };
  }
  const hit = demand > 100 ? start + (100 - used) / pace.rate : null;
  return { ...pace, demand, end, hit, start, used };
}

export function projectedAt(projection: Projection | null, at: number) {
  if (!projection || at < projection.start || at > projection.end) {
    return null;
  }
  if (at === projection.end) {
    return projection.demand;
  }
  return projection.used + projection.rate * (at - projection.start);
}
