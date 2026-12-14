import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import {
  type ProviderQuotaHistoryPoint,
  projectLatestProviderQuotaObservation,
} from '@ai-usage/report-core/provider-quota';
import { createUsageReportPayload, prepareUsageReport, serializeUsageRow } from '@ai-usage/report-core/report-data';
import { snapshotPlatform } from '@ai-usage/report-core/snapshot';
import type { SourcedRow } from '@ai-usage/report-core/types';
import { type StoredProviderQuotaObservation, UsageStoreError } from '@ai-usage/usage-store/reader';
import { importProviderQuotaBatch, updateUsageMachineLabel } from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import type { Args } from './cli';
import { quotaStatusDataset } from './quota';
import {
  createServedUsageReport,
  createServedUsageSnapshot,
  hostSnapshotSource,
  readLatestProviderQuotas,
  readProviderQuotaHistory,
  reportSourceIdsFor,
  withoutPreRangePoints,
} from './usage-read-model';

const args = (overrides: Partial<Args> = {}): Args => ({
  color: false,
  cursor: true,
  format: 'payload',
  harness: null,
  limit: null,
  minTokens: 1,
  project: null,
  since: null,
  sort: 'date',
  stored: false,
  wide: false,
  ...overrides,
});

const row = (harness: 'Codex' | 'Cursor', harnessKey: 'codex' | 'cursor', name: string): SourcedRow => ({
  calls: 1,
  costActual: 0.1,
  costApprox: 0.1,
  costKnown: true,
  date: new Date('2026-01-01T00:00:00.000Z'),
  durationMs: 60_000,
  endDate: new Date('2026-01-01T00:01:00.000Z'),
  harness,
  linesAdded: null,
  linesDeleted: null,
  model: 'fixture-model',
  name,
  project: 'fixture',
  provider: 'fixture-provider',
  source: { harnessKey, sourceSessionId: name },
  tokCr: 0,
  tokCw: 0,
  tokIn: 10,
  tokOut: 5,
  tools: 0,
  turns: 1,
});

const generatedAt = new Date('2026-01-02T00:00:00.000Z');

test('assembles an exact served revision while filtering Cursor sessions and dropping retired datasets', () => {
  const rows = [row('Codex', 'codex', 'codex-row'), row('Cursor', 'cursor', 'cursor-row')];
  const base = createUsageReportPayload(prepareUsageReport(rows, args()), args(), generatedAt, undefined, [
    { harness: 'codex', message: 'durable warning', operation: 'fixture' },
  ]);
  const support: FocusedReportSupport = {
    ...base,
    datasets: {
      cursorCommitAttribution: [{ commitHash: 'old' }],
    },
    warnings: [
      { harness: 'codex', message: 'durable warning', operation: 'fixture' },
      { harness: 'cursor', message: 'hidden Cursor warning', operation: 'cursor.sessions' },
    ],
  };
  const selectedArgs = args({ cursor: false });
  const result = createServedUsageReport({
    args: selectedArgs,
    rows: rows.map(serializeUsageRow),
    selection: { harness: null, includeCursor: false },
    support,
    warnings: [{ harness: 'codex', message: 'fresh warning', operation: 'codex.sessions' }],
  });

  expect(result.rows.map(({ name }) => name)).toEqual(['codex-row']);
  expect(result.payload.generatedAt).toBe(generatedAt.toISOString());
  expect(result.payload.datasets?.cursorCommitAttribution).toBeUndefined();
  expect(result.payload.facets?.cursor).toBeUndefined();
  expect(result.payload.warnings?.map(({ message }) => message)).toEqual(['durable warning', 'fresh warning']);
});

