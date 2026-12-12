import { isRecord } from '@ai-usage/report-core/datasets';
import { type FocusedTimelineDimension, isFocusedTimelineDimension } from '@ai-usage/report-core/focused-report-query';
import {
  fieldValues,
  isLocalTimeHour,
  isLocalTimeWeekday,
  isSessionOrigin,
  type LocalTimeCell,
  type SessionFieldFilters,
  type SessionOrigin,
  sessionOrigins,
} from '@ai-usage/report-core/session-query';
import { type DateRangeMode, parseLocalDate } from '../date-range';
import {
  isSearchableColumnDiffId,
  isSessionColumnId,
  isSessionColumnVisibilityBase,
  type SearchableColumnDiffId,
  type SessionColumnId,
  type SessionColumnVisibilityBase,
} from '../session/session-table-schema';
import type { TableSortingState } from '../table/state';

export const fieldFilterKeys = ['campaign', 'provider', 'model', 'project'] as const;
export type FieldFilterKey = (typeof fieldFilterKeys)[number];
export type FieldFilters = SessionFieldFilters;

export const toggleExactFieldFilter = (filters: FieldFilters, key: FieldFilterKey, value: string): FieldFilters => {
  const next = { ...filters };
  const active = fieldValues(next[key]);
  const values = active.includes(value) ? active.filter((entry) => entry !== value) : [...active, value];
  if (values.length === 0) {
    delete next[key];
    return next;
  }
  next[key] = values.length === 1 ? values[0]! : values;
  return next;
};

export const dashboardTabs = [
  'overview',
  'sessions',
  'models',
  'harness-providers',
  'providers',
  'harnesses',
  'projects',
] as const;
export type DashboardTab = (typeof dashboardTabs)[number];

// Keep legacy URL values valid while projecting them onto canonical visual destinations.
// A parsed legacy value remains untouched until the user explicitly selects another tab.
export const breakdownTabs = ['models', 'harness-providers', 'projects'] as const;
export type BreakdownTab = (typeof breakdownTabs)[number];
const legacyBreakdownTabs = ['providers', 'harnesses'] as const;
type LegacyBreakdownTab = (typeof legacyBreakdownTabs)[number];
type DashboardBreakdownTab = BreakdownTab | LegacyBreakdownTab;

export const breakdownSorts = ['value', 'tokens', 'sessions'] as const;
export type BreakdownSort = (typeof breakdownSorts)[number];

export const primaryDashboardTabs = ['overview', 'sessions', 'breakdown'] as const;
export type PrimaryDashboardTab = (typeof primaryDashboardTabs)[number];

const canonicalBreakdownTabSet = new Set<DashboardTab>(breakdownTabs);
const breakdownTabSet = new Set<DashboardTab>([...breakdownTabs, ...legacyBreakdownTabs]);

const isCanonicalBreakdownTab = (tab: DashboardTab): tab is BreakdownTab => canonicalBreakdownTabSet.has(tab);
export const isBreakdownTab = (tab: DashboardTab): tab is DashboardBreakdownTab => breakdownTabSet.has(tab);

export const primaryDashboardTabFor = (tab: DashboardTab): PrimaryDashboardTab =>
  isBreakdownTab(tab) ? 'breakdown' : tab;

export const breakdownTabFor = (tab: DashboardTab): BreakdownTab => {
  if (tab === 'harnesses' || tab === 'providers') {
    return 'harness-providers';
  }
  return isCanonicalBreakdownTab(tab) ? tab : 'models';
};

type ReportSort = 'date' | 'tokens' | 'cost';

export interface DashboardSort {
  desc: boolean;
  id: SessionColumnId;
}

export interface DashboardDateRangeSearch {
  from?: string;
  mode: DateRangeMode;
  to?: string;
}

/** `7d` | `today` | `all` | `90d` | `30d` | `custom` | `<from>..<to>` with either bound optional. */
export const serializeDashboardDateRange = (range: DashboardDateRangeSearch): string => {
  if (range.mode !== 'custom') {
    return range.mode;
  }
  if (range.from === undefined && range.to === undefined) {
    return 'custom';
  }
  return `${range.from ?? ''}..${range.to ?? ''}`;
};

export const defaultDashboardDateRangeMode = '30d' as const;
export const defaultDashboardOrigins = [] as const satisfies readonly SessionOrigin[];

