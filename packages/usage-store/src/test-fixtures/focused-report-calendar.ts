import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectFocusedOverview } from '@ai-usage/report-core/focused-report-query';
import type { SessionQueryRange } from '@ai-usage/report-core/session-query';
import { executeFocusedReportQuery, type FocusedReportQueryResult } from '../focused-report-query-sqlite';
import {
  openServedFixture,
  overviewRequest,
  publishFixture,
  row,
  supportFor,
} from '../focused-report-query-sqlite.test-fixture';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const iso = (time: number) => new Date(time).toISOString();

const calendarFields = (result: FocusedReportQueryResult) => {
  if (!('timeline' in result)) {
    throw new Error('Expected an Overview result');
  }
  const { summary, timeline } = result;
  return {
    sessionCount: summary.sessionCount,
    totalCost: summary.totalCost,
    timeline: timeline && { rangeTotals: timeline.rangeTotals },
  };
};

const projectDay = async (directory: string, day: string, nextDay: string, early: string, late: string) => {
  const start = Date.parse(`${day}T00:00:00`);
  const next = Date.parse(`${nextDay}T00:00:00`);
  const first = Date.parse(`${day}T${early}`);
  const second = Date.parse(`${day}T${late}`);

  // A distinct bit of the cost identifies each included row even when counts agree.
  const rows = [start - 1, start, first, second, next - 1, next].map((time, index) => {
    const activeDate = iso(time);
    return { ...row(`${day}-${index}`, 1, 2 ** index), activeDate, date: activeDate, endDate: activeDate };
  });
  const support = supportFor(rows.length, zone);
  const database = openServedFixture(await publishFixture(directory, rows, support, day), day);
  try {
    const project = (range: SessionQueryRange, query = '') => {
      const request = {
        ...overviewRequest,
        query: {
          filters: { ...overviewRequest.query.filters, query },
          range,
          revision: day,
        },
      };
      return {
        memory: calendarFields(projectFocusedOverview(rows, support, request)),
        sqlite: calendarFields(executeFocusedReportQuery(database, 'overview', request)),
      };
    };

    const from = iso(start);
    const to = iso(next - 1);
    return {
      day,
      hours: (next - start) / 3_600_000,
      hoursBetween: (second - first) / 3_600_000,
      full: project({ from, to }),
      open: project({ from, to: null }),
      partialStart: project({ from: iso(start + 1), to }),
      partialEnd: project({ from, to: iso(next - 2) }),
      empty: project({ from, to }, 'no matching session'),
    };
  } finally {
    database.close();
  }
};

if (import.meta.main) {
  using directory = mkdtempDisposableSync(path.join(tmpdir(), 'ai-usage-focused-days-'));
  const days = [
    await projectDay(directory.path, '2026-03-29', '2026-03-30', '01:30:00+01:00', '03:30:00+02:00'),
    await projectDay(directory.path, '2026-07-14', '2026-07-15', '02:30:00+02:00', '03:30:00+02:00'),
    await projectDay(directory.path, '2026-10-25', '2026-10-26', '02:30:00+02:00', '02:30:00+01:00'),
  ];
  console.log(JSON.stringify({ days, zone }));
}