test('declares the stored zone and sums the known API subtotal of served project groups', () => {
  const priced = row('Codex', 'codex', 'priced-row');
  const partial: SourcedRow = {
    ...row('Codex', 'codex', 'partial-row'),
    costActual: null,
    costApprox: 4,
    costKnown: false,
    modelSegments: [
      { costApprox: 4, costKnown: true, model: 'fixture-model', tokCr: 0, tokCw: 0, tokIn: 10, tokOut: 0 },
      { costApprox: 0, costKnown: false, model: 'unpriced-model', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 5 },
    ],
    models: ['fixture-model', 'unpriced-model'],
  };
  const projectFields = { projectGroupId: 'group-a', projectSourceId: 'source-a', rawProject: 'fixture' };
  const base = createUsageReportPayload(
    prepareUsageReport([priced, partial], args()),
    args(),
    generatedAt,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    'Europe/Paris',
  );
  const support: FocusedReportSupport = {
    ...base,
    projectGroups: [
      {
        cache: 0,
        cost: 0.1,
        fresh: 30,
        grouped: false,
        id: 'group-a',
        linesAdded: 0,
        linesDeleted: 0,
        name: 'fixture',
        priced: 1,
        sessions: 2,
        sources: [],
        tokens: 30,
        tools: 0,
        turns: 2,
      },
    ],
  };

  const result = createServedUsageReport({
    args: args(),
    rows: [priced, partial].map((sourceRow) => ({ ...serializeUsageRow(sourceRow), ...projectFields })),
    selection: { harness: null, includeCursor: true },
    support,
  });

  expect(result.payload.timeZone).toBe('Europe/Paris');
  expect(result.payload.projectGroups?.[0]).toMatchObject({ cost: 4.1, priced: 1, sessions: 2 });
});

test('preserves report grouping metadata but exports raw ungrouped snapshot projects', () => {
  const sourceRow = row('Codex', 'codex', 'grouped-row');
  const serialized = {
    ...serializeUsageRow(sourceRow),
    project: 'Configured Group',
    projectGroupId: 'group-a',
    projectSourceId: 'source-a',
    rawProject: 'raw-project',
  };
  const base = createUsageReportPayload(prepareUsageReport([sourceRow], args()), args(), generatedAt);
  const support: FocusedReportSupport = {
    ...base,
    projectGroupConfigs: [{ id: 'group-a', name: 'Configured Group', sources: [{ project: 'raw-project' }] }],
    projectGroups: [
      {
        cache: 0,
        cost: 0.1,
        fresh: 15,
        grouped: true,
        id: 'group-a',
        linesAdded: 0,
        linesDeleted: 0,
        name: 'Configured Group',
        priced: 1,
        sessions: 1,
        sources: [
          {
            gitRemote: '',
            id: 'source-a',
            machineId: 'machine-a',
            machineLabel: 'Machine A',
            project: 'raw-project',
            sessions: 1,
            sourcePath: '',
            tokens: 15,
          },
        ],
        tokens: 15,
        tools: 0,
        turns: 1,
      },
    ],
  };

  const report = createServedUsageReport({
    args: args(),
    rows: [serialized],
    selection: { harness: null, includeCursor: true },
    support,
  });
  const snapshot = createServedUsageSnapshot({
    machine: { id: 'machine-a', label: 'Machine A' },
    rows: [serialized],
    selection: { harness: null, includeCursor: true },
    source: { hostname: 'host-a', platform: 'windows' },
    support,
  });

  expect(snapshot.source).toEqual({ appVersion: null, hostname: 'host-a', platform: 'windows' });
  expect(report.rows[0]).toMatchObject({
    project: 'Configured Group',
    projectGroupId: 'group-a',
    projectSourceId: 'source-a',
    rawProject: 'raw-project',
  });
  expect(report.payload.projectGroups?.[0]).toMatchObject({ sessions: 1, sources: [{ sessions: 1 }] });
  expect(snapshot.rows[0]?.project).toBe('raw-project');
  expect(snapshot.rows[0]).not.toHaveProperty('rawProject');
  expect(snapshot.rows[0]).not.toHaveProperty('projectGroupId');
  expect(snapshot.rows[0]).not.toHaveProperty('projectSourceId');
});

test('reads the snapshot host facts from this process, for report-core to record', () => {
  expect(hostSnapshotSource()).toEqual({ hostname: hostname(), platform: snapshotPlatform(process.platform) });
});

