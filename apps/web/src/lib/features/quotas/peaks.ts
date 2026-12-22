import type { ProviderQuotaHistoryPoint as Point } from '@ai-usage/report-core/provider-quota';
import { DAY_MS, shiftCalendarDays, startOfDay } from '../../foundation/date-range';
import type { ProviderQuotaHistoryWindow } from '../report/provider-quota-history-model';

export interface Peak {
  from: number;
  low: number | null;
  plans: Set<string | null>;
  to: number;
  top: Point | null;
}

function nextPeriod(start: Date, unit: string) {
  if (unit === 'day') {
    return shiftCalendarDays(start, 1);
  }
  if (unit === 'week') {
    return shiftCalendarDays(start, 8 - (start.getDay() || 7));
  }
  if (unit === 'month') {
    return new Date(start.getFullYear(), start.getMonth() + 1, 1);
  }
  return new Date(start.getFullYear() + 1, 0, 1);
}

function peakUnit(days: number) {
  if (days <= 95) {
    return 'day';
  }
  if (days <= 600) {
    return 'week';
  }
  if (days <= 2700) {
    return 'month';
  }
  return 'year';
}

// Keep calendar boundaries local, including short or long days. A held
// observation contributes only up to its actual last confirmation.
export function peakUsage(points: Point[], window: ProviderQuotaHistoryWindow) {
  const start = Date.parse(window.from);
  const stop = Date.parse(window.to);
  const days = (stop - start) / DAY_MS;
  const unit = peakUnit(days);
  const periods: Peak[] = [];
  let index = 0;
  let from = start;
  while (from <= stop) {
    const end = nextPeriod(startOfDay(new Date(from)), unit).getTime();
    const to = Math.min(stop, end - 1);
    while (index < points.length && Date.parse(points[index]!.lastObservedAt) < from) {
      index++;
    }
    const period: Peak = { from, to, top: null, low: null, plans: new Set() };
    for (let i = index; i < points.length; i++) {
      const point = points[i]!;
      if (Date.parse(point.firstObservedAt) > to) {
        break;
      }
      if (point.usedPercent === null || Date.parse(point.lastObservedAt) < from) {
        continue;
      }
      period.plans.add(point.plan ?? null);
      period.low = Math.min(period.low ?? 100, point.usedPercent);
      if (point.usedPercent > (period.top?.usedPercent ?? -1)) {
        period.top = point;
      }
    }
    periods.push(period);
    from = end;
  }
  return { unit, periods };
}
