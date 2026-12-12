import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import {
  defaultReportActivitySelection,
  type ReportActivityRange,
  type ReportActivitySelection,
  reportActivityDayCount,
} from '@ai-usage/report-core/report-activity-range';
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

interface RowIdentity {
  readonly harness?: string;
  readonly machineId?: string;
  readonly origin?: SerializedRow['origin'];
}

const row = (name: string, activeDate: string, identity: RowIdentity = {}): SerializedRow => ({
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
  harness: identity.harness ?? 'Codex',
  lineDelta: 1,
  linesAdded: 1,
  linesDeleted: 0,
  model: 'gpt-5',
  name,
  ...(identity.origin === undefined ? {} : { origin: identity.origin }),
  project: 'ai-usage',
  provider: 'OpenAI',
  sessionLabel: name,
  source: {
    harnessKey: 'codex',
    machineId: identity.machineId ?? 'activity-machine',
    machineLabel: identity.machineId ?? 'Activity Machine',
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

const publish = async (
  dbPath: string,
  rows: readonly SerializedRow[],
  revision = 'revision-activity',
  now = 1000,
): Promise<void> => {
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
      now,
      revision,
      ttlMs: 300_000,
    }),
  );
};

const read = (dbPath: string, selection: Partial<ReportActivitySelection> = {}) =>
  queryCurrentServedReportActivityRange({
    dbPath,
    now: 2000,
    selection: { ...defaultReportActivitySelection, ...selection },
  });

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string | undefined> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return result._tag === 'Failure' ? result.failure.reason : undefined;
};

const countedSessions = (range: ReportActivityRange): number =>
  range.cells.reduce((total, [, , sessions]) => total + sessions, 0);

