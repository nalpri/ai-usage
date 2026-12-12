import * as Schema from 'effect/Schema';
import { parseCanonicalInstant } from './canonical-instant';
import { isRecord } from './datasets';
import { isServedRevision, parseServedRevision } from './served-revision';
import { parseSessionQueryRequest, SessionQueryFiltersSchema } from './session-query';
import { sessionOrigins } from './types';

/** The longest window one read answers (five years): a longer period keeps its most recent days. */
export const REPORT_ACTIVITY_RANGE_MAX_DAYS = 1830;

const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const RANGE_DAYS_PATTERN = /^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/u;
const MILLISECONDS_PER_DAY = 86_400_000;
const MILLISECONDS_PER_MINUTE = 60_000;
const HOURS_PER_DAY = 24;
const ROLLING_PERIOD_DAYS: Readonly<Record<string, number>> = { '7d': 7, '30d': 30, '90d': 90 };

/** Sessions counted in one local hour: `[day, hour, sessions]`, the day as an index from the window's first day. */
export type ReportActivityCell = readonly [day: number, hour: number, sessions: number];

/** The latest session counted: its cell, and how many minutes before `generatedAt` it was active. */
export interface ReportActivityLatest {
  readonly day: number;
  readonly hour: number;
  readonly minutesAgo: number;
}

/**
 * Sessions per local day and hour over the local days `from`..`to` of one selection, as sparse cells
 * (only hours with sessions, ordered by day then hour). Bounded: at most
 * `REPORT_ACTIVITY_RANGE_MAX_DAYS` days, so at most 24 cells per day of them.
 */
export interface ReportActivityRange {
  readonly cells: readonly ReportActivityCell[];
  readonly from: string;
  readonly generatedAt: string;
  /** Instants of the 25 local hour boundaries on a single-day axis, including the next midnight. */
  readonly hourBoundaries?: readonly number[];
  readonly latest: ReportActivityLatest | null;
  readonly revision: string;
  readonly to: string;
}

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

const isCalendarDay = (dayKey: string): boolean => {
  try {
    calendarDayNumber(dayKey);
    return true;
  } catch {
    return false;
  }
};

/** Calendar arithmetic on day keys: no time zone takes part, so a DST change cannot skip or repeat a day. */
const shiftDayKey = (dayKey: string, days: number): string =>
  new Date((calendarDayNumber(dayKey) + days) * MILLISECONDS_PER_DAY).toISOString().slice(0, 10);

/**
 * The dashboard's range in its URL form (ADR 0019): `today`, `7d`, `30d`, `90d`, `all`, `custom`, or
 * `<from>..<to>` in calendar days with either bound optional.
 */
const isActivityRangeForm = (range: string): boolean => {
  if (range === 'today' || range === 'all' || range === 'custom' || range in ROLLING_PERIOD_DAYS) {
    return true;
  }
  const match = RANGE_DAYS_PATTERN.exec(range);
  return match !== null && [match[1], match[2]].every((day) => day === undefined || isCalendarDay(day));
};

/**
 * The app-wide selection the activity range answers: the period in its URL form and the harness,
 * machine and origin filters, with the meaning the focused report queries give them (an empty list
 * filters nothing; a session without an origin is never excluded, ADR 0017).
 */
export const ReportActivitySelectionSchema = Schema.Struct({
  revision: Schema.optionalKey(Schema.declare((value: unknown): value is string => isServedRevision(value))),
  fields: Schema.optionalKey(SessionQueryFiltersSchema.fields.fields),
  query: Schema.optionalKey(SessionQueryFiltersSchema.fields.query),
  localTimeCell: SessionQueryFiltersSchema.fields.localTimeCell,
  harness: SessionQueryFiltersSchema.fields.harness,
  machine: SessionQueryFiltersSchema.fields.machine,
  origin: Schema.Array(Schema.Literals(sessionOrigins)).check(Schema.isMaxLength(sessionOrigins.length)),
  range: Schema.String.check(Schema.makeFilter(isActivityRangeForm, { expected: 'a dashboard range in its URL form' })),
});

export type ReportActivitySelection = typeof ReportActivitySelectionSchema.Type;

// As in the report, rolling presets cover the whole first calendar day.
// buildReportActivityRange clips cells after grouping them on the local clock.
export const activitySessionScope = (selection: ReportActivitySelection, revision: string) => {
  const { range: _period, revision: _revision, ...filters } = selection;
  const request = parseSessionQueryRequest({
    revision,
    cursor: null,
    pageSize: 1,
    sort: [{ id: 'date', desc: true }],
    filters: { fields: {}, query: '', ...filters },
    range: { from: null, to: null },
  });
  return { filters: request.filters, range: request.range, revision };
};

const decodeReportActivitySelection = Schema.decodeUnknownSync(ReportActivitySelectionSchema);

/** Validates a selection at a boundary that did not go through the contract; throws on an invalid one. */
export const parseReportActivitySelection = (value: unknown): ReportActivitySelection =>
  decodeReportActivitySelection(value);

