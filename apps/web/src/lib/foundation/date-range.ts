import type { SerializedRow } from '@ai-usage/report-core/report-data';

export type DateRangeMode = 'all' | 'today' | '7d' | '30d' | '90d' | 'custom';
export type TimeRangePreset = Exclude<DateRangeMode, 'custom'>;

export const DAY_MS = 86_400_000;

export interface DateBounds {
  from: Date | null;
  to: Date | null;
}

export const pad2 = (n: number) => String(n).padStart(2, '0');

const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const toDateInputValue = (date: Date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

export const parseLocalDate = (value: string, atEndOfDay = false) => {
  const match = LOCAL_DATE_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(year, monthIndex, day);
  if (date.getFullYear() !== year || date.getMonth() !== monthIndex || date.getDate() !== day) {
    return null;
  }
  if (atEndOfDay) {
    date.setHours(23, 59, 59, 999);
  }
  return date;
};

export const startOfDay = (date: Date) => {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
};

export const endOfDay = (date: Date) => {
  const copy = new Date(date);
  copy.setHours(23, 59, 59, 999);
  return copy;
};

export const rollingDaysAgo = (date: Date, days: number) => new Date(date.getTime() - days * DAY_MS);

export const shiftCalendarDays = (date: Date, days: number) => {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
};

export const clampNumber = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const dateIndexFrom = (date: Date, minDay: Date) =>
  Math.round((startOfDay(date).getTime() - minDay.getTime()) / DAY_MS);

export const dateFromIndex = (minDay: Date, index: number) => shiftCalendarDays(minDay, index);

export const dateBoundsForRange = (
  mode: DateRangeMode,
  generatedAt: Date,
  customFrom: string,
  customTo: string,
): DateBounds => {
  if (mode === 'all') {
    return { from: null, to: null };
  }
  if (mode === 'today') {
    return { from: startOfDay(generatedAt), to: endOfDay(generatedAt) };
  }
  if (mode === '7d') {
    return { from: rollingDaysAgo(generatedAt, 7), to: null };
  }
  if (mode === '30d') {
    return { from: rollingDaysAgo(generatedAt, 30), to: null };
  }
  if (mode === '90d') {
    return { from: rollingDaysAgo(generatedAt, 90), to: null };
  }
  return {
    from: customFrom ? parseLocalDate(customFrom) : null,
    to: customTo ? parseLocalDate(customTo, true) : null,
  };
};

type TimedSerializedRow = SerializedRow & { activeTime?: number | null };

export const rowTime = (row: SerializedRow) => {
  const cachedTime = (row as TimedSerializedRow).activeTime;
  if (cachedTime !== undefined) {
    return cachedTime;
  }

  const value = row.activeDate ?? row.date;
  if (!value) {
    return null;
  }
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

export const rowMatchesDateBounds = (row: SerializedRow, bounds: DateBounds) => {
  const time = rowTime(row);
  if (time == null) {
    return !(bounds.from || bounds.to);
  }
  if (bounds.from && time < bounds.from.getTime()) {
    return false;
  }
  if (bounds.to && time > bounds.to.getTime()) {
    return false;
  }
  return true;
};
