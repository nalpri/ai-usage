import { describe, expect, test } from 'bun:test';
import { sessionQueryFingerprint } from '@ai-usage/report-core/session-query';
import {
  type DashboardDateRangeSearch,
  dashboardSearchDefaultsFor,
} from '../../../foundation/dashboard/dashboard-search';
import { campaignsRequest } from '../../campaigns/campaigns-query';
import { reportRangeProjection } from '../range/report-range-model';
import { reportEmptyStateFor } from '../report-empty-state';
import { destinationFingerprint, INITIAL_REPORT_TIMELINE } from './report-destination';
import {
  initialReportTimelineFor,
  periodSearchedSummary,
  rangeSearchForQuery,
  reportDestinationForSearch,
} from './report-search';

describe('report destination URL projection', () => {
  for (const tab of ['overview', 'sessions', 'models', 'projects', 'harness-providers'] as const) {
    test(`keeps a bounded search through ${tab} navigation and exact revision selection`, () => {
      const generatedAt = '2026-06-11T12:00:00.000Z';
      for (const count of [256, 257, 300, 512]) {
        const search = { ...dashboardSearchDefaultsFor('date'), tab, q: 'İ'.repeat(count) };
        const { focused, sessions } = reportDestinationForSearch(search, generatedAt, INITIAL_REPORT_TIMELINE);
        if (!focused) {
          throw new Error('Expected a report destination');
        }
        expect(destinationFingerprint(focused)).toContain('focused-overview-v1:');
        expect(sessionQueryFingerprint({ ...sessions, cursor: null, revision: 'revision-1' })).toContain(
          'session-query-v1:',
        );
        expect(sessionQueryFingerprint(campaignsRequest(search, generatedAt, 'revision-1'))).toContain(
          'session-query-v1:',
        );
      }
    });
  }

  test('keeps preset hydration on the seeded timeline and resolves long custom periods automatically', () => {
    const generatedAt = '2026-06-11T12:00:00.000Z';
    for (const mode of ['30d', '7d', '90d', 'today', 'all'] as const) {
      expect(initialReportTimelineFor({ mode }, generatedAt)).toEqual(INITIAL_REPORT_TIMELINE);
    }
    expect(initialReportTimelineFor({ from: '2026-01-01', mode: 'custom', to: '2026-06-11' }, generatedAt)).toEqual({
      dimension: 'harness',
      granularity: 'week',
    });
  });

  test('projects one canonical search snapshot into exact focused and Sessions scopes', () => {
    const search = {
      ...dashboardSearchDefaultsFor('date'),
      filters: { project: 'ai-usage' },
      harness: ['codex'],
      q: 'migration',
      range: { from: '2026-08-01', mode: 'custom' as const, to: '2026-08-02' },
      tab: 'models' as const,
      timeCell: 'MON-09',
    };

    const destination = reportDestinationForSearch(search, '2026-08-02T12:00:00.000Z', {
      dimension: 'project',
      granularity: 'week',
    });

    expect(destination.focused).toEqual({
      kind: 'breakdown',
      query: {
        filters: {
          fields: { project: 'ai-usage' },
          harness: ['codex'],
          localTimeCell: { hour: 9, weekday: 0 },
          machine: [],
          origin: [],
          query: 'migration',
        },
        range: {
          from: new Date(2026, 7, 1).toISOString(),
          to: new Date(2026, 7, 2, 23, 59, 59, 999).toISOString(),
        },
      },
      timeline: { dimension: 'project', granularity: 'week' },
    });
    if (!destination.focused) {
      throw new Error('Expected a focused Breakdown destination');
    }
    expect(destination.sessions.filters).toEqual(destination.focused.query.filters);
    expect(destination.sessions.range).toEqual(destination.focused.query.range);
    expect(Object.hasOwn(destination.sessions, 'cursor')).toBe(false);
    expect(Object.hasOwn(destination.sessions, 'revision')).toBe(false);
  });

  test('keeps the timeline-only Overview acquisition while Sessions owns the visible destination', () => {
    const search = { ...dashboardSearchDefaultsFor('date'), tab: 'sessions' as const };
    const timeline = { dimension: 'harness' as const, granularity: 'day' as const };

    const generatedAt = new Date(2026, 7, 2, 12).toISOString();
    const destination = reportDestinationForSearch(search, generatedAt, timeline);

    expect(destination.focused).toEqual({
      kind: 'sessions',
      query: {
        filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
        range: { from: new Date(2026, 6, 3).toISOString(), to: null },
      },
      sessions: destination.sessions,
      timeline,
    });
  });
});

