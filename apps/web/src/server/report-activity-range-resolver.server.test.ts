import { expect, test } from 'bun:test';
import { localDayKeyForTime, parseReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import { demoReportPayload } from '../lib/foundation/report-data';
import { resolveReportActivityRangeForServer } from './report-activity-range-resolver.server';

const unexpectedLiveLoad = () => Promise.reject(new Error('The live activity reader must stay isolated.'));

test('serves a deterministic e2e range anchored on the e2e payload without loading the live reader', async () => {
  let liveLoads = 0;
  const loadLive = () => {
    liveLoads += 1;
    return unexpectedLiveLoad();
  };

  const first = await resolveReportActivityRangeForServer('e2e', loadLive);
  const second = await resolveReportActivityRangeForServer('e2e', loadLive);

  expect(liveLoads).toBe(0);
  expect(first).toEqual(second);
  expect(first).not.toBe(second);
  if (!first.ok) {
    throw new Error('Expected the e2e activity range.');
  }
  expect(parseReportActivityRange(JSON.parse(JSON.stringify(first.range)))).toEqual(first.range);
  expect(first.range.generatedAt).toBe(demoReportPayload.generatedAt);
  expect(first.range.to).toBe(localDayKeyForTime(Date.parse(demoReportPayload.generatedAt)));
  expect(first.range.days).toHaveLength(30);
  const counted = first.range.days.reduce((total, { sessions }) => total + sessions, 0);
  expect(counted).toBeGreaterThan(0);
  expect(counted).toBeLessThanOrEqual(demoReportPayload.rows.length);
  expect(first.range.days.some(({ sessions }) => sessions === 0)).toBe(true);
});

test('rejects demo activity reads with the demo 404 before loading the live reader', async () => {
  let liveLoads = 0;

  await expect(
    resolveReportActivityRangeForServer('demo', () => {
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
  let received: AbortSignal | undefined;

  const result = await resolveReportActivityRangeForServer(
    'live',
    () =>
      Promise.resolve((options) => {
        received = options?.signal;
        return Promise.resolve(unavailable);
      }),
    { signal: controller.signal },
  );

  expect(result).toBe(unavailable);
  expect(received).toBe(controller.signal);
});

test('refuses an already cancelled read before choosing a source', async () => {
  const controller = new AbortController();
  controller.abort();

  await expect(
    resolveReportActivityRangeForServer('e2e', unexpectedLiveLoad, { signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
