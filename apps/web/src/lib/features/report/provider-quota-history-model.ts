import {
  isCodexQuotaAvailabilityWindow,
  type ProviderQuotaHistoryPoint as Point,
  PROVIDER_QUOTA_FULL_RESOLUTION_MS,
  type ProviderQuotaHistoryResult,
} from '@ai-usage/report-core/provider-quota';
import {
  limitWindowUsedPercent,
  type ProviderStatus,
  providerStatusWithFeedFreshness,
} from '@ai-usage/report-core/provider-status';
import type { ResetTimeline } from '@ai-usage/web-contract/report';
import { startOfDay } from '../../foundation/date-range';
import { analyseWindow, type QuotaChange, sameAllowance, type WindowStats } from '../quotas/analysis';

export interface ProviderQuotaHistoryWindow {
  from: string;
  to: string;
}

export interface QuotaSeries {
  blocked: boolean;
  currentPercent: number | null;
  estimated: boolean;
  key: string;
  label: string;
  last: Point;
  nextResetAt: string | null;
  /** `stats` is null for a plan whose readings all predate full resolution. */
  plans: { plan: string | null; from: string; to: string; stats: WindowStats | null }[];
  points: Point[];
  scope: ProviderStatus['windows'][number]['scope'];
  stats: WindowStats;
  /** Where plan statistics start, when the period holds readings from an earlier day. */
  statsFrom: string | null;
  windowId: string;
}

export interface QuotaStream {
  confidence: Point['source']['confidence'];
  head: ProviderStatus | undefined;
  key: string;
  label: string;
  lastObservedAt: string;
  series: QuotaSeries[];
}

const rank: Record<string, number> = { '5h': 0, weekly: 1, monthly: 2 };
const ordered = (a: QuotaSeries, b: QuotaSeries) =>
  Number(b.currentPercent !== null) - Number(a.currentPercent !== null) ||
  (rank[a.last.group ?? ''] ?? 3) - (rank[b.last.group ?? ''] ?? 3) ||
  Number(b.label === 'Weekly') - Number(a.label === 'Weekly') ||
  a.label.localeCompare(b.label);

const streamKey = (point: Point) =>
  JSON.stringify([point.providerKey, point.machineId, point.accountScope, point.source.key]);
function currentHead(first: Point, latest: ProviderStatus[], now: Date) {
  const key = first.accountScope ? `${first.providerKey}:${first.accountScope}` : first.providerKey;
  const source = first.source.confidence === 'authoritative' ? 'live-api' : 'local-history';
  const head = latest.find((p) => p.key === key && p.machineId === first.machineId && p.source === source);
  if (!head) {
    return;
  }
  return providerStatusWithFeedFreshness(head, now);
}

export function freshHead(head: ProviderStatus | undefined) {
  if (head?.source === 'live-api' && (head.state === 'ok' || head.state === 'partial')) {
    return head;
  }
}

const planIntervals = (
  points: Point[],
  window: ProviderQuotaHistoryWindow,
  complete: boolean,
  fullResolutionFrom: number,
) => {
  const measuredFrom = Math.max(Date.parse(window.from), fullResolutionFrom);
  const runs: Point[][] = [];
  for (const point of points) {
    const run = runs.at(-1);
    if (run && sameAllowance(run[0]!, point)) {
      run.push(point);
    } else {
      runs.push([point]);
    }
  }
  return runs
    .filter((run) => run.at(-1)!.lastObservedAt >= window.from)
    .map((run) => ({
      plan: run[0]!.plan ?? null,
      from: run[0]!.firstObservedAt < window.from ? window.from : run[0]!.firstObservedAt,
      to: run.at(-1)!.lastObservedAt,
      stats:
        Date.parse(run.at(-1)!.lastObservedAt) < measuredFrom
          ? null
          : analyseWindow(run, measuredFrom, Date.parse(window.to), complete),
    }));
};

function makeSeries(
  points: Point[],
  head: ProviderStatus | undefined,
  window: ProviderQuotaHistoryWindow,
  complete: boolean,
  now: Date,
): QuotaSeries | null {
  const last = points.at(-1);
  if (!last || last.lastObservedAt < window.from) {
    return null;
  }
  const live = freshHead(head);
  const current =
    live && live.generatedAt <= window.to && (live.plan ?? null) === (last.plan ?? null)
      ? live?.windows.find((item) => item.id === last.windowId && item.limitSeconds === last.limitSeconds)
      : undefined;
  const reset = current?.resetsAt;
  const before = points.at(-2);
  // Retention keeps one older reading per hour. That is too sparse to date a reset or time at the limit.
  const fullResolutionFrom = now.getTime() - PROVIDER_QUOTA_FULL_RESOLUTION_MS;
  const firstDay = startOfDay(new Date(fullResolutionFrom)).toISOString();
  const thinned = points.some((point) => point.lastObservedAt >= window.from && point.lastObservedAt < firstDay);
  const moving = before?.resetAt && before.resetAt !== last.resetAt && before.usedPercent === 0;
  return {
    key: streamKey(last) + last.windowId,
    label: last.windowLabel,
    windowId: last.windowId,
    points,
    last,
    blocked: current?.blocked ?? last.blocked,
    scope: current?.scope ?? 'unknown',
    currentPercent: current ? limitWindowUsedPercent(current) : null,
    nextResetAt: reset && reset > window.to ? reset : null,
    estimated:
      !!current &&
      limitWindowUsedPercent(current) === 0 &&
      (!!moving || last.providerKey === 'codex' || last.group === '5h'),
    plans: planIntervals(points, window, complete, fullResolutionFrom),
    statsFrom: thinned ? new Date(fullResolutionFrom).toISOString() : null,
    stats: analyseWindow(points, Date.parse(window.from), Date.parse(window.to), complete),
  };
}