test('uses the same canonical source ordering as the engine batch', () => {
  expect(reportSourceIdsFor({ harness: null, includeCursor: false })).toEqual([
    'claude.sessions',
    'codex.sessions',
    'opencode.sessions',
    'rtk.savings',
  ]);
  expect(reportSourceIdsFor({ harness: 'cursor', includeCursor: false })).toEqual([]);
  expect(reportSourceIdsFor({ harness: 'cursor', includeCursor: true })).toEqual(['cursor.sessions', 'rtk.savings']);
});

const historyPoint = (
  overrides: Partial<ProviderQuotaHistoryPoint> & Pick<ProviderQuotaHistoryPoint, 'firstObservedAt'>,
): ProviderQuotaHistoryPoint => ({
  accountScope: null,
  blocked: false,
  group: null,
  lastObservedAt: overrides.firstObservedAt,
  limitSeconds: null,
  machineId: 'machine-1',
  machineLabel: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  resetAt: null,
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  usedPercent: 10,
  windowId: 'codex:weekly',
  windowLabel: 'Weekly',
  ...overrides,
});

test('drops the store pre-range anchor so a trend endpoint never predates the requested range', () => {
  const from = '2026-08-19T00:00:00.000Z';
  const anchor = historyPoint({ firstObservedAt: '2026-07-25T09:00:00.000Z', usedPercent: 10 });
  const inRange = historyPoint({ firstObservedAt: '2026-08-19T06:00:00.000Z', usedPercent: 80 });

  const kept = withoutPreRangePoints([anchor, inRange], from);

  // The anchor is what made `quota --history 24h` print "10% → 80%" with a July reading as the start.
  expect(kept).toEqual([inRange]);
  expect(kept[0]?.usedPercent).toBe(80);
});

test('drops a series whose only observation predates the requested range', () => {
  const from = '2026-08-19T00:00:00.000Z';
  const anchorOnly = historyPoint({ firstObservedAt: '2026-06-01T00:00:00.000Z', windowId: 'codex:monthly' });

  expect(withoutPreRangePoints([anchorOnly], from)).toEqual([]);
});

