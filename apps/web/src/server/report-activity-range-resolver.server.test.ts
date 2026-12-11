import { expect, test } from 'bun:test';
import {
  defaultReportActivitySelection,
  localDayKeyForTime,
  parseReportActivityRange,
  type ReportActivityRange,
  type ReportActivitySelection,
  reportActivityDayCount,
} from '@ai-usage/report-core/report-activity-range';
import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import { demoReportPayload } from '../lib/foundation/report-data';
import { resolveReportActivityRangeForServer } from './report-activity-range-resolver.server';

const unexpectedLiveLoad = () => Promise.reject(new Error('The live activity reader must stay isolated.'));
const selection = defaultReportActivitySelection;
const sessionCount = (range: ReportActivityRange): number =>
  range.cells.reduce((total, [, , sessions]) => total + sessions, 0);
const e2eRange = async (selected: ReportActivitySelection): Promise<ReportActivityRange> => {
  const result = await resolveReportActivityRangeForServer(selected, 'e2e', unexpectedLiveLoad);
  if (!result.ok) {
    throw new Error('Expected the e2e activity range.');
  }
  return result.range;
};

test('serves a deterministic e2e range anchored on the e2e payload without loading the live reader', async () => {
  let liveLoads = 0;
  const loadLive = () => {
    liveLoads += 1;
    return unexpectedLiveLoad();
  };

  const first = await resolveReportActivityRangeForServer(selection, 'e2e', loadLive);
  const second = await resolveReportActivityRangeForServer(selection, 'e2e', loadLive);

  expect(liveLoads).toBe(0);
  expect(first).toEqual(second);
  expect(first).not.toBe(second);
  if (!first.ok) {
    throw new Error('Expected the e2e activity range.');
  }
  expect(parseReportActivityRange(JSON.parse(JSON.stringify(first.range)))).toEqual(first.range);
  expect(first.range.generatedAt).toBe(demoReportPayload.generatedAt);
  expect(first.range.to).toBe(localDayKeyForTime(Date.parse(demoReportPayload.generatedAt)));
  expect(reportActivityDayCount(first.range)).toBe(31);
  const counted = sessionCount(first.range);
  expect(counted).toBeGreaterThan(0);
  expect(counted).toBeLessThanOrEqual(demoReportPayload.rows.length);
  expect(first.range.cells.length).toBeLessThan(31 * 24);
});

test('the e2e range follows the selection: a period and a harness filter change what it counts', async () => {
  const everything = await e2eRange({ ...selection, range: 'all' });
  const month = await e2eRange(selection);
  const week = await e2eRange({ ...selection, range: '7d' });
  const harness = demoReportPayload.rows[0]?.harness ?? '';
  const oneHarness = await e2eRange({ ...selection, harness: [harness], range: 'all' });
  const none = await e2eRange({ ...selection, harness: ['No such harness'], range: 'all' });

  expect(sessionCount(everything)).toBe(demoReportPayload.rows.length);
  expect(reportActivityDayCount(week)).toBe(8);
  expect(sessionCount(week)).toBeLessThanOrEqual(sessionCount(month));
  expect(sessionCount(month)).toBeLessThanOrEqual(sessionCount(everything));
  expect(sessionCount(oneHarness)).toBe(demoReportPayload.rows.filter((row) => row.harness === harness).length);
  expect(sessionCount(oneHarness)).toBeLessThan(sessionCount(everything));
  expect(none).toMatchObject({ cells: [], latest: null });
});

test('rejects demo activity reads with the demo 404 before loading the live reader', async () => {
  let liveLoads = 0;

  await expect(
    resolveReportActivityRangeForServer(selection, 'demo', () => {
      liveLoads += 1;
      return unexpectedLiveLoad();
    }),
  ).rejects.toBeInstanceOf(Response);
  expect(liveLoads).toBe(0);
});

test('delegates live reads to the query-only reader and forwards its signal and answer', async () => {
  const unavailable: ReportActivityRangeResult = {
    error: { message: 'Report data is unavailable.', reason: 'no-publication', tag: 'RevisionUnavailable' },
    ok: false,
  };
  const controller = new AbortController();
  const week: ReportActivitySelection = { ...selection, range: '7d' };
  let received: AbortSignal | undefined;
  let asked: ReportActivitySelection | undefined;

  const result = await resolveReportActivityRangeForServer(
    week,
    'live',
    () =>
      Promise.resolve((selected, options) => {
        asked = selected;
        received = options?.signal;
        return Promise.resolve(unavailable);
      }),
    { signal: controller.signal },
  );

  expect(result).toBe(unavailable);
  expect(asked).toBe(week);
  expect(received).toBe(controller.signal);
});

test('refuses an already cancelled read before choosing a source', async () => {
  const controller = new AbortController();
  controller.abort();

  await expect(
    resolveReportActivityRangeForServer(selection, 'e2e', unexpectedLiveLoad, { signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
