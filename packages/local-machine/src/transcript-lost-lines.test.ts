import { describe, expect, test } from 'bun:test';
import type { SessionDetail, SessionDetailCoverageFact } from '@ai-usage/report-core/session-detail';
import { withLostLines } from './transcript-lost-lines';

const complete: SessionDetailCoverageFact = { omittedCount: 0, reasons: [], status: 'complete' };

const detailWith = (grouping: SessionDetailCoverageFact): SessionDetail => ({
  activeDurationMs: null,
  children: [],
  coverage: {
    childDiscovery: complete,
    grouping,
    interactionAttribution: complete,
    promptBodies: complete,
    recordedTiming: complete,
  },
  durationStatus: 'recorded',
  efforts: [],
  elapsedDurationMs: 0,
  endedAt: '2026-01-01T00:00:00.000Z',
  idleDurationMs: null,
  interactions: [],
  models: [],
  observedAt: '2026-01-01T00:00:00.000Z',
  phases: [],
  prompts: [],
  promptsTruncated: false,
  sourceSessionId: 'session',
  startedAt: '2026-01-01T00:00:00.000Z',
  turns: [],
  turnsStatus: 'recorded',
});

const groupingAfter = (grouping: SessionDetailCoverageFact, malformed: number, oversized: number) =>
  withLostLines(detailWith(grouping), { malformed, oversized }).coverage.grouping;

describe('withLostLines', () => {
  test('a read that lost no line leaves the detail as it was', () => {
    const detail = detailWith(complete);
    expect(withLostLines(detail, { malformed: 0, oversized: 0 })).toBe(detail);
  });

  test('each cause names its own reason and the omitted count sums both', () => {
    expect(groupingAfter(complete, 2, 0)).toEqual({
      omittedCount: 2,
      reasons: ['record-malformed'],
      status: 'partial',
    });
    expect(groupingAfter(complete, 0, 3)).toEqual({
      omittedCount: 3,
      reasons: ['record-oversized'],
      status: 'partial',
    });
    expect(groupingAfter(complete, 2, 3)).toEqual({
      omittedCount: 5,
      reasons: ['record-malformed', 'record-oversized'],
      status: 'partial',
    });
  });

  test('a grouping already partial keeps its reasons and status, and an unknown count stays unknown', () => {
    expect(groupingAfter({ omittedCount: 4, reasons: ['turn-budget'], status: 'partial' }, 0, 1)).toEqual({
      omittedCount: 5,
      reasons: ['turn-budget', 'record-oversized'],
      status: 'partial',
    });
    expect(groupingAfter({ omittedCount: null, reasons: ['record-budget'], status: 'partial' }, 1, 1)).toEqual({
      omittedCount: null,
      reasons: ['record-budget', 'record-malformed', 'record-oversized'],
      status: 'partial',
    });
    expect(groupingAfter({ omittedCount: 1, reasons: ['record-malformed'], status: 'partial' }, 1, 0)).toEqual({
      omittedCount: 2,
      reasons: ['record-malformed'],
      status: 'partial',
    });
  });
});
