import { parseCanonicalInstant } from './canonical-instant';
import { isRecord } from './datasets';
import { parseServedRevision } from './served-revision';

/** The activity range covers this many local days, ending on the local day of the report's `generatedAt`. */
const REPORT_ACTIVITY_RANGE_DAYS = 30;

const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const MILLISECONDS_PER_DAY = 86_400_000;

/** Sessions counted on one local calendar day (`YYYY-MM-DD`). */
export interface ReportActivityDay {
  readonly date: string;
  readonly sessions: number;
}

/**
 * Sessions per local day over the window ending on the local day of `generatedAt`: dense (every day
 * of the window, zero days included), oldest first. `from` and `to` are its first and last day.
 */
export interface ReportActivityRange {
  readonly days: readonly ReportActivityDay[];
  readonly from: string;
  readonly generatedAt: string;
  readonly revision: string;
  readonly to: string;
}

/** The local days one report answers, oldest first. */
interface ReportActivityWindow {
  readonly dates: readonly string[];
  readonly from: string;
  readonly to: string;
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

/** The local calendar day of an instant, in the process time zone (the one SQLite `localtime` uses). */
export const localDayKeyForTime = (time: number): string => {
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) {
    throw new Error('Activity time must be a finite instant.');
  }
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const calendarDayNumber = (dayKey: string): number => {
  if (!DAY_KEY_PATTERN.test(dayKey)) {
    throw new Error('Invalid activity day.');
  }
  const time = Date.parse(`${dayKey}T00:00:00.000Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== dayKey) {
    throw new Error('Invalid activity day.');
  }
  return time / MILLISECONDS_PER_DAY;
};

/** Calendar arithmetic on day keys: no time zone takes part, so a DST change cannot skip or repeat a day. */
const shiftDayKey = (dayKey: string, days: number): string =>
  new Date((calendarDayNumber(dayKey) + days) * MILLISECONDS_PER_DAY).toISOString().slice(0, 10);

/**
 * The window ending on the local day `to`. The caller names that day with the clock that groups its
 * counts (SQLite `localtime` for the store), so the window and the day aggregate cannot disagree.
 */
export const reportActivityWindow = (to: string): ReportActivityWindow => {
  const from = shiftDayKey(to, 1 - REPORT_ACTIVITY_RANGE_DAYS);
  const dates = Array.from({ length: REPORT_ACTIVITY_RANGE_DAYS }, (_, index) => shiftDayKey(from, index));
  return { dates, from, to };
};

/** No time zone is more than 14 hours from UTC: the local day of an instant is its UTC day or a neighbour. */
const assertLocalDayOfInstant = (dayKey: string, instant: string): void => {
  const distance = Math.abs(calendarDayNumber(dayKey) - calendarDayNumber(instant.slice(0, 10)));
  if (distance > 1) {
    throw new Error(`Activity day ${dayKey} is not a local day of ${instant}.`);
  }
};

const parseSessionCount = (value: unknown): number => {
  if (!(Number.isSafeInteger(value) && Number(value) >= 0)) {
    throw new Error('Invalid activity session count.');
  }
  return Number(value);
};

/**
 * Lays per-day session counts onto the window ending on `to`, the local day of `generatedAt`: a day
 * without sessions is a zero. Counts may cover more days than the window (a reader widens its instant
 * range to absorb a clock difference); only the window's days are answered.
 */
export const buildReportActivityRange = (input: {
  readonly generatedAt: string;
  readonly revision: string;
  readonly sessionsByDay: ReadonlyMap<string, number>;
  readonly to: string;
}): ReportActivityRange => {
  const generatedAt = parseCanonicalInstant(input.generatedAt, 'activity range generated timestamp');
  assertLocalDayOfInstant(input.to, generatedAt);
  const window = reportActivityWindow(input.to);
  return {
    days: window.dates.map((date) => ({ date, sessions: parseSessionCount(input.sessionsByDay.get(date) ?? 0) })),
    from: window.from,
    generatedAt,
    revision: parseServedRevision(input.revision, 'activity range revision'),
    to: window.to,
  };
};

const assertExactKeys = (record: Record<string, unknown>, keys: readonly string[], label: string): void => {
  const actual = Object.keys(record);
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key))) {
    throw new Error(`Invalid ${label}.`);
  }
};

const parseActivityDay = (value: unknown, expectedDate: string): ReportActivityDay => {
  if (!isRecord(value)) {
    throw new Error('Invalid activity day.');
  }
  assertExactKeys(value, ['date', 'sessions'], 'activity day');
  if (value.date !== expectedDate) {
    throw new Error('Activity days must be consecutive, oldest first.');
  }
  return { date: expectedDate, sessions: parseSessionCount(value.sessions) };
};

/**
 * Validates the wire shape without recomputing local days: the browser's time zone may differ from
 * the server's, so the window is checked as consecutive calendar days ending on `to`, and `to` only
 * as a possible local day of `generatedAt`.
 */
export const parseReportActivityRange = (value: unknown): ReportActivityRange => {
  if (!isRecord(value)) {
    throw new Error('Invalid activity range.');
  }
  assertExactKeys(value, ['days', 'from', 'generatedAt', 'revision', 'to'], 'activity range');
  if (
    typeof value.from !== 'string' ||
    typeof value.to !== 'string' ||
    !Array.isArray(value.days) ||
    value.days.length !== REPORT_ACTIVITY_RANGE_DAYS
  ) {
    throw new Error('Invalid activity range.');
  }
  const from = value.from;
  if (shiftDayKey(from, REPORT_ACTIVITY_RANGE_DAYS - 1) !== value.to) {
    throw new Error('Invalid activity range window.');
  }
  const generatedAt = parseCanonicalInstant(value.generatedAt, 'activity range generated timestamp');
  assertLocalDayOfInstant(value.to, generatedAt);
  return {
    days: value.days.map((day: unknown, index) => parseActivityDay(day, shiftDayKey(from, index))),
    from,
    generatedAt,
    revision: parseServedRevision(value.revision, 'activity range revision'),
    to: value.to,
  };
};
