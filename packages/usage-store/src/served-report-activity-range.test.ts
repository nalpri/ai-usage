import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { Effect } from 'effect';
import { queryCurrentServedReportActivityRange, type UsageStoreError } from './reader';
import { importLocalRows, publishServedReportRevision, updateUsageMachineLabel } from './writer';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

// Wall-clock instants on SQLite's `localtime`, the clock the day aggregate groups by. `bun test` pins the
// JavaScript time zone to UTC while SQLite keeps the system one, so the fixtures must use SQLite's.
const clock = new Database(':memory:');
const local = (month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): string => {
  const wall = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  const record = clock.query("SELECT CAST(strftime('%s', ?, 'utc') AS INTEGER) AS seconds").get(wall) as {
    seconds: number;
  };
  return new Date(record.seconds * 1000 + ms).toISOString();
};

const GENERATED_AT = local(7, 29, 9, 30);

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-activity-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  const machine = { id: 'activity-machine', label: 'Activity Machine' };
  await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [] }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
  return dbPath;
};

const row = (name: string, activeDate: string): SerializedRow => ({
  activeDate,
  calls: 1,
  costActual: 0.01,
  costApprox: 0.01,
  costKnown: true,
  costQuota: 0,
  date: activeDate,
  durationMs: 1000,
  endDate: activeDate,
  freshTokens: 1,
  harness: 'Codex',
  lineDelta: 1,
  linesAdded: 1,
  linesDeleted: 0,
  model: 'gpt-5',
  name,
  project: 'ai-usage',
  provider: 'OpenAI',
  sessionLabel: name,
  source: {
    harnessKey: 'codex',
    machineId: 'activity-machine',
    machineLabel: 'Activity Machine',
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
  machineFreshness: {
    kind: 'available',
    machines: [{ id: 'activity-machine', label: 'Activity Machine', lastSeenAt: GENERATED_AT }],
    observedAt: GENERATED_AT,
    omittedMachines: 0,
    skippedRows: 0,
  },
  omittedRows: 0,
  timeZone: 'UTC',
});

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
      revision: 'revision-activity',
      ttlMs: 300_000,
    }),
  );
};

const read = (dbPath: string) => queryCurrentServedReportActivityRange({ dbPath, now: 2000 });

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string | undefined> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return result._tag === 'Failure' ? result.failure.reason : undefined;
};

const sessionsOn = (days: readonly { date: string; sessions: number }[], date: string): number | undefined =>
  days.find((day) => day.date === date)?.sessions;

describe('current served report activity range', () => {
  test('answers thirty dense local days ending on the local day of generatedAt', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('anchor-morning', local(7, 29, 8)),
      row('anchor-late', local(7, 29, 9, 29)),
      row('middle', local(7, 10, 15)),
      row('first-day', local(6, 30, 12)),
    ]);

    const range = await Effect.runPromise(read(dbPath));

    expect(range).toMatchObject({
      from: '2026-06-30',
      generatedAt: GENERATED_AT,
      revision: 'revision-activity',
      to: '2026-07-29',
    });
    expect(range.days).toHaveLength(30);
    expect(range.days.map(({ date }) => date)).toEqual(
      Array.from({ length: 30 }, (_, index) => new Date(Date.UTC(2026, 5, 30 + index)).toISOString().slice(0, 10)),
    );
    expect(sessionsOn(range.days, '2026-07-29')).toBe(2);
    expect(sessionsOn(range.days, '2026-07-10')).toBe(1);
    expect(sessionsOn(range.days, '2026-06-30')).toBe(1);
    expect(sessionsOn(range.days, '2026-07-11')).toBe(0);
    expect(range.days.filter(({ sessions }) => sessions === 0)).toHaveLength(27);
  });

  test('keeps sessions on their local day at the window boundaries and drops those outside it', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('before-window', local(6, 29, 23, 59, 59, 999)),
      row('window-start', local(6, 30, 0, 0, 0, 0)),
      row('anchor-day-end', local(7, 29, 23, 59, 59, 0)),
      row('after-anchor', local(7, 30, 0, 0, 0, 0)),
      row('day-end', local(7, 15, 23, 59, 59, 0)),
      row('next-day-start', local(7, 16, 0, 0, 0, 0)),
    ]);

    const range = await Effect.runPromise(read(dbPath));

    expect(sessionsOn(range.days, '2026-06-30')).toBe(1);
    expect(sessionsOn(range.days, '2026-07-29')).toBe(1);
    expect(sessionsOn(range.days, '2026-07-15')).toBe(1);
    expect(sessionsOn(range.days, '2026-07-16')).toBe(1);
    expect(range.days.reduce((total, { sessions }) => total + sessions, 0)).toBe(4);
  });

  test('anchors on generatedAt, not on the wall clock of the read', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [row('anchor', local(7, 29, 8))]);

    const later = await Effect.runPromise(queryCurrentServedReportActivityRange({ dbPath, now: 9_000_000_000_000 }));

    expect(later.to).toBe('2026-07-29');
    expect(sessionsOn(later.days, '2026-07-29')).toBe(1);
  });

  test('a published revision without sessions answers thirty zero days', async () => {
    const dbPath = await createStore();
    await publish(dbPath, []);

    const range = await Effect.runPromise(read(dbPath));

    expect(range.days).toHaveLength(30);
    expect(range.days.every(({ sessions }) => sessions === 0)).toBe(true);
  });

  test('keeps a store without a publication and a missing store as typed failures', async () => {
    const dbPath = await createStore();
    expect(await failureReason(read(dbPath))).toBe('revision-unavailable');

    const missing = path.join(path.dirname(dbPath), 'absent', 'usage-store.sqlite');
    expect(await failureReason(read(missing))).toBe('store-missing');
  });
});