// A plan can have a different set of windows. Number each subscription
// period before partitioning by window so a returning plan starts a new run.
function withPlanPeriods(rows: Point[]) {
  let planPeriod = 0;
  let previous: string | null = null;
  let lastAt: string | undefined;
  return rows
    .toSorted((a, b) => a.firstObservedAt.localeCompare(b.firstObservedAt))
    .map((point) => {
      if ((point.resumed && point.firstObservedAt !== lastAt) || previous !== (point.plan ?? null)) {
        planPeriod++;
      }
      previous = point.plan ?? null;
      lastAt = point.firstObservedAt;
      return { ...point, planPeriod };
    });
}

function buildStream(
  rows: Point[],
  result: ProviderQuotaHistoryResult,
  window: ProviderQuotaHistoryWindow,
  now: Date,
): QuotaStream | null {
  const first = rows[0];
  if (!first) {
    return null;
  }
  const head = currentHead(first, result.latest, now);
  const complete = !(result.truncated || result.skipped) && first.source.confidence === 'authoritative';
  const measured = withPlanPeriods(rows).filter(
    (point) => point.providerKey !== 'codex' || !isCodexQuotaAvailabilityWindow(point.windowId),
  );
  const series = Object.values(Object.groupBy(measured, (p) => p.windowId))
    .flatMap((values) => {
      const byTime = new Map(values?.map((point) => [point.firstObservedAt, point]));
      const points = [...byTime.values()];
      return makeSeries(points, head, window, complete, now) ?? [];
    })
    .sort(ordered);
  if (!series.length) {
    return null;
  }
  const lastObservedAt =
    series
      .map((item) => item.last.lastObservedAt)
      .sort()
      .at(-1) ?? first.lastObservedAt;
  const label = [
    first.machineLabel ?? 'Local machine',
    first.accountScope ? 'Account' : 'Unscoped',
    first.source.key,
  ].join(' · ');
  return { head, series, key: streamKey(first), label, confidence: first.source.confidence, lastObservedAt };
}

// Never join rollout replays to attributed account observations. The user can inspect
// historical streams separately, without their timestamps driving a live countdown.
export function quotaStreams(
  result: ProviderQuotaHistoryResult,
  provider: string,
  now: Date,
  window: ProviderQuotaHistoryWindow = { from: new Date(0).toISOString(), to: result.generatedAt },
): QuotaStream[] {
  const points = result.points.filter((p) => p.providerKey === provider && p.firstObservedAt <= window.to);
  const clipped = points.map((point) =>
    point.lastObservedAt > window.to ? { ...point, lastObservedAt: window.to } : point,
  );
  const streams = Object.values(Object.groupBy(clipped, streamKey)).flatMap(
    (rows) => buildStream(rows ?? [], result, window, now) ?? [],
  );
  // A grant can be reported without any numeric allowance. Keep it on its own
  // account even when an unrelated account has more detailed history.
  for (const latest of result.latest) {
    if (latest.key.split(':')[0] !== provider || latest.source !== 'live-api' || latest.resetCreditsAvailable == null) {
      continue;
    }
    // A balance read after the period says nothing about it, and must not hide the readings inside it.
    if (latest.generatedAt > window.to) {
      continue;
    }
    if (streams.some((s) => s.head?.key === latest.key && s.head.machineId === latest.machineId)) {
      continue;
    }
    streams.push({
      head: providerStatusWithFeedFreshness(latest, now),
      key: JSON.stringify([latest.key, latest.machineId, 'saved']),
      label: [latest.machineLabel ?? 'Local machine', 'Saved resets'].join(' · '),
      confidence: 'authoritative',
      lastObservedAt: latest.generatedAt,
      series: [],
    });
  }
  return streams.sort(
    (a, b) =>
      Number(b.confidence === 'authoritative') - Number(a.confidence === 'authoritative') ||
      b.lastObservedAt.localeCompare(a.lastObservedAt),
  );
}

export interface QuotaEvent {
  announcements: ResetTimeline['events'];
  at: string;
  changes: { label: string; change: QuotaChange }[];
}

export function quotaEvents(series: QuotaSeries[], timeline: ResetTimeline | undefined): QuotaEvent[] {
  const events = new Map<string, QuotaEvent>();
  for (const item of series) {
    for (const change of item.stats.changes) {
      const at = change.after.firstObservedAt;
      const event = events.get(at) ?? { at, changes: [], announcements: [] };
      event.changes.push({ label: item.label, change });
      events.set(at, event);
    }
  }
  const sorted = [...events.values()].sort((a, b) => b.at.localeCompare(a.at));
  for (const entry of timeline?.events ?? []) {
    if (entry.kind !== 'automatic') {
      continue;
    }
    const match = sorted.find(
      (event) =>
        event.at >= entry.announcedAt &&
        event.changes.some(({ change }) => change.before.lastObservedAt < entry.announcedAt),
    );
    if (match) {
      match.announcements = [...match.announcements, entry];
    }
  }
  return sorted;
}
