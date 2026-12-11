import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import { defaultReportActivitySelection, parseReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { importLocalRows, publishServedReportRevision, updateUsageMachineLabel } from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import { queryCurrentReportActivityRange } from './report-activity-range';

const roots: string[] = [];
// Noon on SQLite's `localtime`, the clock the day aggregate groups by, so every row stays on its
// calendar day in any time zone. `bun test` pins the JavaScript zone to UTC; SQLite keeps the process one.
const clock = new Database(':memory:');
const localNoon = (day: string): string => {
  const record = clock.query("SELECT CAST(strftime('%s', ?, 'utc') AS INTEGER) AS seconds").get(`${day} 12:00:00`) as {
    seconds: number;
  };
  return new Date(record.seconds * 1000).toISOString();
};
const GENERATED_AT = localNoon('2026-07-29');

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const row = (name: string, day: string): SerializedRow => ({
  activeDate: localNoon(day),
  calls: 1,
  costActual: 0.01,
  costApprox: 0.01,
  costKnown: true,
  costQuota: 0,
  date: new Date(Date.parse(localNoon(day)) - 3_600_000).toISOString(),
  durationMs: 60_000,
  endDate: localNoon(day),
  freshTokens: 1,
  harness: 'Codex',
  lineDelta: 1,
  linesAdded: 1,
  linesDeleted: 0,
  model: 'gpt-5.4',
  name,
  project: 'ai-usage',
  provider: 'Codex API',
  sessionLabel: name,
  source: {
    harnessKey: 'codex',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    rootSourceSessionId: name,
    sourceSessionId: name,
  },
  tokCr: 0,
  tokCw: 0,
  tokIn: 1,
  tokOut: 0,
  tokenTotal: 1,
  tools: 0,
  turns: 1,
});

const support = (sessionCount: number): FocusedReportSupport => ({
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: GENERATED_AT,
  omittedRows: 0,
  timeZone: 'UTC',
});

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'report-data-activity-range-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  const machine = { id: 'machine-a', label: 'Machine A' };
  await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [] }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
  return dbPath;
};

const publish = async (dbPath: string, rows: readonly SerializedRow[]): Promise<void> => {
  await Effect.runPromise(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: GENERATED_AT,
        projectAliases: [],
        projectGroupConfigs: [],
        rows,
        sourceAuthorities: rows.map(() => 'local-observed' as const),
        support: support(rows.length),
      }),
      dbPath,
      now: 1000,
      revision: 'revision-a',
      ttlMs: 100_000,
    }),
  );
};

test('reads a contract-valid range of the current revision for one selection through the read-only store', async () => {
  const dbPath = await createStore();
  await publish(dbPath, [
    row('outside', '2026-06-28'),
    row('first', '2026-06-29'),
    row('busy-a', '2026-07-14'),
    row('busy-b', '2026-07-14'),
    row('anchor', '2026-07-29'),
  ]);

  const range = await Effect.runPromise(
    queryCurrentReportActivityRange({ dbPath, now: 2000, selection: defaultReportActivitySelection }),
  );

  expect(parseReportActivityRange(JSON.parse(JSON.stringify(range)))).toEqual(range);
  expect(range).toEqual({
    cells: [
      [0, 12, 1],
      [15, 12, 2],
      [30, 12, 1],
    ],
    from: '2026-06-29',
    generatedAt: GENERATED_AT,
    latest: { day: 30, hour: 12, minutesAgo: 0 },
    revision: 'revision-a',
    to: '2026-07-29',
  });
});

test('passes the selection to the store: another period is another window', async () => {
  const dbPath = await createStore();
  await publish(dbPath, [row('busy', '2026-07-14'), row('anchor', '2026-07-29')]);

  const today = await Effect.runPromise(
    queryCurrentReportActivityRange({
      dbPath,
      now: 2000,
      selection: { ...defaultReportActivitySelection, range: 'today' },
    }),
  );
  const elsewhere = await Effect.runPromise(
    queryCurrentReportActivityRange({
      dbPath,
      now: 2000,
      selection: { ...defaultReportActivitySelection, harness: ['Cursor'] },
    }),
  );

  expect(today).toMatchObject({ cells: [[0, 12, 1]], from: '2026-07-29', to: '2026-07-29' });
  expect(elsewhere).toMatchObject({ cells: [], from: '2026-06-29', latest: null, to: '2026-07-29' });
});

test('a missing store is a typed failure, never an empty range', async () => {
  const dbPath = path.join(await createStore(), '..', 'absent', 'usage-store.sqlite');

  const result = await Effect.runPromise(
    Effect.result(queryCurrentReportActivityRange({ dbPath, selection: defaultReportActivitySelection })),
  );

  expect(result._tag).toBe('Failure');
  expect(result._tag === 'Failure' ? result.failure.reason : undefined).toBe('store-missing');
});
