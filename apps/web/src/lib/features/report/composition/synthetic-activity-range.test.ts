import { expect, test } from 'bun:test';
import { defaultReportActivitySelection } from '@ai-usage/report-core/report-activity-range';
import { demoReportPayload } from '../../../foundation/report-data';
import { inspectionScale } from '../../shell/ridgeline-inspection';
import { syntheticActivityRange } from './synthetic-activity-range';

test('campaign demo activity uses the same machine and rows as the campaign views', () => {
  const selection = { ...defaultReportActivitySelection, machine: ['campaign-demo-machine'] };
  const count = (campaigns: boolean) =>
    syntheticActivityRange(selection, 'demo', campaigns).cells.reduce((total, cell) => total + cell[2], 0);
  expect(count(true)).toBe(8);
  expect(count(false)).toBe(0);
});

test('selecting a local hour applies the corresponding cell in the report time zone', () => {
  const selection = { ...defaultReportActivitySelection, range: 'today' };
  const range = syntheticActivityRange(selection, 'demo', true);
  expect(range.cells.length).toBeGreaterThan(0);
  const scale = inspectionScale(range, demoReportPayload.timeZone);
  for (const [, hour, total] of range.cells) {
    const cell = scale.inspect(hour).hour;
    if (!cell) {
      throw new Error('Expected a single day');
    }
    const filtered = syntheticActivityRange({ ...selection, localTimeCell: cell }, 'demo', true);
    expect(filtered.cells).toEqual([[0, hour, total]]);
  }
});