const DASHBOARD_TIME_CELL_PATTERN = /^(MON|TUE|WED|THU|FRI|SAT|SUN)-(0[0-9]|1[0-9]|2[0-3])$/;
const DASHBOARD_RANGE_PATTERN = /^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/;
const dashboardTimeCellWeekdayCodes: readonly string[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

export const parseDashboardTimeCell = (value: unknown): LocalTimeCell | undefined => {
  if (typeof value !== 'string') {
    return;
  }
  const match = DASHBOARD_TIME_CELL_PATTERN.exec(value);
  const weekday = dashboardTimeCellWeekdayCodes.indexOf(match?.[1] ?? '');
  const hour = Number.parseInt(match?.[2] ?? '', 10);
  if (!(isLocalTimeWeekday(weekday) && isLocalTimeHour(hour))) {
    return;
  }
  return { hour, weekday };
};

export const serializeDashboardTimeCell = (cell: LocalTimeCell): string =>
  `${dashboardTimeCellWeekdayCodes[cell.weekday]}-${String(cell.hour).padStart(2, '0')}`;

export { localTimeCellLabel as dashboardTimeCellLabel } from '@ai-usage/report-core/session-query';

const sameOrigins = (left: readonly SessionOrigin[], right: readonly SessionOrigin[]): boolean =>
  left.length === right.length && left.every((origin, index) => origin === right[index]);

export const isDefaultDashboardOriginSelection = (origins: readonly SessionOrigin[]): boolean =>
  sameOrigins(origins, defaultDashboardOrigins);

export interface DashboardSearch {
  breakdownSort: BreakdownSort;
  cols: SearchableColumnDiffId[];
  colsBase: SessionColumnVisibilityBase;
  filters: FieldFilters;
  group?: FocusedTimelineDimension[];
  harness: string[];
  machine: string[];
  origin: SessionOrigin[];
  q: string;
  range: DashboardDateRangeSearch;
  sort: DashboardSort;
  tab: DashboardTab;
  timeCell?: string;
}

export const dashboardSearchUrlValues = (search: DashboardSearch): Record<string, unknown> => ({
  ...search,
  range: serializeDashboardDateRange(search.range),
});

export const withoutDashboardTimeCell = (search: DashboardSearch): DashboardSearch => {
  const { timeCell: _timeCell, ...rest } = search;
  return rest;
};

export const hasActiveDashboardFilters = (search: DashboardSearch): boolean =>
  search.range.mode !== defaultDashboardDateRangeMode || hasDashboardCriteria(search);

export const hasDashboardCriteria = (search: DashboardSearch): boolean =>
  search.q !== '' ||
  search.harness.length > 0 ||
  search.machine.length > 0 ||
  !isDefaultDashboardOriginSelection(search.origin) ||
  Object.keys(search.filters).length > 0 ||
  search.timeCell !== undefined;

const breakdownSortSet = new Set<string>(breakdownSorts);
const dateRangeModes: DateRangeMode[] = ['all', 'today', '7d', '30d', '90d', 'custom'];
const dateRangeModeSet = new Set<string>(dateRangeModes);
const fieldFilterKeySet = new Set<string>(fieldFilterKeys);
const dashboardTabSet = new Set<string>(dashboardTabs);

const cleanString = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

const validDateInput = (value: unknown) => {
  if (typeof value !== 'string') {
    return;
  }
  return parseLocalDate(value) ? value : undefined;
};

const uniqueValidStrings = <T extends string>(values: unknown, isValid: (value: unknown) => value is T): T[] => {
  if (!Array.isArray(values)) {
    return [];
  }
  const next: T[] = [];
  const seen = new Set<T>();
  for (const value of values) {
    if (!isValid(value) || seen.has(value)) {
      continue;
    }
    next.push(value);
    seen.add(value);
  }

  return next;
};

export const isDashboardTab = (value: unknown): value is DashboardTab =>
  typeof value === 'string' && dashboardTabSet.has(value);

export const isBreakdownSort = (value: unknown): value is BreakdownSort =>
  typeof value === 'string' && breakdownSortSet.has(value);

export const defaultDashboardSortFor = (sort: ReportSort): DashboardSort => ({
  id: sort === 'tokens' ? 'fresh' : sort,
  desc: true,
});

export const dashboardSearchDefaultsFor = (sort: ReportSort): DashboardSearch => ({
  breakdownSort: 'value',
  cols: [],
  colsBase: 'auto',
  filters: {},
  harness: [],
  machine: [],
  origin: [...defaultDashboardOrigins],
  q: '',
  range: { mode: defaultDashboardDateRangeMode },
  sort: defaultDashboardSortFor(sort),
  tab: 'overview',
});

// Accepts an array (current shape) or a bare string (legacy single-value URLs).
// Drops the old 'all' sentinel so stale links migrate cleanly to "no filter".
const parseStringArray = (value: unknown): string[] => {
  const raw = (() => {
    if (Array.isArray(value)) {
      return value;
    }
    if (value == null) {
      return [];
    }
    return [value];
  })();
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    const cleaned = cleanString(entry);
    if (cleaned && cleaned !== 'all' && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
};

const parseOrigins = (value: unknown, fallback: SessionOrigin[]): SessionOrigin[] => {
  if (value === undefined) {
    return [...fallback];
  }
  const raw = Array.isArray(value) ? value : [value];
  const parsed = sessionOrigins.filter((origin) =>
    raw.some((candidate) => isSessionOrigin(candidate) && candidate === origin),
  );
  if (parsed.length === sessionOrigins.length) {
    return [];
  }
  return parsed.length > 0 || raw.length === 0 ? parsed : [...fallback];
};

const parseFilters = (value: unknown): FieldFilters => {
  if (!isRecord(value)) {
    return {};
  }
  const filters: FieldFilters = {};
  for (const [key, rawFilter] of Object.entries(value)) {
    if (!fieldFilterKeySet.has(key)) {
      continue;
    }
    if (Array.isArray(rawFilter)) {
      const values = [...new Set(rawFilter.map(cleanString).filter(Boolean))];
      if (values.length > 0) {
        filters[key as FieldFilterKey] = values.length === 1 ? values[0]! : values;
      }
      continue;
    }
    const filter = cleanString(rawFilter);
    if (filter) {
      filters[key as FieldFilterKey] = filter;
    }
  }
  return filters;
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const parseRange = (value: unknown, fallback: DashboardDateRangeSearch): DashboardDateRangeSearch => {
  if (typeof value === 'string') {
    if (dateRangeModeSet.has(value)) {
      return { mode: value as DateRangeMode };
    }
    const match = DASHBOARD_RANGE_PATTERN.exec(value);
    if (match && (match[1] || match[2])) {
      return parseRange(
        {
          ...(match[1] ? { from: match[1] } : {}),
          mode: 'custom',
          ...(match[2] ? { to: match[2] } : {}),
        },
        fallback,
      );
    }
    return fallback;
  }
  if (!isRecord(value)) {
    return fallback;
  }

  const mode =
    typeof value.mode === 'string' && dateRangeModeSet.has(value.mode) ? (value.mode as DateRangeMode) : fallback.mode;
  if (mode !== 'custom') {
    return { mode };
  }

  const from = validDateInput(value.from);
  const to = validDateInput(value.to);
  const hasInvalidBound =
    (value.from !== undefined && from === undefined) || (value.to !== undefined && to === undefined);
  const fromDate = from ? parseLocalDate(from) : null;
  const toDate = to ? parseLocalDate(to) : null;
  if (hasInvalidBound || (fromDate && toDate && fromDate > toDate)) {
    return fallback;
  }
  return {
    mode,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
};

const parseSort = (value: unknown, fallback: DashboardSort): DashboardSort => {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!(isRecord(candidate) && isSessionColumnId(candidate.id))) {
    return fallback;
  }
  return {
    id: candidate.id,
    desc: typeof candidate.desc === 'boolean' ? candidate.desc : fallback.desc,
  };
};

export const validateDashboardSearch = (
  search: Record<string, unknown>,
  defaults: DashboardSearch,
): DashboardSearch => {
  const q = cleanString(search.q);
  const group = uniqueValidStrings(search.group, isFocusedTimelineDimension).slice(0, 2);
  const cols = uniqueValidStrings(search.cols, isSearchableColumnDiffId);
  const colsBase = isSessionColumnVisibilityBase(search.colsBase) ? search.colsBase : defaults.colsBase;
  const timeCell = parseDashboardTimeCell(search.timeCell);
  // Keep retired bookmarks in the default breakdown, not an unrelated destination.
  const tab = search.tab === 'cursor-ai' ? 'models' : search.tab;

  return {
    breakdownSort: isBreakdownSort(search.breakdownSort) ? search.breakdownSort : defaults.breakdownSort,
    cols,
    colsBase,
    ...(group.length ? { group } : {}),
    filters: parseFilters(search.filters),
    harness: parseStringArray(search.harness),
    machine: parseStringArray(search.machine),
    origin: parseOrigins(search.origin, defaults.origin),
    q,
    range: parseRange(search.range, defaults.range),
    sort: parseSort(search.sort, defaults.sort),
    ...(timeCell === undefined ? {} : { timeCell: serializeDashboardTimeCell(timeCell) }),
    tab: isDashboardTab(tab) ? tab : defaults.tab,
  };
};

export const sortingStateFromSearch = (sort: DashboardSort): TableSortingState => [sort];