describe('current served report activity range', () => {
  test('a pinned campaign still counts its inspected revision after a publication', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [row('older', local(7, 29, 8))]);
    await publish(dbPath, [row('newer', local(7, 29, 9)), row('second', local(7, 29, 10))], 'revision-next', 1500);
    const pinned = await Effect.runPromise(read(dbPath, { revision: 'revision-activity' }));
    expect(pinned.revision).toBe('revision-activity');
    expect(countedSessions(pinned)).toBe(1);
    expect(countedSessions(await Effect.runPromise(read(dbPath)))).toBe(2);
    expect(await failureReason(read(dbPath, { revision: 'missing-revision' }))).toBe('revision-unavailable');
  });
  test('answers the default period as sparse local hours ending on the local day of generatedAt', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('anchor-morning', local(7, 29, 8)),
      row('anchor-late', local(7, 29, 9, 29)),
      row('anchor-late-too', local(7, 29, 9, 5)),
      row('middle', local(7, 10, 15)),
      row('first-day', local(6, 29, 12)),
    ]);

    const range = await Effect.runPromise(read(dbPath));

    // Thirty days back from 09:30 is 09:30 on 29 June: the first day is included in full.
    expect(range).toEqual({
      cells: [
        [0, 12, 1],
        [11, 15, 1],
        [30, 8, 1],
        [30, 9, 2],
      ],
      from: '2026-06-29',
      generatedAt: GENERATED_AT,
      latest: { day: 30, hour: 9, minutesAgo: 1 },
      revision: 'revision-activity',
      to: '2026-07-29',
    });
    expect(reportActivityDayCount(range)).toBe(31);
  });

  test('keeps sessions on their local day and hour at the boundaries and drops those before the period', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('before-period', local(6, 28, 23, 59, 59, 999)),
      row('midnight', local(6, 29)),
      row('period-start', local(6, 29, 9, 30)),
      row('day-end', local(7, 15, 23, 59, 59, 0)),
      row('next-day-start', local(7, 16, 0, 0, 0, 0)),
      row('anchor-day-end', local(7, 29, 23, 59, 59, 0)),
    ]);

    const range = await Effect.runPromise(read(dbPath));

    expect(range.cells).toEqual([
      [0, 0, 1],
      [0, 9, 1],
      [16, 23, 1],
      [17, 0, 1],
      [30, 23, 1],
    ]);
  });

  test('a rolling period stays open at its end: activity after the report day extends the window', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [row('anchor', local(7, 29, 8)), row('after-anchor', local(7, 30, 0, 0, 0, 0))]);

    const range = await Effect.runPromise(read(dbPath));

    expect([range.from, range.to]).toEqual(['2026-06-29', '2026-07-30']);
    expect(range.cells).toEqual([
      [30, 8, 1],
      [31, 0, 1],
    ]);
  });

  test('resolves each period form against generatedAt', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('spring', local(3, 2, 10)),
      row('early-july', local(7, 1, 7)),
      row('mid-july', local(7, 15, 18)),
      row('last-week', local(7, 22, 11)),
      row('yesterday', local(7, 28, 23)),
      row('today', local(7, 29, 9)),
    ]);
    const window = async (range: string) => {
      const answer = await Effect.runPromise(read(dbPath, { range }));
      return [answer.from, answer.to, countedSessions(answer)];
    };

    expect(await window('today')).toEqual(['2026-07-29', '2026-07-29', 1]);
    expect(await window('7d')).toEqual(['2026-07-22', '2026-07-29', 3]);
    expect(await window('30d')).toEqual(['2026-06-29', '2026-07-29', 5]);
    expect(await window('90d')).toEqual(['2026-04-30', '2026-07-29', 5]);
    expect(await window('all')).toEqual(['2026-03-02', '2026-07-29', 6]);
    expect(await window('custom')).toEqual(['2026-03-02', '2026-07-29', 6]);
    expect(await window('2026-07-01..2026-07-15')).toEqual(['2026-07-01', '2026-07-15', 2]);
    expect(await window('2026-07-16..')).toEqual(['2026-07-16', '2026-07-29', 3]);
    expect(await window('..2026-07-01')).toEqual(['2026-03-02', '2026-07-01', 2]);
    expect(await window('2026-01-01..2026-01-31')).toEqual(['2026-01-01', '2026-01-31', 0]);
  });

  test('counts only the sessions the harness and machine filters keep', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('codex-here', local(7, 29, 8)),
      row('claude-here', local(7, 29, 8), { harness: 'Claude Code' }),
      row('claude-there', local(7, 28, 14), { harness: 'Claude Code', machineId: 'other-machine' }),
      row('codex-there', local(7, 27, 14), { machineId: 'other-machine' }),
    ]);
    const cells = async (selection: Partial<ReportActivitySelection>) =>
      (await Effect.runPromise(read(dbPath, selection))).cells;

    expect(await cells({})).toEqual([
      [28, 14, 1],
      [29, 14, 1],
      [30, 8, 2],
    ]);
    expect(await cells({ query: 'CLAUDE-here' })).toEqual([[30, 8, 1]]);
    expect(await cells({ fields: { model: ['different', 'gpt-5'] }, query: 'there' })).toEqual([
      [28, 14, 1],
      [29, 14, 1],
    ]);
    expect(await cells({ fields: { model: 'different' } })).toEqual([]);
    expect(await cells({ localTimeCell: { hour: 7, weekday: 3 } })).toEqual([]);
    expect(await cells({ harness: ['Claude Code'] })).toEqual([
      [29, 14, 1],
      [30, 8, 1],
    ]);
    expect(await cells({ machine: ['other-machine'] })).toEqual([
      [28, 14, 1],
      [29, 14, 1],
    ]);
    expect(await cells({ harness: ['Codex'], machine: ['other-machine'] })).toEqual([[28, 14, 1]]);
    expect(await cells({ harness: ['Codex', 'Claude Code'] })).toEqual(await cells({}));
    expect(await cells({ harness: ['Cursor'] })).toEqual([]);
  });

  test('an origin filter never excludes a session without an origin', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('human', local(7, 29, 8), { origin: 'human' }),
      row('subagent', local(7, 29, 9), { origin: 'subagent' }),
      row('classifier', local(7, 28, 9), { origin: 'classifier' }),
      row('unclassified', local(7, 27, 9)),
    ]);
    const cells = async (origin: ReportActivitySelection['origin']) =>
      (await Effect.runPromise(read(dbPath, { origin }))).cells;

    expect(await cells(['human'])).toEqual([
      [28, 9, 1],
      [30, 8, 1],
    ]);
    expect(await cells(['subagent', 'classifier'])).toEqual([
      [28, 9, 1],
      [29, 9, 1],
      [30, 9, 1],
    ]);
    expect(await cells([])).toHaveLength(4);
  });

  test('the latest session is the latest among the selection, not of the store', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      row('codex-recent', local(7, 29, 9, 20)),
      row('claude-earlier', local(7, 29, 7, 30), { harness: 'Claude Code' }),
    ]);

    const everything = await Effect.runPromise(read(dbPath));
    const claude = await Effect.runPromise(read(dbPath, { harness: ['Claude Code'] }));

    expect(everything.latest).toEqual({ day: 30, hour: 9, minutesAgo: 10 });
    expect(claude.latest).toEqual({ day: 30, hour: 7, minutesAgo: 120 });
  });

  test('anchors on generatedAt, not on the wall clock of the read', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [row('anchor', local(7, 29, 8))]);

    const later = await Effect.runPromise(
      queryCurrentServedReportActivityRange({
        dbPath,
        now: 9_000_000_000_000,
        selection: defaultReportActivitySelection,
      }),
    );

    expect(later.to).toBe('2026-07-29');
    expect(later.cells).toEqual([[30, 8, 1]]);
  });

  test('a published revision without sessions answers the period without cells', async () => {
    const dbPath = await createStore();
    await publish(dbPath, []);

    const range = await Effect.runPromise(read(dbPath));
    const everything = await Effect.runPromise(read(dbPath, { range: 'all' }));

    expect(range).toMatchObject({ cells: [], from: '2026-06-29', latest: null, to: '2026-07-29' });
    expect(everything).toMatchObject({ cells: [], from: '2026-07-29', latest: null, to: '2026-07-29' });
  });

  test('keeps a store without a publication, a missing store and an invalid selection as typed failures', async () => {
    const dbPath = await createStore();
    expect(await failureReason(read(dbPath))).toBe('revision-unavailable');

    const missing = path.join(path.dirname(dbPath), 'absent', 'usage-store.sqlite');
    expect(await failureReason(read(missing))).toBe('store-missing');

    await publish(dbPath, [row('anchor', local(7, 29, 8))]);
    expect(await failureReason(read(dbPath, { range: '14d' }))).toBe('invalid-input');
    expect(await failureReason(read(dbPath, { range: '2026-02-30..' }))).toBe('invalid-input');
  });
});
