import type { FocusedOverviewRequest, FocusedReportQueryScope } from '@ai-usage/report-core/focused-report-query';
import {
  isSessionSortField,
  parseSessionQueryRequest,
  type SessionQueryRequest,
} from '@ai-usage/report-core/session-query';
import {
  type DashboardDateRangeSearch,
  type DashboardSearch,
  parseDashboardTimeCell,
  primaryDashboardTabFor,
  sortingStateFromSearch,
} from '../../../foundation/dashboard/dashboard-search';
import { toDateInputValue } from '../../../foundation/date-range';
import { rangeBounds, reportRangeProjection, resolveTimelineGranularity } from '../range/report-range-model';
import {
  type FocusedQuerySnapshot,
  type FocusedReportDestination,
  INITIAL_REPORT_TIMELINE,
} from './report-destination';

export type SessionQueryScopeSnapshot = Omit<SessionQueryRequest, 'cursor' | 'revision'>;

export interface ReportDestinationSnapshot {
  readonly focused: FocusedReportDestination | null;
  readonly sessions: SessionQueryScopeSnapshot;
}

export const SERVED_SESSION_PAGE_SIZE = 200;

export const initialReportTimelineFor = (
  range: DashboardDateRangeSearch,
  generatedAt: string,
): FocusedOverviewRequest['timeline'] => ({
  dimension: INITIAL_REPORT_TIMELINE.dimension,
  granularity: resolveTimelineGranularity('auto', reportRangeProjection(range, new Date(generatedAt), null).dayCount),
});

const canonicalDate = (value: Date | null): string | null => {
  if (value === null) {
    return null;
  }
  const time = value.getTime();
  if (!Number.isFinite(time)) {
    throw new Error('Session query date bounds must be valid dates');
  }
  return new Date(time).toISOString();
};

/**
 * The period a destination's query reads, as a range search: the inverse of the bounds the search
 * projected into it. A committed result names its own period with it, not the one a newer, still
 * unanswered search asks for.
 */
export const rangeSearchForQuery = (range: FocusedQuerySnapshot['range']): DashboardDateRangeSearch => {
  if (range.from === null && range.to === null) {
    return { mode: 'all' };
  }
  return {
    mode: 'custom',
    ...(range.from === null ? {} : { from: toDateInputValue(new Date(range.from)) }),
    ...(range.to === null ? {} : { to: toDateInputValue(new Date(range.to)) }),
  };
};

/**
 * The period a result's own query searched, as an empty state names it: the query's dates, closed at
 * the result's generation instant when its end is open, and "All time" (or "Until <date>") when its
 * start is open. Recorded dates never stand in for a bound the query did not set. The live and the
 * synthetic destinations both name a filtered-zero result with it.
 */
export const periodSearchedSummary = (range: FocusedQuerySnapshot['range'], generatedAt: string): string =>
  reportRangeProjection(rangeSearchForQuery(range), new Date(generatedAt), null).summary;

export const scopesForSearch = (
  search: DashboardSearch,
  generatedAt: string,
): { readonly focused: FocusedQuerySnapshot; readonly sessions: SessionQueryScopeSnapshot } => {
  const bounds = rangeBounds(search.range, new Date(generatedAt));
  const localTimeCell = parseDashboardTimeCell(search.timeCell);
  const sort = sortingStateFromSearch(search.sort).map(({ desc, id }) => {
    if (!isSessionSortField(id)) {
      throw new Error(`Unsupported session sort field: ${id}`);
    }
    return { desc, id };
  });
  const validated = parseSessionQueryRequest({
    cursor: null,
    filters: {
      fields: search.filters,
      harness: search.harness,
      ...(localTimeCell === undefined ? {} : { localTimeCell }),
      machine: search.machine,
      origin: search.origin,
      query: search.q,
    },
    pageSize: SERVED_SESSION_PAGE_SIZE,
    range: { from: canonicalDate(bounds.from), to: canonicalDate(bounds.to) },
    revision: 'pending-revision',
    sort: sort.length > 0 ? sort : [{ desc: true, id: 'date' }],
  });
  const { cursor: _cursor, revision: _revision, ...sessions } = validated;
  const focused: FocusedQuerySnapshot = {
    filters: sessions.filters,
    range: sessions.range,
  };
  return { focused, sessions };
};

export const reportDestinationForSearch = (
  search: DashboardSearch,
  generatedAt: string,
  requestedTimeline: FocusedOverviewRequest['timeline'],
): ReportDestinationSnapshot => {
  const scopes = scopesForSearch(search, generatedAt);
  const timeline = { ...requestedTimeline, dimension: search.group?.[0] ?? requestedTimeline.dimension };
  const primary = primaryDashboardTabFor(search.tab);
  if (primary === 'sessions') {
    return {
      focused: { kind: 'sessions', query: scopes.focused, sessions: scopes.sessions, timeline },
      sessions: scopes.sessions,
    };
  }
  return {
    focused:
      primary === 'overview'
        ? { includeAdvanced: true, kind: 'overview', query: scopes.focused, timeline }
        : { kind: 'breakdown', query: scopes.focused, timeline },
    sessions: scopes.sessions,
  };
};

export const queryForDescriptor = (query: FocusedQuerySnapshot, revision: string): FocusedReportQueryScope => ({
  ...query,
  revision,
});
