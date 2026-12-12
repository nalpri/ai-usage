import { describe, expect, test } from 'bun:test';
import { LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import type { Row } from '@ai-usage/report-core/types';
import { Effect } from 'effect';
import {
  type CollectorRow,
  matchRtkSavingsWindows,
  RTK_COMMANDS_SQL,
  rtkRowWindow,
  withProjectPath,
} from './rtk-enrichment';

const RTK_DB = '.local/share/rtk/history.db';

const runWithStorage = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
  Effect.runSync(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

const row = (name: string, start: string, end: string, projectPath = '/work/ai-usage'): CollectorRow =>
  withProjectPath(
    {
      date: new Date(start),
      endDate: new Date(end),
      harness: 'Claude',
      provider: 'Claude sub',
      name,
      model: 'claude-sonnet-4.5',
      project: 'ai-usage',
      tokIn: 10,
      tokOut: 5,
      tokCr: 0,
      tokCw: 0,
      costActual: 0,
      costApprox: 0,
      costKnown: true,
      calls: 1,
      durationMs: new Date(end).getTime() - new Date(start).getTime(),
      turns: 1,
      tools: 1,
      linesAdded: null,
      linesDeleted: null,
    } satisfies Row,
    projectPath,
  );

describe('RTK savings match', () => {
  test('assigns each command to the narrowest window of its project and time', () => {
    const storage = new TestMemoryStorage();
    storage.writeDatabaseRows(RTK_DB, RTK_COMMANDS_SQL, [
      {
        timestamp: '2026-01-01T00:03:00.000Z',
        project_path: '/work/ai-usage',
        input_tokens: 100,
        output_tokens: 40,
        saved_tokens: 10,
      },
      {
        timestamp: '2026-01-01T00:08:00.000Z',
        project_path: '/work/ai-usage/apps/web',
        input_tokens: 50,
        output_tokens: 20,
        saved_tokens: 5,
      },
      {
        timestamp: '2026-01-01T00:03:00.000Z',
        project_path: '/work/other',
        input_tokens: 990,
        output_tokens: 10,
        saved_tokens: 99,
      },
    ]);
    const rows = [
      row('wide', '2026-01-01T00:00:00.000Z', '2026-01-01T00:10:00.000Z'),
      row('narrow', '2026-01-01T00:02:00.000Z', '2026-01-01T00:04:00.000Z'),
    ];

    const match = runWithStorage(matchRtkSavingsWindows(rows.map(rtkRowWindow)), storage);

    expect(match.warnings).toEqual([]);
    expect(match.totals.size).toBe(2);
    expect(match.totals.get(0)).toEqual({ commands: 1, input: 50, output: 20, saved: 5 });
    expect(match.totals.get(1)).toEqual({ commands: 1, input: 100, output: 40, saved: 10 });
  });

  test('matches nothing and warns about nothing when RTK history is unavailable', () => {
    const storage = new TestMemoryStorage();
    const rows = [row('session', '2026-01-01T00:00:00.000Z', '2026-01-01T00:10:00.000Z')];

    const match = runWithStorage(matchRtkSavingsWindows(rows.map(rtkRowWindow)), storage);

    expect(match).toEqual({ totals: new Map(), warnings: [] });
  });
});