test('reports store-missing to both quota readers without creating a store', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-cli-latest-quota-'));
  try {
    const input = { dbPath: path.join(root, 'usage.sqlite'), signal: new AbortController().signal };
    const latest = await Effect.runPromise(Effect.flip(readLatestProviderQuotas(input)));
    const history = await Effect.runPromise(
      Effect.flip(
        readProviderQuotaHistory({
          ...input,
          from: '2026-07-14T00:00:00.000Z',
          to: '2026-07-15T00:00:00.000Z',
        }),
      ),
    );
    for (const failure of [latest, history]) {
      expect(failure).toBeInstanceOf(UsageStoreError);
      expect(failure.reason).toBe('store-missing');
    }
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

const LATEST_QUOTA_NOW = new Date('2026-07-15T12:00:00.000Z');

/**
 * The store merges identical consecutive readings into one row: firstObservedAt stays put and only
 * lastObservedAt advances, so a healthy provider refreshed every few minutes keeps an old first time.
 */
const storedQuota = (
  firstObservedAt: string,
  lastObservedAt: string,
  confidence: 'authoritative' | 'historical' = 'authoritative',
): StoredProviderQuotaObservation => ({
  firstObservedAt,
  id: 1,
  lastObservedAt,
  observation: {
    accountScope: null,
    machineId: 'machine-1',
    machineLabel: 'Laptop',
    observedAt: firstObservedAt,
    plan: 'pro',
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    source: { confidence, key: 'codex-app-server', mode: 'poll' },
    state: 'ok',
    windows: [
      {
        blocked: false,
        group: '5h',
        id: 'primary',
        label: '5h',
        limitSeconds: 18_000,
        remainingPercent: 80,
        resetsAt: '2026-07-15T15:00:00.000Z',
        scope: 'global',
        usedPercent: 20,
      },
    ],
  },
});

test('quota history keeps every provider, drops the pre-range anchor and marks reduced results partial', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-cli-quota-history-'));
  try {
    const dbPath = path.join(root, 'usage.sqlite');
    const at = (minute: number) => new Date(Date.UTC(2026, 6, 15, 11, minute)).toISOString();
    const reading = (minute: number, windows: number, providerKey = 'codex') => {
      const observation = storedQuota(at(minute), at(minute)).observation;
      return {
        observation: {
          ...observation,
          providerKey,
          windows: Array.from({ length: windows }, (_, index) => ({
            ...observation.windows[0]!,
            id: `window-${index}`,
            usedPercent: minute,
            remainingPercent: 100 - minute,
          })),
        },
        sourceEventKey: `event-${minute}`,
      };
    };
    await Effect.runPromise(
      importProviderQuotaBatch({
        dbPath,
        checkpointUpdates: [],
        items: [
          reading(1, 1),
          reading(3, 1),
          reading(4, 1, 'other'),
          ...[5, 6, 7, 8, 9].map((minute) => reading(minute, 200)),
        ],
      }),
    );
    const input = { dbPath, from: at(2), signal: new AbortController().signal };
    const history = await Effect.runPromise(readProviderQuotaHistory({ ...input, to: at(4) }));
    expect(history.partial).toBe(false);
    expect(history.points.map(({ firstObservedAt, providerKey }) => [firstObservedAt, providerKey])).toEqual([
      [at(3), 'codex'],
      [at(4), 'other'],
    ]);
    const reduced = await Effect.runPromise(readProviderQuotaHistory({ ...input, to: at(9) }));
    expect(reduced.partial).toBe(true);
    expect(reduced.points.length).toBeLessThanOrEqual(1000);
    expect(reduced.points[0]?.firstObservedAt).toBe(at(3));
    expect(reduced.points.at(-1)?.firstObservedAt).toBe(at(9));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test('keeps a merged reading confirmed recently fresh even though it was first seen long ago', () => {
  const feed = quotaStatusDataset(
    [projectLatestProviderQuotaObservation(storedQuota('2026-07-15T11:30:00.000Z', '2026-07-15T11:58:00.000Z'))],
    LATEST_QUOTA_NOW,
  );

  expect(feed.providers.map(({ state }) => state)).toEqual(['ok']);
});

test('marks a merged reading stale when even its most recent confirmation is past the budget', () => {
  const feed = quotaStatusDataset(
    [
      projectLatestProviderQuotaObservation(storedQuota('2026-07-15T11:20:00.000Z', '2026-07-15T11:40:00.000Z')),
      projectLatestProviderQuotaObservation(
        storedQuota('2026-07-15T11:20:00.000Z', '2026-07-15T11:40:00.000Z', 'historical'),
      ),
    ],
    LATEST_QUOTA_NOW,
  );

  expect(feed.providers.map(({ source, state }) => ({ source, state }))).toEqual([
    { source: 'live-api', state: 'stale' },
    { source: 'local-history', state: 'stale' },
  ]);
});

// The store shape that showed two "Codex" entries on the desktop feed: the unscoped head the
// app-server wrote before it scoped by account fingerprint, beside the scoped head it now refreshes.
test('reads one Codex entry from a store holding a superseded unscoped head', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-cli-quota-heads-'));
  try {
    const dbPath = path.join(root, 'usage.sqlite');
    const unscoped = storedQuota('2026-10-27T20:21:00.000Z', '2026-10-27T20:21:00.000Z').observation;
    const scoped = {
      ...storedQuota('2026-10-27T20:33:00.000Z', '2026-10-27T20:33:00.000Z').observation,
      accountScope: 'ee40c8e243efcef5',
    };
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: 'machine-1', label: 'Laptop' } }));
    await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation: unscoped }, { observation: scoped }],
      }),
    );

    const latest = await Effect.runPromise(readLatestProviderQuotas({ dbPath, signal: new AbortController().signal }));

    expect(latest.map((provider) => ({ generatedAt: provider.generatedAt, key: provider.key }))).toEqual([
      { generatedAt: '2026-10-27T20:33:00.000Z', key: 'codex:ee40c8e243efcef5' },
    ]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
