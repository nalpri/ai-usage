import { describe, expect, test } from 'bun:test';
import { LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { actualCost } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import type { CollectedSession } from './collected-session';
import { collectCursorResult } from './collectors/cursor';
import { collectCursorCsvTurnsResult } from './collectors/cursor-csv';
import { reconcileCursorSessions } from './collectors/cursor-reconcile';

const csv = (rows: string[]) =>
  [
    'Date,User,Cloud Agent ID,Automation ID,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost',
    ...rows,
  ].join('\n');

const localCursorSession = (date: string, turns = 1): CollectedSession => ({
  source: { harnessKey: 'cursor', sourceSessionId: date },
  projectPath: '/work/project',
  date: new Date(date),
  endDate: null,
  provider: 'Cursor sub',
  name: `local ${date}`,
  model: 'usage unavailable',
  project: '',
  tokens: { in: 0, out: 0, cr: 0, cw: 0 },
  cost: actualCost(null),
  calls: 0,
  turns,
  tools: 0,
  linesAdded: null,
  linesDeleted: null,
  usageUnavailable: true,
});

const runWithStorage = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
  Effect.runSync(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

describe('Cursor CSV reconciliation', () => {
  test('reports configured export paths that do not exist and stays quiet on an empty directory', () => {
    const storage = new TestMemoryStorage();
    storage.writeText('exports/README.txt', 'no exports yet');
    const missingDir = `${storage.home}/.ai-usage/cursor-exports`;
    const missingFile = `${storage.home}/gone.csv`;

    const missing = runWithStorage(
      collectCursorCsvTurnsResult({ usageExportDir: missingDir, usageExportPaths: [missingFile] }),
      storage,
    );
    const empty = runWithStorage(collectCursorCsvTurnsResult({ usageExportDir: `${storage.home}/exports` }), storage);

    expect(missing.turns).toEqual([]);
    expect(missing.missingInputs).toEqual([missingDir, missingFile]);
    expect(empty).toEqual({ missingInputs: [], rejectedMetricRecords: 0, turns: [], turnsByFile: [] });
  });

  test('uses the first nonempty record as the CSV header and skips empty CRLF records', () => {
    const storage = new TestMemoryStorage();
    const usageExportPaths = [`${storage.home}/cursor.csv`];
    const row =
      '"2026-06-03T09:00:57.773Z","alex@example.com","","","Included","claude-opus-4-8","No","0","10","20","3","33","0.10"';
    storage.writeText('cursor.csv', `\r\n${csv(['', row, '', '']).replaceAll('\n', '\r\n')}`);
    const result = runWithStorage(collectCursorCsvTurnsResult({ usageExportPaths }), storage);
    expect(result.rejectedMetricRecords).toBe(0);
    expect(result.turns).toHaveLength(1);
    storage.writeText('cursor.csv', '\r\nbad,header\r\n');
    expect(() => runWithStorage(collectCursorCsvTurnsResult({ usageExportPaths }), storage)).toThrow();
  });

  test('keeps valid CSV rows and reports malformed metrics without leaking values', () => {
    const storage = new TestMemoryStorage();
    const exportPath = `${storage.home}/cursor.csv`;
    storage.writeText(
      'cursor.csv',
      csv([
        '"2026-06-03T09:00:57.773Z","alex@example.com","","","Included","claude-opus-4-8","No","0","10","20","3","33","0.10"',
        '"2026-06-03T09:01:57.773Z","alex@example.com","","","Included","private-model","No","0","-1","20","3","22","0.10"',
      ]),
    );

    const result = runWithStorage(
      collectCursorResult({
        usageExportPaths: [exportPath],
        user: 'alex@example.com',
      }),
      storage,
    );

    expect(result.rows).toHaveLength(1);
    expect(result.warnings[0]?.message).toBe('Rejected 1 malformed cursor metric record(s).');
    expect(JSON.stringify(result.warnings)).not.toContain('private-model');
  });

  test('assigns usage events to local Composer windows and keeps Cursor cost perspectives separate', () => {
    const storage = new TestMemoryStorage();
    const exportPath = `${storage.home}/cursor.csv`;
    storage.writeText(
      'cursor.csv',
      csv([
        '"2026-06-03T09:00:57.773Z","alex@example.com","","","Included","claude-opus-4-8-thinking-high","No","20","10","100","5","135","1.50"',
        '"2026-06-03T09:02:00.000Z","alex@example.com","","","On-Demand","claude-4.5-sonnet","No","0","7","50","3","60","0.40"',
      ]),
    );

    const { turns } = runWithStorage(
      collectCursorCsvTurnsResult({ usageExportPaths: [exportPath], user: 'alex@example.com' }),
      storage,
    );
    const [session] = reconcileCursorSessions([localCursorSession('2026-06-03T09:00:00.000Z', 2)], turns, {
      clusterGapMs: 5 * 60_000,
      maxSessionSpanMs: 60 * 60_000,
      reconcileWindowMs: 3 * 60_000,
    }).sessions;

    expect(session?.source.sourceSessionId).toBe('2026-06-03T09:00:00.000Z');
    expect(session?.source.artifactPath).toBe(exportPath);
    expect(session?.projectPath).toBe('/work/project');
    expect(session?.usageUnavailable).toBeUndefined();
    expect(session?.model).toBe('claude-opus-4-8-thinking-high');
    expect(session?.models).toEqual(['claude-opus-4-8-thinking-high', 'claude-4.5-sonnet']);
    expect(session?.modelSegments).toEqual([
      {
        model: 'claude-opus-4-8-thinking-high',
        tokIn: 10,
        tokOut: 5,
        tokCr: 100,
        tokCw: 20,
        costApprox: 0.000_35,
        costKnown: true,
      },
      {
        model: 'claude-4.5-sonnet',
        tokIn: 7,
        tokOut: 3,
        tokCr: 50,
        tokCw: 0,
        costApprox: 0.000_081,
        costKnown: true,
      },
    ]);
    expect(session?.tokens.in).toBe(17);
    expect(session?.tokens.cw).toBe(20);
    expect(session?.tokens.cr).toBe(150);
    expect(session?.tokens.out).toBe(8);
    expect(session?.costQuota).toBe(1.5);
    expect(session?.cost._tag).toBe('ActualCost');
    expect(session?.cost._tag === 'ActualCost' ? session.cost.amount : null).toBe(0.4);
    expect(session?.costApprox).toBe(0.000_431);
    expect(session?.costKnown).toBe(true);
    expect(session?.calls).toBe(2);
  });

  test('marks ambiguous matches when local Composer windows overlap', () => {
    const storage = new TestMemoryStorage();
    const exportPath = `${storage.home}/cursor.csv`;
    storage.writeText(
      'cursor.csv',
      csv([
        '"2026-06-03T09:00:30.000Z","alex@example.com","","","Included","composer-2.5-fast","No","0","10","20","3","33","0.10"',
      ]),
    );

    const { turns } = runWithStorage(
      collectCursorCsvTurnsResult({ usageExportPaths: [exportPath], user: 'alex@example.com' }),
      storage,
    );
    const sessions = reconcileCursorSessions(
      [localCursorSession('2026-06-03T09:00:00.000Z'), localCursorSession('2026-06-03T09:00:20.000Z')],
      turns,
      { clusterGapMs: 5 * 60_000, maxSessionSpanMs: 60 * 60_000, reconcileWindowMs: 3 * 60_000 },
    ).sessions;

    expect(sessions.some((session) => session.ambiguous)).toBe(true);
  });

  test('keeps far later export events as standalone rows', () => {
    const storage = new TestMemoryStorage();
    const exportPath = `${storage.home}/cursor.csv`;
    storage.writeText(
      'cursor.csv',
      csv([
        '"2026-06-03T12:00:00.000Z","alex@example.com","","","Included","composer-2.5-fast","No","0","10","20","3","33","0.10"',
      ]),
    );

    const { turns } = runWithStorage(
      collectCursorCsvTurnsResult({ usageExportPaths: [exportPath], user: 'alex@example.com' }),
      storage,
    );
    const sessions = reconcileCursorSessions([localCursorSession('2026-06-03T09:00:00.000Z')], turns, {
      clusterGapMs: 5 * 60_000,
      maxSessionSpanMs: 60 * 60_000,
      reconcileWindowMs: 3 * 60_000,
    }).sessions;

    expect(sessions).toHaveLength(2);
    expect(sessions.some((session) => session.name.startsWith('Cursor export'))).toBe(true);
    const orphan = sessions.find((session) => session.name.startsWith('Cursor export'));
    expect(orphan?.source.artifactPath).toBe(exportPath);
    expect(orphan?.source.sourcePath).toBeUndefined();
  });

  test('returns, parallel to the sessions, the export turns each one holds, every turn once', () => {
    const storage = new TestMemoryStorage();
    const exportPath = `${storage.home}/cursor.csv`;
    storage.writeText(
      'cursor.csv',
      csv([
        '"2026-06-03T09:01:00.000Z","alex@example.com","","","Included","composer-2.5-fast","No","0","10","20","3","33","0.10"',
        '"2026-06-03T09:02:00.000Z","alex@example.com","","","Included","composer-2.5-fast","No","0","11","20","3","34","0.10"',
        '"2026-06-03T12:00:00.000Z","alex@example.com","","","Included","composer-2.5-fast","No","0","12","20","3","35","0.10"',
      ]),
    );
    const { turns } = runWithStorage(
      collectCursorCsvTurnsResult({ usageExportPaths: [exportPath], user: 'alex@example.com' }),
      storage,
    );

    const { heldTurns, sessions } = reconcileCursorSessions(
      [localCursorSession('2026-06-03T09:00:00.000Z'), localCursorSession('2026-06-03T20:00:00.000Z')],
      turns,
      { clusterGapMs: 5 * 60_000, maxSessionSpanMs: 60 * 60_000, reconcileWindowMs: 3 * 60_000 },
    );

    expect(heldTurns).toHaveLength(sessions.length);
    expect(heldTurns.map((held) => held.map((turn) => turn.date.toISOString().slice(11, 16)))).toEqual([
      ['09:01', '09:02'],
      [],
      ['12:00'],
    ]);
    expect(new Set(heldTurns.flat()).size).toBe(turns.length);
  });
});
