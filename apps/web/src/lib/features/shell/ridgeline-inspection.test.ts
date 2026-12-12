import { expect, test } from 'bun:test';
import type { ReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import { inspectionScale } from './ridgeline-inspection';

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const scaleFor = (input: ReportActivityRange) => inspectionScale(input, localZone);
const range: ReportActivityRange = {
  from: '2026-03-28',
  to: '2026-03-30',
  generatedAt: '2026-03-30T19:00:00.000Z',
  revision: 'r',
  latest: null,
  cells: [
    [0, 2, 7],
    [1, 1, 4],
    [1, 17, 8],
    [2, 4, 1],
  ],
};
test('the day being pointed to agrees with the relief through the Paris DST change', () => {
  const scale = scaleFor(range);
  expect([-0.2, 0, 0.5, 1, 1.3].map(scale.indexAt)).toEqual([0, 0, 1, 2, 2]);
  expect(scale.inspect(1)).toMatchObject({ sessions: 12, from: '2026-03-29', to: '2026-03-29' });
  expect(scale.inspect(0, 1)).toEqual(scale.inspect(1, 0));
  expect(scale.inspect(0, 1)).toMatchObject({ from: '2026-03-28', to: '2026-03-29', sessions: 19 });
  expect(scale.inspect(0, 2).sessions).toBe(20);
});
test('a partial last week stops at the period boundary', () => {
  const scale = scaleFor({
    ...range,
    from: '2026-01-01',
    to: '2026-05-02',
    cells: [
      [119, 4, 8],
      [121, 0, 1],
    ],
  });
  expect(scale.count).toBe(18);
  expect(scale.inspect(17)).toMatchObject({ from: '2026-04-30', to: '2026-05-02', sessions: 9 });
});
test('a single calendar day exposes 24 selectable local hours, Monday first', () => {
  const scale = scaleFor({
    ...range,
    from: range.to,
    hourBoundaries: Array.from({ length: 25 }, (_, hour) => new Date(2026, 2, 30, hour).getTime()),
    cells: [
      [0, 0, 3],
      [0, 23, 8],
    ],
  });
  expect(scale.inspect(0)).toMatchObject({ hour: { weekday: 0, hour: 0 }, sessions: 3 });
  expect(scale.inspect(23, 0)).toMatchObject({ hour: { weekday: 0, hour: 23 }, sessions: 8 });
  expect(scale.inspect(6).sessions).toBe(0);
});

test('a skipped clock hour cannot select the following hour, even across client time zones', () => {
  const start = Date.parse('2026-03-28T23:00:00Z');
  const spring = {
    ...range,
    from: '2026-03-29',
    to: '2026-03-29',
    cells: [[0, 3, 4]] as const,
    hourBoundaries: Array.from({ length: 25 }, (_, h) => start + (h < 3 ? h : h - 1) * 3_600_000),
  };
  const axis = inspectionScale(spring, 'Europe/Paris');
  expect(axis.inspect(2)).toMatchObject({ hour: null, sessions: 0 });
  expect(axis.inspect(3)).toMatchObject({ hour: { weekday: 6, hour: 3 }, sessions: 4 });
  expect(inspectionScale(spring, 'UTC').inspect(3).hour).toEqual({ weekday: 6, hour: 1 });
});
