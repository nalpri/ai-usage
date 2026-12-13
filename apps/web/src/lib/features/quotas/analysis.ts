import type { ProviderQuotaHistoryPoint as Point } from '@ai-usage/report-core/provider-quota';

const MINUTE = 60_000;
const EDGE = 15 * MINUTE;
// The normal polling interval can be around thirteen minutes. Reserve two missed polls
// before treating the intervening level as unknown.
export const COVERAGE_GAP = 2 * EDGE;

export interface QuotaChange {
  after: Point;
  before: Point;
  gap: boolean;
  kind: 'early' | 'scheduled' | 'uncertain';
  recovered: number;
  usedBeforeDeadline: number | null;
}

export interface WindowStats {
  changes: QuotaChange[];
  early: number;
  excluded: number;
  fullMs: number;
  gaps: number;
  saturations: number;
  scheduled: number;
  unused: number | null;
}

const time = (point: Point) => Date.parse(point.firstObservedAt);
type DatedAllowance = Point & { planPeriod?: number };
export const sameAllowance = (a: DatedAllowance, b: DatedAllowance) =>
  a.planPeriod === b.planPeriod && (a.plan ?? null) === (b.plan ?? null) && a.limitSeconds === b.limitSeconds;
export const separated = (before: Point, after: Point) =>
  time(after) - Date.parse(before.lastObservedAt) > COVERAGE_GAP;

function classify(before: Point, after: Point): QuotaChange['kind'] {
  const due = Date.parse(before.resetAt ?? '');
  const previous = Date.parse(before.lastObservedAt);
  const next = time(after);
  if (!Number.isFinite(due) || previous >= due || next < previous) {
    return 'uncertain';
  }
  if (next < due) {
    return 'early';
  }
  if (due - previous <= EDGE && next - due <= EDGE && Date.parse(after.resetAt ?? '') > due) {
    return 'scheduled';
  }
  return 'uncertain';
}

// Only estimate consumption following exhaustion. Avoid attributing the same usage to
// multiple refills. An unobserved interval or another drop ends the supported run.
function useBeforeDeadline(points: Point[], index: number, before: Point) {
  const due = Date.parse(before.resetAt ?? '');
  let latest: number | null = null;
  for (let i = index; i < points.length; i++) {
    const point = points[i];
    const previous = points[i - 1];
    if (!(point && previous) || time(point) >= due || point.usedPercent === null) {
      break;
    }
    if (
      i > index &&
      (!sameAllowance(previous, point) || separated(previous, point) || point.usedPercent < (previous.usedPercent ?? 0))
    ) {
      break;
    }
    latest = point.usedPercent;
  }
  return latest;
}

function changeAt(points: Point[], i: number, before: Point, after: Point): QuotaChange | null {
  if (before.usedPercent === null || after.usedPercent === null || before.usedPercent <= after.usedPercent) {
    return null;
  }
  const kind = classify(before, after);
  const usedBeforeDeadline =
    kind === 'early' && before.usedPercent === 100 && !separated(before, after)
      ? useBeforeDeadline(points, i, before)
      : null;
  return {
    before,
    after,
    kind,
    gap: separated(before, after),
    recovered: before.usedPercent - after.usedPercent,
    usedBeforeDeadline,
  };
}

function saturatedRun(point: Point, previous: Point | undefined, from: number, to: number) {
  const start = Math.max(from, time(point));
  const end = Math.min(to, Date.parse(point.lastObservedAt));
  const continuing =
    previous?.usedPercent === 100 && !separated(previous, point) && time(point) >= Date.parse(previous.lastObservedAt);
  const prior = continuing ? Math.max(from, Date.parse(previous.lastObservedAt)) : start;
  return {
    count: previous?.usedPercent === 100 && Date.parse(previous.lastObservedAt) >= from ? 0 : 1,
    ms: Math.max(0, end - prior),
  };
}

export function analyseWindow(points: Point[], from: number, to: number, complete: boolean): WindowStats {
  const changes: QuotaChange[] = [];
  let saturations = 0;
  let fullMs = 0;
  let gaps = 0;
  for (const [i, point] of points.entries()) {
    if (time(point) > to || Date.parse(point.lastObservedAt) < from) {
      continue;
    }
    const prior = points[i - 1];
    const previous = prior && sameAllowance(prior, point) ? prior : undefined;
    if (point.usedPercent === 100) {
      const run = saturatedRun(point, previous, from, to);
      saturations += run.count;
      fullMs += run.ms;
    }
    if (!previous || time(point) < from) {
      continue;
    }
    if (separated(previous, point)) {
      gaps++;
    }
    if (!complete || Date.parse(previous.lastObservedAt) < from) {
      continue;
    }
    const change = changeAt(points, i, previous, point);
    if (change) {
      changes.push(change);
    }
  }
  const scheduled = changes.filter((change) => change.kind === 'scheduled');
  const early = changes.filter((change) => change.kind === 'early').length;
  const total = scheduled.reduce((sum, { before }) => sum + 100 - (before.usedPercent ?? 100), 0);
  return {
    changes,
    early,
    excluded: changes.length - early - scheduled.length,
    fullMs,
    gaps,
    saturations,
    scheduled: scheduled.length,
    unused: scheduled.length ? total / scheduled.length : null,
  };
}
