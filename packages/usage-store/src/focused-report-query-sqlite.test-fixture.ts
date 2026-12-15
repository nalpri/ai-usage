import { Database } from 'bun:sqlite';
import path from 'node:path';
import type { FocusedOverviewRequest, FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { Effect } from 'effect';
import { createServedRevisionQueryDatabase } from './served-revision';
import { assertSessionQueryDatabase, type SessionQuerySqliteDatabase } from './session-query-sqlite';
import { publishServedReportRevision, updateUsageMachineLabel } from './writer';

export const row = (name: string, day: number, cost: number): SerializedRow => ({
  activeDate: `2026-07-0${day}T10:00:00.000Z`,
  calls: day,
  costActual: cost / 2,
  costApprox: cost,
  costKnown: true,
  date: `2026-07-0${day}T09:00:00.000Z`,
  durationMs: day * 60_000,
  endDate: `2026-07-0${day}T10:00:00.000Z`,
  freshTokens: day * 3,
  harness: day % 2 ? 'Codex' : 'Claude Code',
  lineDelta: day,
  linesAdded: day,
  linesDeleted: 0,
  model: day % 2 ? 'gpt-5.4' : 'claude-opus-4-6',
  name,
  project: 'AI Usage — Machine A',
  projectGroupId: 'group:ai-usage',
  provider: day % 2 ? 'Codex API' : 'Anthropic',
  rawProject: 'ai-usage',
  sessionLabel: name,
  source: {
    harnessKey: 'codex',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    ...(name === 'two' ? { parentSourceSessionId: 'one' } : {}),
    rootSourceSessionId: name === 'two' ? 'one' : name,
    sourceSessionId: name,
  },
  tokCr: day,
  tokCw: day,
  tokIn: day,
  tokOut: day,
  tokenTotal: day * 4,
  tools: day,
  turns: day,
});

export const supportFor = (sessionCount: number, timeZone: string): FocusedReportSupport => ({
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
  filters: { limit: 2, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: '2026-07-13T12:00:00.000Z',
  omittedRows: 0,
  timeZone,
  warnings: [{ message: 'warning' }],
});

export const overviewRequest: FocusedOverviewRequest = {
  includeAdvanced: true,
  query: {
    filters: { fields: {}, harness: [], machine: [], query: '' },
    range: { from: '2026-07-02T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' },
    revision: 'revision-a',
  },
  timeline: { dimension: 'model', granularity: 'day' },
};

export type TestQueryDatabase = SessionQuerySqliteDatabase & { readonly close: () => void };

export const publishFixture = async (
  revisionDirectory: string,
  fixtureRows: readonly SerializedRow[],
  fixtureSupport: FocusedReportSupport,
  revision = 'revision-a',
): Promise<string> => {
  const dbPath = path.join(revisionDirectory, 'usage.sqlite');
  await Effect.runPromise(
    updateUsageMachineLabel({
      dbPath,
      machine: { id: 'machine-a', label: 'Machine A' },
      updatedAt: new Date(fixtureSupport.generatedAt),
    }),
  );
  await Effect.runPromise(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: fixtureSupport.generatedAt,
        projectAliases: [],
        projectGroupConfigs: [],
        rows: fixtureRows,
        sourceAuthorities: fixtureRows.map(() => 'local-observed' as const),
        support: fixtureSupport,
      }),
      dbPath,
      now: 1000,
      revision,
      ttlMs: 300_000,
    }),
  );
  return dbPath;
};

export const openServedFixture = (dbPath: string, revision: string): TestQueryDatabase => {
  const rawDatabase = new Database(dbPath, { readonly: true });
  const scoped = createServedRevisionQueryDatabase(rawDatabase, revision) as SessionQuerySqliteDatabase;
  const database = { close: () => rawDatabase.close(), query: (sql: string) => scoped.query(sql) };
  assertSessionQueryDatabase(database);
  return database;
};