/** The selection of an address that names none: the dashboard's default period, nothing filtered. */
export const defaultReportActivitySelection: ReportActivitySelection = {
  harness: [],
  machine: [],
  origin: [],
  range: '30d',
};

/** The local days a period names; a null bound is open (the first activity day, or the report's day). */
export interface ReportActivityPeriodDays {
  readonly from: string | null;
  readonly to: string | null;
  /** The local day of the report's `generatedAt`. */
  readonly today: string;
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

/**
 * The local days a range form names at `generatedAt`, with the report periods' arithmetic (ADR 0019):
 * `today` is the report's own day; a rolling period opens on the local day of the instant that many
 * days before `generatedAt` and stays open at its end; `all` and `custom` bound nothing. The caller
 * names local days with the clock that groups its counts (SQLite `localtime` for the store).
 */
export const reportActivityPeriodDays = (
  range: string,
  generatedAt: number,
  localDayOf: (time: number) => string,
): ReportActivityPeriodDays => {
  if (!isActivityRangeForm(range)) {
    throw new Error('Invalid activity range form.');
  }
  const today = localDayOf(generatedAt);
  if (range === 'today') {
    return { from: today, to: today, today };
  }
  const rolling = ROLLING_PERIOD_DAYS[range];
  if (rolling !== undefined) {
    return { from: localDayOf(generatedAt - rolling * MILLISECONDS_PER_DAY), to: null, today };
  }
  const match = RANGE_DAYS_PATTERN.exec(range);
  return { from: match?.[1] ?? null, to: match?.[2] ?? null, today };
};

/** Sessions of one local hour as a reader counted them, with the latest activity instant among them. */
export interface ReportActivityHour {
  readonly day: string;
  readonly hour: number;
  readonly latest: number;
  readonly sessions: number;
}

// Use the same clock as the producer of the grid. A skipped hour has equal
// boundaries, and both occurrences of a repeated hour belong to one bin.
const localHourBoundaries = (day: string): number[] => {
  const midnight = new Date(`${day}T00:00:00`);
  return Array.from({ length: HOURS_PER_DAY + 1 }, (_, hour) => {
    const instant = new Date(midnight);
    return instant.setHours(hour, 0, 0, 0);
  });
};

const parseCount = (value: unknown, minimum: number, label: string): number => {
  if (!(Number.isSafeInteger(value) && Number(value) >= minimum)) {
    throw new Error(`Invalid activity ${label}.`);
  }
  return Number(value);
};

const parseHourOfDay = (value: unknown): number => {
  const hour = parseCount(value, 0, 'hour');
  if (hour >= HOURS_PER_DAY) {
    throw new Error('Invalid activity hour.');
  }
  return hour;
};

const withinPeriod = (day: string, period: ReportActivityPeriodDays): boolean =>
  (period.from === null || day >= period.from) && (period.to === null || day <= period.to);

/** The window a period covers: open bounds end at the activity it holds, and never before the report's day. */
const activityWindow = (
  period: ReportActivityPeriodDays,
  days: readonly string[],
): { readonly from: string; readonly to: string } => {
  const active = days.filter((day) => withinPeriod(day, period)).sort();
  const lastActive = active.at(-1);
  const openEnd = lastActive !== undefined && lastActive > period.today ? lastActive : period.today;
  const to = period.to ?? openEnd;
  const first = period.from ?? active[0] ?? to;
  const from = first > to ? to : first;
  const oldest = shiftDayKey(to, 1 - REPORT_ACTIVITY_RANGE_MAX_DAYS);
  return { from: from < oldest ? oldest : from, to };
};

/**
 * Lays hourly session counts onto the window of a period: sparse cells, ordered by day then hour.
 * Counts may cover more days than the period (a reader widens its instant range to absorb a clock
 * difference); only the period's days inside the window are answered, and the latest session is the
 * latest among them. A period that holds no day up to the report's day (it starts later, or its bounds
 * are reversed) answers an empty window on that day.
 */
export const buildReportActivityRange = (input: {
  readonly generatedAt: string;
  readonly hours: readonly ReportActivityHour[];
  readonly period: ReportActivityPeriodDays;
  readonly revision: string;
}): ReportActivityRange => {
  const generatedAt = parseCanonicalInstant(input.generatedAt, 'activity range generated timestamp');
  const window = activityWindow(
    input.period,
    input.hours.map(({ day }) => day),
  );
  const origin = calendarDayNumber(window.from);
  const sessionsByCell = new Map<number, number>();
  let latest: ReportActivityHour | undefined;
  for (const entry of input.hours) {
    if (!withinPeriod(entry.day, input.period) || entry.day < window.from || entry.day > window.to) {
      continue;
    }
    const sessions = parseCount(entry.sessions, 1, 'session count');
    const cell = (calendarDayNumber(entry.day) - origin) * HOURS_PER_DAY + parseHourOfDay(entry.hour);
    sessionsByCell.set(cell, (sessionsByCell.get(cell) ?? 0) + sessions);
    if (!Number.isFinite(entry.latest)) {
      throw new Error('Invalid activity instant.');
    }
    if (latest === undefined || entry.latest > latest.latest) {
      latest = entry;
    }
  }
  return {
    cells: [...sessionsByCell]
      .sort(([left], [right]) => left - right)
      .map(([cell, sessions]) => [Math.floor(cell / HOURS_PER_DAY), cell % HOURS_PER_DAY, sessions]),
    from: window.from,
    generatedAt,
    ...(window.from === window.to ? { hourBoundaries: localHourBoundaries(window.from) } : {}),
    latest:
      latest === undefined
        ? null
        : {
            day: calendarDayNumber(latest.day) - origin,
            hour: latest.hour,
            minutesAgo: Math.max(0, Math.round((Date.parse(generatedAt) - latest.latest) / MILLISECONDS_PER_MINUTE)),
          },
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

const parseDayIndex = (value: unknown, dayCount: number): number => {
  const day = parseCount(value, 0, 'day');
  if (day >= dayCount) {
    throw new Error('Activity day outside its window.');
  }
  return day;
};

const parseActivityCells = (value: unknown, dayCount: number): ReportActivityCell[] => {
  if (!Array.isArray(value) || value.length > dayCount * HOURS_PER_DAY) {
    throw new Error('Invalid activity cells.');
  }
  let previous = -1;
  return value.map((cell: unknown): ReportActivityCell => {
    if (!Array.isArray(cell) || cell.length !== 3) {
      throw new Error('Invalid activity cell.');
    }
    const day = parseDayIndex(cell[0], dayCount);
    const hour = parseHourOfDay(cell[1]);
    const position = day * HOURS_PER_DAY + hour;
    if (position <= previous) {
      throw new Error('Activity cells must be ordered by day then hour, each hour once.');
    }
    previous = position;
    return [day, hour, parseCount(cell[2], 1, 'session count')];
  });
};

const parseHourBoundaries = (value: unknown, day: string): number[] => {
  if (!Array.isArray(value) || value.length !== HOURS_PER_DAY + 1) {
    throw new Error('Invalid activity hour boundaries.');
  }
  const start = Date.parse(day);
  let previous = start - MILLISECONDS_PER_DAY;
  return value.map((instant: unknown, index) => {
    const nominal = start + index * (MILLISECONDS_PER_DAY / HOURS_PER_DAY);
    if (
      typeof instant !== 'number' ||
      !Number.isSafeInteger(instant) ||
      instant < previous ||
      Math.abs(instant - nominal) > MILLISECONDS_PER_DAY
    ) {
      throw new Error('Invalid activity hour boundary.');
    }
    previous = instant;
    return instant;
  });
};

const parseActivityLatest = (value: unknown, dayCount: number): ReportActivityLatest | null => {
  if (value === null) {
    return null;
  }
  if (!isRecord(value)) {
    throw new Error('Invalid latest activity.');
  }
  assertExactKeys(value, ['day', 'hour', 'minutesAgo'], 'latest activity');
  return {
    day: parseDayIndex(value.day, dayCount),
    hour: parseHourOfDay(value.hour),
    minutesAgo: parseCount(value.minutesAgo, 0, 'age'),
  };
};

/** The number of local days a range covers, both ends counted (ADR 0019). */
export const reportActivityDayCount = (range: Pick<ReportActivityRange, 'from' | 'to'>): number =>
  calendarDayNumber(range.to) - calendarDayNumber(range.from) + 1;

/**
 * Validates the wire shape without recomputing local days: the browser's time zone may differ from
 * the server's, so the window is checked as calendar days only (`from` no later than `to`, no longer
 * than the bound) and every cell as an hour inside it.
 */
export const parseReportActivityRange = (value: unknown): ReportActivityRange => {
  if (!isRecord(value)) {
    throw new Error('Invalid activity range.');
  }
  const keys = ['cells', 'from', 'generatedAt', 'latest', 'revision', 'to'];
  if (value.from === value.to) {
    keys.push('hourBoundaries');
  }
  assertExactKeys(value, keys, 'activity range');
  if (typeof value.from !== 'string' || typeof value.to !== 'string') {
    throw new Error('Invalid activity range.');
  }
  const dayCount = reportActivityDayCount({ from: value.from, to: value.to });
  if (dayCount < 1 || dayCount > REPORT_ACTIVITY_RANGE_MAX_DAYS) {
    throw new Error('Invalid activity range window.');
  }
  return {
    cells: parseActivityCells(value.cells, dayCount),
    ...(dayCount === 1 ? { hourBoundaries: parseHourBoundaries(value.hourBoundaries, value.from) } : {}),
    from: value.from,
    generatedAt: parseCanonicalInstant(value.generatedAt, 'activity range generated timestamp'),
    latest: parseActivityLatest(value.latest, dayCount),
    revision: parseServedRevision(value.revision, 'activity range revision'),
    to: value.to,
  };
};
