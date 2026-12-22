import { fmtDate, fmtMeasuredDuration, fmtPct } from '../../foundation/presentation/format';
import type { QuotaEvent, QuotaSeries } from '../report/provider-quota-history-model';

const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
export const pct = (value: number | null) => (value === null ? 'Unknown' : fmtPct(value));
export const instant = (iso: string) => `${date.format(new Date(iso))} · ${clock.format(new Date(iso))}`;

export function resetLabel(series: Pick<QuotaSeries, 'estimated' | 'nextResetAt'>, now: Date) {
  const iso = series.nextResetAt;
  if (!iso || Date.parse(iso) <= now.getTime()) {
    return null;
  }
  const end = new Date(iso);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  let day = date.format(end);
  if (end.toDateString() === now.toDateString()) {
    day = 'today';
  }
  if (end.toDateString() === tomorrow.toDateString()) {
    day = 'tomorrow';
  }
  const prefix = series.estimated ? 'Estimated' : 'Resets';
  const remaining = end.getTime() - now.getTime();
  const days = Math.floor(remaining / 86_400_000);
  const time = days ? `${days}d ${fmtMeasuredDuration(remaining % 86_400_000)}` : fmtMeasuredDuration(remaining);
  const countdown = remaining < 60_000 ? 'in under a minute' : `in ${time}`;
  return {
    label: `${prefix} ${day} at ${clock.format(end)}`,
    short: `${series.estimated ? '≈ ' : ''}${day === 'today' ? '' : `${day} `}${clock.format(end)}`,
    countdown,
  };
}

export const planName = (plan: string | null | undefined) => {
  if (!plan) {
    return 'Unknown';
  }
  if (plan.toLowerCase() === 'prolite') {
    return 'Pro Lite';
  }
  return plan.charAt(0).toUpperCase() + plan.slice(1);
};
export const shortDate = (iso: string) => date.format(new Date(iso));
const years = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
export const tickLabel = (ms: number, duration: number) => {
  if (duration <= 86_400_000) {
    return clock.format(ms);
  }
  if (duration > 150 * 86_400_000) {
    return years.format(ms);
  }
  return date.format(ms);
};
export const changeLabel = (event: QuotaEvent) => {
  if (event.changes.some((row) => row.change.kind === 'early')) {
    return 'Early drop';
  }
  if (event.changes.some((row) => row.change.kind === 'scheduled')) {
    return 'Scheduled reset';
  }
  return 'Uncertain reset';
};
export const readingAge = (at: string, now: Date) => {
  const age = now.getTime() - Date.parse(at);
  if (age < 60_000) {
    return 'just now';
  }
  if (age > 86_400_000) {
    return fmtDate(at);
  }
  return `${fmtMeasuredDuration(age)} ago`;
};
