import { type ReportActivityRange, reportActivityDayCount } from '@ai-usage/report-core/report-activity-range';
import { type LocalTimeCell, localTimeCellForTimestamp } from '@ai-usage/report-core/session-query';
import { reliefBins } from './ridgeline-relief';

const dayMs = 86_400_000;
const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fullFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export interface Inspection {
  readonly from: string;
  readonly hour: LocalTimeCell | null;
  readonly label: string;
  readonly sessions: number;
  readonly to: string;
}

// A punchcard filter can represent a bin only if the whole interval refers
// to a single report hour. Never turn an absent local hour into its neighbour.
const filterForHour = (range: ReportActivityRange, index: number, timeZone: string): LocalTimeCell | null => {
  const start = range.hourBoundaries?.[index];
  const end = range.hourBoundaries?.[index + 1];
  if (start === undefined || end === undefined || end <= start) {
    return null;
  }
  const first = localTimeCellForTimestamp(start, timeZone);
  const last = localTimeCellForTimestamp(end - 1, timeZone);
  if (first.hour !== last.hour || first.weekday !== last.weekday) {
    return null;
  }
  return first;
};

/** Period endpoints are local day strings. Arithmetic in UTC preserves them across DST changes. */
export const inspectionScale = (range: ReportActivityRange, timeZone: string) => {
  const days = reportActivityDayCount(range);
  const hourly = days === 1;
  const { count, size } = hourly ? { count: 24, size: 1 } : reliefBins(days);
  const totals = new Array<number>(count + 1).fill(0);
  for (const [day, hour, amount] of range.cells) {
    const end = (hourly ? hour : Math.floor(day / size)) + 1;
    totals[end] = (totals[end] ?? 0) + amount;
  }
  for (let i = 1; i <= count; i++) {
    totals[i] = (totals[i] ?? 0) + (totals[i - 1] ?? 0);
  }
  const start = Date.parse(range.from);
  const at = (index: number) => Math.min(count - 1, Math.max(0, Math.round(index)));
  const inspect = (index: number, anchor = index): Inspection => {
    const first = at(hourly ? index : Math.min(index, anchor));
    const last = at(hourly ? index : Math.max(index, anchor));
    const sessions = (totals[last + 1] ?? 0) - (totals[first] ?? 0);
    if (hourly) {
      const hour = String(first).padStart(2, '0');
      return {
        from: range.from,
        to: range.to,
        hour: filterForHour(range, first, timeZone),
        label: `${dateFormat.format(start)} · ${hour}:00–${hour}:59`,
        sessions,
      };
    }
    const left = new Date(start + first * size * dayMs);
    const right = new Date(start + (Math.min(days, (last + 1) * size) - 1) * dayMs);
    const format = left.getUTCFullYear() === right.getUTCFullYear() ? dateFormat : fullFormat;
    return {
      from: left.toISOString().slice(0, 10),
      to: right.toISOString().slice(0, 10),
      hour: null,
      label: format.formatRange(left, right),
      sessions,
    };
  };
  return { count, hourly, inspect, indexAt: (fraction: number) => at(fraction * (count - 1)) };
};