describe('the period a committed destination read', () => {
  test('states the same period as the search that produced the destination', () => {
    const generatedAt = '2026-08-12T12:00:00.000Z';
    const domain = { first: '2026-05-01', last: '2026-08-12' };
    const ranges = [
      { mode: '30d' as const },
      { mode: '7d' as const },
      { mode: 'today' as const },
      { mode: 'all' as const },
      { from: '2026-08-01', mode: 'custom' as const, to: '2026-08-02' },
      { from: '2026-07-01', mode: 'custom' as const },
      { mode: 'custom' as const, to: '2026-06-30' },
    ];
    for (const range of ranges) {
      const destination = reportDestinationForSearch(
        { ...dashboardSearchDefaultsFor('date'), range },
        generatedAt,
        INITIAL_REPORT_TIMELINE,
      );
      const read = destination.focused?.query.range;
      if (read === undefined) {
        throw new Error('A focused destination carries the range it reads');
      }
      expect(reportRangeProjection(rangeSearchForQuery(read), new Date(generatedAt), domain).summary).toBe(
        reportRangeProjection(range, new Date(generatedAt), domain).summary,
      );
    }
  });

  test('names the period a filtered-zero result searched, never a date its query did not ask for', () => {
    // Noon local time, so every calendar date below holds in any time zone.
    const generatedAt = new Date(2026, 7, 12, 12).toISOString();
    const recorded = { first: '2026-05-01', last: '2026-08-12' };
    const rows = [
      {
        control: { recorded: 'Jul 13 → Aug 12, 2026 · 31 days', unrecorded: 'Jul 13 → Aug 12, 2026 · 31 days' },
        kind: 'preset',
        range: { mode: '30d' as const },
        searched: 'Jul 13 → Aug 12, 2026 · 31 days',
      },
      {
        control: { recorded: 'Aug 1 → Aug 02, 2026 · 2 days', unrecorded: 'Aug 1 → Aug 02, 2026 · 2 days' },
        kind: 'custom range',
        range: { from: '2026-08-01', mode: 'custom' as const, to: '2026-08-02' },
        searched: 'Aug 1 → Aug 02, 2026 · 2 days',
      },
      {
        control: { recorded: 'May 1 → Jun 30, 2026 · 61 days', unrecorded: 'Until Jun 30, 2026' },
        kind: 'open start',
        range: { mode: 'custom' as const, to: '2026-06-30' },
        searched: 'Until Jun 30, 2026',
      },
      {
        control: { recorded: 'Jul 1 → Aug 12, 2026 · 43 days', unrecorded: 'Jul 1 → Aug 12, 2026 · 43 days' },
        kind: 'open end',
        range: { from: '2026-07-01', mode: 'custom' as const },
        searched: 'Jul 1 → Aug 12, 2026 · 43 days',
      },
      {
        control: { recorded: 'May 1 → Aug 12, 2026 · 104 days', unrecorded: 'All time' },
        kind: 'all time',
        range: { mode: 'all' as const },
        searched: 'All time',
      },
    ];
    const results = [
      { domain: recorded, key: 'recorded' as const },
      { domain: null, key: 'unrecorded' as const },
    ];
    const queryRangeFor = (range: DashboardDateRangeSearch) => {
      const focused = reportDestinationForSearch(
        { ...dashboardSearchDefaultsFor('date'), range },
        generatedAt,
        INITIAL_REPORT_TIMELINE,
      ).focused;
      if (focused === null) {
        throw new Error('A focused destination carries the range it reads');
      }
      return focused.query.range;
    };
    for (const row of rows) {
      for (const { domain, key } of results) {
        // The period control states the URL's selection over the result's recorded dates; on an
        // unbounded start with no recorded date it names no start date.
        expect(reportRangeProjection(row.range, new Date(generatedAt), domain).summary, `${row.kind}, ${key}`).toBe(
          row.control[key],
        );
      }
      // The title names the period from the result's own query alone: no recorded date reaches it.
      expect(
        reportEmptyStateFor({
          matchingSessionCount: 0,
          periodSummary: periodSearchedSummary(queryRangeFor(row.range), generatedAt),
          totalSessionCount: 4,
        })?.title,
        row.kind,
      ).toBe(`No sessions match these filters · ${row.searched}`);
    }
  });
});
